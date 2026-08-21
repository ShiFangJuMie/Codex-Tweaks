import Foundation
import ServiceManagement

public enum LoginItemState: Equatable, Sendable {
  case enabled
  case disabled
  case requiresApproval
  case unavailable

  public var title: String {
    switch self {
    case .enabled:
      return "已随登录自动运行"
    case .disabled:
      return "未设置自动运行"
    case .requiresApproval:
      return "需要允许后台运行"
    case .unavailable:
      return "无法读取后台运行状态"
    }
  }
}

@MainActor
public final class LoginItemManager: ObservableObject {
  @Published public private(set) var state: LoginItemState = .disabled
  @Published public private(set) var lastError: String?

  public init() {
    refresh()
  }

  public func enable() {
    do {
      let status = SMAppService.mainApp.status
      if status != .enabled && status != .requiresApproval {
        try SMAppService.mainApp.register()
      }
      lastError = nil
    } catch {
      lastError = "无法启用登录时自动运行：\(error.localizedDescription)"
    }
    refresh()
  }

  public func disable() {
    do {
      try SMAppService.mainApp.unregister()
      lastError = nil
    } catch {
      lastError = "无法关闭登录时自动运行：\(error.localizedDescription)"
    }
    refresh()
  }

  public func refresh() {
    switch SMAppService.mainApp.status {
    case .enabled:
      state = .enabled
    case .notRegistered:
      state = .disabled
    case .requiresApproval:
      state = .requiresApproval
    case .notFound:
      state = .unavailable
    @unknown default:
      state = .unavailable
    }
  }

  public func openSystemSettings() {
    SMAppService.openSystemSettingsLoginItems()
  }
}
