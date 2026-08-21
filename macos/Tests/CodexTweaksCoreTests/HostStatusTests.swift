import Foundation
import Testing

@testable import CodexTweaksCore

@Test("ready probes map to a connected state")
func readyProbeMapping() {
  let state = HostState.from(
    probe: HostProbe(
      schemaVersion: 2,
      port: 9223,
      cdp: "available",
      host: "ready",
      version: "0.1.0"
    ))
  #expect(state == .ready(port: 9223))
}

@Test("a running Codex without CDP asks for a restart")
func restartProbeMapping() {
  let state = HostState.from(
    probe: HostProbe(
      schemaVersion: 2,
      port: 9222,
      cdp: "unavailable",
      host: "unknown",
      reason: "检测到正在运行的应用，但没有发现其持有的 CDP 监听端口"
    ))
  #expect(state == .needsCodexRestart("Codex 已经打开，但还没有启用增强连接。重新打开一次即可。"))
}

@Test("runtime layout resolves only app-bundled paths")
func runtimeLayout() {
  let resources = URL(fileURLWithPath: "/Applications/Codex Tweaks.app/Contents/Resources")
  let paths = HostRuntimePaths(resourcesURL: resources)
  #expect(!paths.isDevelopmentMode)
  #expect(paths.managesLoginItem)
  #expect(paths.nodeExecutable.path == "/Applications/Codex Tweaks.app/Contents/Helpers/node")
  #expect(
    paths.mainScript.path
      == "/Applications/Codex Tweaks.app/Contents/Resources/runtime/src/host/main.ts")
  #expect(paths.isInstalledInApplications())
  #expect(
    paths.logDirectory(homeDirectory: URL(fileURLWithPath: "/Users/developer")).path
      == "/Users/developer/Library/Logs/CodexTweaks")
}

@Test("debug runtime resolves the workspace without enabling login item management")
func developmentRuntimeLayout() {
  let resources = URL(fileURLWithPath: "/tmp/swift-build/CodexTweaks")
  let paths = HostRuntimePaths.resolve(
    resourcesURL: resources,
    environment: [
      "CODEX_TWEAKS_DEV_ROOT": "/workspace/CodexTweaks",
      "CODEX_TWEAKS_DEV_NODE": "/opt/node/bin/node",
    ])

  #expect(paths.isDevelopmentMode)
  #expect(!paths.managesLoginItem)
  #expect(paths.runtimeRoot.path == "/workspace/CodexTweaks")
  #expect(paths.nodeExecutable.path == "/opt/node/bin/node")
  #expect(paths.mainScript.path == "/workspace/CodexTweaks/src/host/main.ts")
  #expect(paths.developmentSourceRoot?.path == "/workspace/CodexTweaks/src")
  #expect(
    paths.logDirectory(homeDirectory: URL(fileURLWithPath: "/Users/developer")).path
      == "/workspace/CodexTweaks/.build-cache/macos-dev-logs")
}

@Test("an incomplete debug environment cannot weaken the bundled runtime checks")
func incompleteDevelopmentRuntimeFallsBackToBundle() {
  let resources = URL(fileURLWithPath: "/Applications/Codex Tweaks.app/Contents/Resources")
  let paths = HostRuntimePaths.resolve(
    resourcesURL: resources,
    environment: ["CODEX_TWEAKS_DEV_ROOT": "/workspace/CodexTweaks"])

  #expect(!paths.isDevelopmentMode)
  #expect(paths.managesLoginItem)
  #expect(paths.isInstalledInApplications())
}

@Test("apps launched from a mounted DMG are rejected before registering background work")
func mountedDMGIsNotAnInstallLocation() {
  let resources = URL(fileURLWithPath: "/Volumes/Codex Tweaks/Codex Tweaks.app/Contents/Resources")
  let paths = HostRuntimePaths(resourcesURL: resources)
  #expect(!paths.isInstalledInApplications())
}

@Test("technical connection failures stay out of the primary UI")
func technicalFailureIsFriendly() {
  let state = HostState.from(
    probe: HostProbe(
      schemaVersion: 2,
      port: 9222,
      cdp: "unavailable",
      host: "unknown",
      reason: "ECONNREFUSED 127.0.0.1:9222"
    ))
  #expect(state == .waiting("暂时无法连接 Codex，请稍后重试。"))
}
