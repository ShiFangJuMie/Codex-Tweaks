import AppKit
import Darwin
import Foundation

private struct CommandResult: Sendable {
  let exitCode: Int32
  let stdout: Data
  let stderr: Data
}

private actor HostCommandRunner {
  func probe(paths: HostRuntimePaths) -> (HostProbe?, CommandResult) {
    let result = runHostCommand(
      executable: paths.nodeExecutable,
      arguments: [paths.mainScript.path, "status"],
      workingDirectory: paths.runtimeRoot
    )
    let probe = decodeProbe(result.stdout)
    return (probe, result)
  }

  func control(
    paths: HostRuntimePaths,
    action: String,
    port: Int,
    ownerID: String
  ) -> CommandResult {
    runHostCommand(
      executable: paths.nodeExecutable,
      arguments: [
        paths.mainScript.path,
        "control",
        action,
        "--port",
        String(port),
        "--owner",
        ownerID,
      ],
      workingDirectory: paths.runtimeRoot,
      timeout: action == "stop" ? 4 : 3
    )
  }

  private func decodeProbe(_ data: Data) -> HostProbe? {
    if let probe = try? JSONDecoder().decode(HostProbe.self, from: data) {
      return probe
    }

    let lines = String(decoding: data, as: UTF8.self)
      .split(whereSeparator: \.isNewline)
      .reversed()
    for line in lines {
      if let probe = try? JSONDecoder().decode(HostProbe.self, from: Data(line.utf8)) {
        return probe
      }
    }
    return nil
  }
}

private func runHostCommand(
  executable: URL,
  arguments: [String],
  workingDirectory: URL,
  timeout: TimeInterval = 5
) -> CommandResult {
  let process = Process()
  let standardOutput = Pipe()
  let standardError = Pipe()
  let terminated = DispatchSemaphore(value: 0)
  process.executableURL = executable
  process.arguments = arguments
  process.currentDirectoryURL = workingDirectory
  process.standardOutput = standardOutput
  process.standardError = standardError
  process.terminationHandler = { _ in terminated.signal() }

  do {
    try process.run()
  } catch {
    return CommandResult(
      exitCode: 127,
      stdout: Data(),
      stderr: Data(error.localizedDescription.utf8)
    )
  }

  let timedOut = terminated.wait(timeout: .now() + timeout) == .timedOut
  if timedOut, process.isRunning {
    process.terminate()
    if terminated.wait(timeout: .now() + 0.25) == .timedOut, process.isRunning {
      Darwin.kill(process.processIdentifier, SIGKILL)
      _ = terminated.wait(timeout: .now() + 0.25)
    }
  }

  return CommandResult(
    exitCode: timedOut ? 124 : process.terminationStatus,
    stdout: standardOutput.fileHandleForReading.readDataToEndOfFile(),
    stderr: standardError.fileHandleForReading.readDataToEndOfFile()
  )
}

private struct SourceRevision: Equatable, Sendable {
  let path: String
  let modifiedAt: Date
  let size: Int
}

private actor DevelopmentSourceMonitor {
  private let sourceRoot: URL
  private var previousRevision: [SourceRevision]?

  init(sourceRoot: URL) {
    self.sourceRoot = sourceRoot
  }

  func sourceDidChange() -> Bool {
    guard let currentRevision = captureRevision() else { return false }
    defer { previousRevision = currentRevision }
    guard let previousRevision else { return false }
    return currentRevision != previousRevision
  }

  private func captureRevision() -> [SourceRevision]? {
    let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey, .isRegularFileKey]
    guard
      let enumerator = FileManager.default.enumerator(
        at: sourceRoot,
        includingPropertiesForKeys: Array(keys),
        options: [.skipsHiddenFiles, .skipsPackageDescendants]
      )
    else {
      return nil
    }

    var revision: [SourceRevision] = []
    for case let url as URL in enumerator {
      guard let values = try? url.resourceValues(forKeys: keys), values.isRegularFile == true else {
        continue
      }
      revision.append(
        SourceRevision(
          path: url.standardizedFileURL.path,
          modifiedAt: values.contentModificationDate ?? .distantPast,
          size: values.fileSize ?? 0
        ))
    }
    return revision.sorted { $0.path < $1.path }
  }
}

@MainActor
public final class HostSupervisor: ObservableObject {
  @Published public private(set) var state: HostState = .stopped
  @Published public private(set) var isWorking = false

  public let loginItem: LoginItemManager

  public var isDevelopmentMode: Bool {
    paths.isDevelopmentMode
  }

  private let paths: HostRuntimePaths
  private let commandRunner = HostCommandRunner()
  private let developmentSourceMonitor: DevelopmentSourceMonitor?
  private let ownerID = UUID().uuidString
  private var hostProcess: Process?
  private var claimedPort: Int?
  private var outputHandles: [FileHandle] = []
  private var monitorTask: Task<Void, Never>?
  private var developmentMonitorTask: Task<Void, Never>?
  private var retryCount = 0
  private var ignoredTerminations = Set<Int32>()

  public init(paths: HostRuntimePaths) {
    self.paths = paths
    loginItem = LoginItemManager()
    developmentSourceMonitor = paths.developmentSourceRoot.map(DevelopmentSourceMonitor.init)
  }

  deinit {
    monitorTask?.cancel()
    developmentMonitorTask?.cancel()
  }

  public func activate() {
    if paths.managesLoginItem && paths.isInstalledInApplications() {
      loginItem.enable()
    }
    beginDevelopmentSourceMonitoring()
    start()
  }

  public func start() {
    guard !isWorking else { return }
    isWorking = true
    state = .starting

    Task {
      defer { isWorking = false }
      do {
        try paths.validate()
        let existing = await commandRunner.probe(paths: paths).0
        if let existing, existing.host == "ready" {
          guard let port = existing.port else {
            throw HostRuntimeError.controlFailed("增强宿主没有报告可控制的端口。")
          }
          try await claimHost(port: port)
          state = .from(probe: existing)
          retryCount = 0
          beginMonitoring()
          return
        }
        try launchHost()
        beginMonitoring()
        await refreshUntilSettled()
      } catch {
        state = .failed(error.localizedDescription)
      }
    }
  }

  public func stop() {
    monitorTask?.cancel()
    monitorTask = nil
    let process = hostProcess
    if let process, process.isRunning {
      ignoredTerminations.insert(process.processIdentifier)
    }
    stopClaimedHostSynchronously()
    if let process, process.isRunning {
      process.terminate()
    }
    hostProcess = nil
    closeOutputHandles()
    state = .stopped
    isWorking = false
  }

  public func restart() {
    stop()
    start()
  }

  public func refresh() {
    Task { await refreshOnce() }
  }

  public func restartCodex() {
    guard !isWorking else { return }
    isWorking = true
    state = .starting

    Task {
      defer { isWorking = false }
      let running = knownRunningCodexApplications()
      for application in running {
        _ = application.terminate()
      }

      for _ in 0..<40 where running.contains(where: { !$0.isTerminated }) {
        try? await Task.sleep(nanoseconds: 250_000_000)
      }
      guard !running.contains(where: { !$0.isTerminated }) else {
        state = .failed(HostRuntimeError.codexWouldNotQuit.localizedDescription)
        return
      }

      stopOwnedHostForRestart()
      do {
        try paths.validate()
        try launchHost()
        beginMonitoring()
        await refreshUntilSettled()
      } catch {
        state = .failed(error.localizedDescription)
      }
    }
  }

  public func openLogs() {
    let directory = logDirectory()
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    NSWorkspace.shared.open(directory)
  }

  public func shutdown() {
    developmentMonitorTask?.cancel()
    developmentMonitorTask = nil
    stop()
  }

  private func launchHost() throws {
    if let process = hostProcess, process.isRunning {
      return
    }

    let logs = logDirectory()
    try FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
    let stdout = try appendHandle(at: logs.appendingPathComponent("host.log"))
    let stderr = try appendHandle(at: logs.appendingPathComponent("host.error.log"))

    let process = Process()
    process.executableURL = paths.nodeExecutable
    process.arguments = [paths.mainScript.path, "launch", "--managed"]
    process.currentDirectoryURL = paths.runtimeRoot
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = stdout
    process.standardError = stderr
    process.terminationHandler = { [weak self] process in
      Task { @MainActor in
        self?.hostDidTerminate(
          processIdentifier: process.processIdentifier,
          exitCode: process.terminationStatus
        )
      }
    }

    do {
      try process.run()
    } catch {
      try? stdout.close()
      try? stderr.close()
      throw HostRuntimeError.launchFailed("无法启动增强功能：\(error.localizedDescription)")
    }

    outputHandles = [stdout, stderr]
    hostProcess = process
  }

  private func beginMonitoring() {
    monitorTask?.cancel()
    monitorTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 3_000_000_000)
        guard !Task.isCancelled, let self else { return }
        await self.refreshOnce()
      }
    }
  }

  private func beginDevelopmentSourceMonitoring() {
    guard developmentMonitorTask == nil, let developmentSourceMonitor else { return }
    developmentMonitorTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 800_000_000)
        guard !Task.isCancelled, let self else { return }
        guard await developmentSourceMonitor.sourceDidChange() else { continue }

        // Atomic saves can emit more than one tree revision. Let them settle before reloading.
        try? await Task.sleep(nanoseconds: 300_000_000)
        _ = await developmentSourceMonitor.sourceDidChange()
        guard !self.isWorking else { continue }
        if self.hostProcess?.isRunning == true {
          self.reloadDevelopmentHost()
        } else {
          self.restart()
        }
      }
    }
  }

  private func reloadDevelopmentHost() {
    guard !isWorking, let process = hostProcess, process.isRunning else { return }
    isWorking = true
    state = .starting
    monitorTask?.cancel()
    monitorTask = nil
    ignoredTerminations.insert(process.processIdentifier)
    process.terminate()

    Task {
      defer { isWorking = false }
      for _ in 0..<20 where process.isRunning {
        try? await Task.sleep(nanoseconds: 100_000_000)
      }
      guard !process.isRunning else {
        state = .failed("开发宿主没有正常退出，请手动重新连接。")
        return
      }

      if hostProcess?.processIdentifier == process.processIdentifier {
        hostProcess = nil
      }
      closeOutputHandles()
      retryCount = 0
      do {
        try paths.validate()
        try launchHost()
        beginMonitoring()
        await refreshUntilSettled()
      } catch {
        state = .failed(error.localizedDescription)
      }
    }
  }

  private func refreshUntilSettled() async {
    for _ in 0..<15 {
      await refreshOnce()
      if case .ready = state { return }
      if case .needsCodexRestart = state { return }
      if hostProcess?.isRunning == false { return }
      try? await Task.sleep(nanoseconds: 1_000_000_000)
    }
  }

  private func refreshOnce() async {
    let (probe, result) = await commandRunner.probe(paths: paths)
    if let probe {
      if probe.host == "ready" {
        do {
          guard let port = probe.port else {
            throw HostRuntimeError.controlFailed("增强宿主没有报告可控制的端口。")
          }
          try await renewHostClaim(port: port)
        } catch {
          state = .failed(error.localizedDescription)
          return
        }
      }
      state = .from(probe: probe)
      if case .ready = state {
        retryCount = 0
      }
      return
    }

    if result.exitCode != 0 {
      let errorText = String(decoding: result.stderr, as: UTF8.self)
        .trimmingCharacters(in: .whitespacesAndNewlines)
      if !errorText.isEmpty {
        state = .failed("增强功能没有正常响应，请尝试重新启动。详细信息已写入日志。")
      }
    }
  }

  private func hostDidTerminate(processIdentifier: Int32, exitCode: Int32) {
    if ignoredTerminations.remove(processIdentifier) != nil {
      return
    }
    guard hostProcess?.processIdentifier == processIdentifier else {
      return
    }
    hostProcess = nil
    closeOutputHandles()

    Task {
      await refreshOnce()
      if case .ready = state { return }
      if case .needsCodexRestart = state { return }

      guard exitCode != 0, retryCount < 3 else {
        if case .starting = state {
          state = .failed("增强功能意外停止，请尝试重新启动。")
        }
        return
      }

      retryCount += 1
      try? await Task.sleep(nanoseconds: UInt64(retryCount) * 2_000_000_000)
      do {
        try launchHost()
      } catch {
        state = .failed(error.localizedDescription)
      }
    }
  }

  private func stopOwnedHostForRestart() {
    monitorTask?.cancel()
    monitorTask = nil
    let process = hostProcess
    if let process, process.isRunning {
      ignoredTerminations.insert(process.processIdentifier)
    }
    stopClaimedHostSynchronously()
    if let process, process.isRunning {
      process.terminate()
    }
    hostProcess = nil
    closeOutputHandles()
    retryCount = 0
  }

  private func claimHost(port: Int) async throws {
    let result = await commandRunner.control(
      paths: paths,
      action: "claim",
      port: port,
      ownerID: ownerID
    )
    guard result.exitCode == 0 else {
      throw HostRuntimeError.controlFailed(controlErrorMessage(result))
    }
    claimedPort = port
  }

  private func renewHostClaim(port: Int) async throws {
    if claimedPort != port {
      try await claimHost(port: port)
      return
    }

    let heartbeat = await commandRunner.control(
      paths: paths,
      action: "heartbeat",
      port: port,
      ownerID: ownerID
    )
    if heartbeat.exitCode == 0 { return }

    claimedPort = nil
    try await claimHost(port: port)
  }

  private func stopClaimedHostSynchronously() {
    guard let port = claimedPort else { return }
    _ = runHostCommand(
      executable: paths.nodeExecutable,
      arguments: [
        paths.mainScript.path,
        "control",
        "stop",
        "--port",
        String(port),
        "--owner",
        ownerID,
      ],
      workingDirectory: paths.runtimeRoot,
      timeout: 4
    )
    claimedPort = nil
  }

  private func controlErrorMessage(_ result: CommandResult) -> String {
    if result.exitCode == 124 {
      return "接管增强宿主超时；请稍后重新连接。"
    }
    return "无法接管增强宿主；请退出旧版 Codex Tweaks 后重试。"
  }

  private func knownRunningCodexApplications() -> [NSRunningApplication] {
    let applications = NSWorkspace.shared.runningApplications
    let codex = applications.filter { application in
      guard let path = application.bundleURL?.standardizedFileURL.path else { return false }
      return path == "/Applications/Codex.app"
    }
    if !codex.isEmpty {
      return codex
    }
    return applications.filter { application in
      guard let path = application.bundleURL?.standardizedFileURL.path else { return false }
      return path == "/Applications/ChatGPT.app"
    }
  }

  private func logDirectory() -> URL {
    paths.logDirectory()
  }

  private func appendHandle(at url: URL) throws -> FileHandle {
    if !FileManager.default.fileExists(atPath: url.path) {
      FileManager.default.createFile(atPath: url.path, contents: nil)
    }
    let handle = try FileHandle(forWritingTo: url)
    try handle.seekToEnd()
    return handle
  }

  private func closeOutputHandles() {
    for handle in outputHandles {
      try? handle.close()
    }
    outputHandles = []
  }
}
