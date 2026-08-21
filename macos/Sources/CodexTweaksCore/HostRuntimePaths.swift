import Foundation

public struct HostRuntimePaths: Equatable, Sendable {
  private enum Mode: Equatable, Sendable {
    case bundled
    case development
  }

  public let applicationBundle: URL
  public let runtimeRoot: URL
  public let nodeExecutable: URL
  public let mainScript: URL
  public let developmentSourceRoot: URL?

  private let mode: Mode

  public var isDevelopmentMode: Bool {
    mode == .development
  }

  public var managesLoginItem: Bool {
    mode == .bundled
  }

  public init(resourcesURL: URL) {
    mode = .bundled
    applicationBundle =
      resourcesURL
      .deletingLastPathComponent()
      .deletingLastPathComponent()
    runtimeRoot = resourcesURL.appendingPathComponent("runtime", isDirectory: true)
    nodeExecutable =
      resourcesURL
      .deletingLastPathComponent()
      .appendingPathComponent("Helpers", isDirectory: true)
      .appendingPathComponent("node", isDirectory: false)
    mainScript =
      runtimeRoot
      .appendingPathComponent("src", isDirectory: true)
      .appendingPathComponent("host", isDirectory: true)
      .appendingPathComponent("main.ts", isDirectory: false)
    developmentSourceRoot = nil
  }

  private init(developmentRoot: URL, nodeExecutable: URL) {
    let root = developmentRoot.standardizedFileURL
    mode = .development
    applicationBundle = root
    runtimeRoot = root
    self.nodeExecutable = nodeExecutable.standardizedFileURL
    mainScript =
      root
      .appendingPathComponent("src", isDirectory: true)
      .appendingPathComponent("host", isDirectory: true)
      .appendingPathComponent("main.ts", isDirectory: false)
    developmentSourceRoot = root.appendingPathComponent("src", isDirectory: true)
  }

  public static func resolve(
    resourcesURL: URL,
    environment: [String: String] = ProcessInfo.processInfo.environment
  ) -> HostRuntimePaths {
    #if DEBUG
      if let root = nonEmptyValue("CODEX_TWEAKS_DEV_ROOT", in: environment),
        let node = nonEmptyValue("CODEX_TWEAKS_DEV_NODE", in: environment)
      {
        return HostRuntimePaths(
          developmentRoot: URL(fileURLWithPath: root, isDirectory: true),
          nodeExecutable: URL(fileURLWithPath: node, isDirectory: false)
        )
      }
    #endif

    return HostRuntimePaths(resourcesURL: resourcesURL)
  }

  public func validate(fileManager: FileManager = .default) throws {
    if managesLoginItem && !isInstalledInApplications(fileManager: fileManager) {
      throw HostRuntimeError.missingRuntime("请先把 Codex Tweaks 拖到“应用程序”，再从那里打开。")
    }
    guard fileManager.isExecutableFile(atPath: nodeExecutable.path) else {
      let message =
        isDevelopmentMode
        ? "开发模式找不到可执行的 Node.js，请检查本机开发环境。"
        : "内置运行环境不完整，请重新下载 Codex Tweaks。"
      throw HostRuntimeError.missingRuntime(message)
    }
    guard fileManager.isReadableFile(atPath: mainScript.path) else {
      let message =
        isDevelopmentMode
        ? "开发模式找不到工作区 src/host/main.ts。"
        : "增强宿主文件缺失，请重新下载 Codex Tweaks。"
      throw HostRuntimeError.missingRuntime(message)
    }
  }

  public func isInstalledInApplications(fileManager: FileManager = .default) -> Bool {
    guard managesLoginItem else { return false }
    let path = applicationBundle.standardizedFileURL.path
    let systemApplications = "/Applications/"
    let userApplications =
      fileManager.homeDirectoryForCurrentUser
      .appendingPathComponent("Applications", isDirectory: true)
      .standardizedFileURL.path + "/"
    return path.hasPrefix(systemApplications) || path.hasPrefix(userApplications)
  }

  public func logDirectory(homeDirectory: URL = FileManager.default.homeDirectoryForCurrentUser)
    -> URL
  {
    if isDevelopmentMode {
      return
        runtimeRoot
        .appendingPathComponent(".build-cache", isDirectory: true)
        .appendingPathComponent("macos-dev-logs", isDirectory: true)
    }
    return
      homeDirectory
      .appendingPathComponent("Library", isDirectory: true)
      .appendingPathComponent("Logs", isDirectory: true)
      .appendingPathComponent("CodexTweaks", isDirectory: true)
  }

  private static func nonEmptyValue(_ key: String, in environment: [String: String]) -> String? {
    guard let value = environment[key], !value.isEmpty else { return nil }
    return value
  }
}

public enum HostRuntimeError: LocalizedError, Equatable {
  case missingRuntime(String)
  case launchFailed(String)
  case controlFailed(String)
  case codexWouldNotQuit

  public var errorDescription: String? {
    switch self {
    case .missingRuntime(let message), .launchFailed(let message), .controlFailed(let message):
      return message
    case .codexWouldNotQuit:
      return "Codex 仍在运行。请保存当前工作后退出 Codex，再重试。"
    }
  }
}
