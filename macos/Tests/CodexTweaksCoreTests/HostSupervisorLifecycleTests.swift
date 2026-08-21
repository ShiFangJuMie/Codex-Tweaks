import Foundation
import Testing

@testable import CodexTweaksCore

@Test("shutting down a shell stops a host reused from an earlier shell")
@MainActor
func shutdownStopsReusedHost() async throws {
  let fileManager = FileManager.default
  let root = fileManager.temporaryDirectory.appendingPathComponent(
    "codex-tweaks-supervisor-\(UUID().uuidString)",
    isDirectory: true
  )
  let sourceDirectory = root.appendingPathComponent("src/host", isDirectory: true)
  let mainScript = sourceDirectory.appendingPathComponent("main.ts")
  let fakeNode = root.appendingPathComponent("fake-node", isDirectory: false)
  let runningMarker = root.appendingPathComponent("host-running", isDirectory: false)

  try fileManager.createDirectory(at: sourceDirectory, withIntermediateDirectories: true)
  try Data().write(to: mainScript)
  try Data("running".utf8).write(to: runningMarker)

  let fakeNodeSource = """
    #!/bin/zsh
    set -eu
    marker=\(shellQuote(runningMarker.path))
    command="${2:-}"
    if [[ "$command" == "status" ]]; then
      if [[ -e "$marker" ]]; then
        print -- '{"schemaVersion":2,"port":9341,"cdp":"available","host":"ready","version":"0.1.0"}'
        exit 0
      fi
      print -- '{"schemaVersion":2,"port":9341,"cdp":"available","host":"not-injected"}'
      exit 1
    fi
    if [[ "$command" == "control" ]]; then
      action="${3:-}"
      if [[ "$action" == "stop" ]]; then
        /bin/rm -f "$marker"
      fi
      print -- '{"ok":true}'
      exit 0
    fi
    exit 64
    """
  try fakeNodeSource.write(to: fakeNode, atomically: true, encoding: .utf8)
  try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: fakeNode.path)

  let paths = HostRuntimePaths.resolve(
    resourcesURL: root,
    environment: [
      "CODEX_TWEAKS_DEV_ROOT": root.path,
      "CODEX_TWEAKS_DEV_NODE": fakeNode.path,
    ]
  )
  let supervisor = HostSupervisor(paths: paths)
  defer {
    supervisor.shutdown()
    try? fileManager.removeItem(at: root)
  }

  supervisor.activate()
  #expect(await eventually { supervisor.state == .ready(port: 9341) })

  supervisor.shutdown()

  #expect(await eventually { !fileManager.fileExists(atPath: runningMarker.path) })
}

@MainActor
private func eventually(
  attempts: Int = 100,
  condition: @MainActor () -> Bool
) async -> Bool {
  for _ in 0..<attempts {
    if condition() { return true }
    try? await Task.sleep(nanoseconds: 20_000_000)
  }
  return condition()
}

private func shellQuote(_ value: String) -> String {
  "'\(value.replacingOccurrences(of: "'", with: "'\\''"))'"
}
