import Foundation

public struct HostProbe: Decodable, Equatable, Sendable {
  public let schemaVersion: Int
  public let port: Int?
  public let cdp: String
  public let host: String
  public let reason: String?
  public let version: String?

  public init(
    schemaVersion: Int,
    port: Int? = nil,
    cdp: String,
    host: String,
    reason: String? = nil,
    version: String? = nil
  ) {
    self.schemaVersion = schemaVersion
    self.port = port
    self.cdp = cdp
    self.host = host
    self.reason = reason
    self.version = version
  }
}

public enum HostState: Equatable, Sendable {
  case stopped
  case starting
  case ready(port: Int?)
  case waiting(String)
  case needsCodexRestart(String)
  case failed(String)

  public var title: String {
    switch self {
    case .stopped:
      return "增强功能已暂停"
    case .starting:
      return "正在启动增强功能…"
    case .ready:
      return "运行正常"
    case .waiting:
      return "正在等待 Codex"
    case .needsCodexRestart:
      return "需要重新打开 Codex"
    case .failed:
      return "需要修复"
    }
  }

  public var detail: String {
    switch self {
    case .stopped:
      return "启动后会自动连接 Codex。"
    case .starting:
      return "首次启动可能需要几秒钟。"
    case .ready:
      return "增强功能已经连接到 Codex。"
    case .waiting(let message), .needsCodexRestart(let message), .failed(let message):
      return message
    }
  }

  public var symbolName: String {
    switch self {
    case .ready:
      return "checkmark.circle.fill"
    case .starting, .waiting:
      return "clock.fill"
    case .needsCodexRestart:
      return "arrow.clockwise.circle.fill"
    case .failed:
      return "exclamationmark.triangle.fill"
    case .stopped:
      return "pause.circle.fill"
    }
  }

  public static func from(probe: HostProbe) -> HostState {
    if probe.host == "ready" {
      return .ready(port: probe.port)
    }

    let reason = friendlyReason(probe.reason)
    if probe.cdp == "unavailable" {
      if needsRestart(probe.reason) {
        return .needsCodexRestart(reason)
      }
      return .waiting(reason)
    }

    if probe.host == "not-injected" || probe.host == "unresponsive" {
      return .failed("Codex 已启动，但增强功能没有完成连接。")
    }

    return .failed(reason)
  }

  private static func needsRestart(_ reason: String?) -> Bool {
    guard let reason else { return false }
    return reason.contains("没有发现其持有的 CDP")
      || reason.contains("没有在指定端口")
      || reason.contains("没有启用 CDP")
      || reason.contains("app-running-without-cdp")
  }

  private static func friendlyReason(_ reason: String?) -> String {
    guard let reason, !reason.isEmpty else {
      return "等待 Codex 启动后会自动连接。"
    }
    if reason.contains("没有检测到正在运行的 Codex") {
      return "等待 Codex 启动后会自动连接。"
    }
    if needsRestart(reason) {
      return "Codex 已经打开，但还没有启用增强连接。重新打开一次即可。"
    }
    return "暂时无法连接 Codex，请稍后重试。"
  }
}
