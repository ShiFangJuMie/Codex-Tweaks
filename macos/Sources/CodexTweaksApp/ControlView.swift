import AppKit
import CodexTweaksCore
import SwiftUI

struct ControlView: View {
  @ObservedObject var supervisor: HostSupervisor
  @ObservedObject private var loginItem: LoginItemManager
  @AppStorage("hasCompletedFirstRun") private var hasCompletedFirstRun = false

  init(supervisor: HostSupervisor) {
    self.supervisor = supervisor
    loginItem = supervisor.loginItem
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 24) {
      HStack(spacing: 14) {
        Image(systemName: supervisor.state.symbolName)
          .font(.system(size: 34, weight: .semibold))
          .foregroundStyle(stateColor)
          .accessibilityHidden(true)

        VStack(alignment: .leading, spacing: 5) {
          Text(supervisor.state.title)
            .font(.system(size: 22, weight: .semibold))
          Text(supervisor.state.detail)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }

      Divider()

      VStack(alignment: .leading, spacing: 12) {
        if supervisor.isDevelopmentMode {
          Label("开发模式：直接读取工作区源码", systemImage: "hammer.fill")
            .font(.system(size: 14, weight: .medium))
          Text("修改 TypeScript 后增强宿主会自动重新加载；SwiftUI 修改后重新运行 app:dev。")
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        } else {
          Label(loginItem.state.title, systemImage: "power")
            .font(.system(size: 14, weight: .medium))

          if let error = loginItem.lastError {
            Text(error)
              .foregroundStyle(.red)
              .fixedSize(horizontal: false, vertical: true)
          }

          if loginItem.state == .requiresApproval {
            Text("macOS 需要你允许 Codex Tweaks 在登录后自动运行。")
              .foregroundStyle(.secondary)
            Button("打开“登录项与扩展”") {
              loginItem.openSystemSettings()
            }
          }
        }
      }

      Spacer(minLength: 4)

      HStack {
        Button("打开日志") {
          supervisor.openLogs()
        }

        Spacer()

        primaryAction
          .keyboardShortcut(.defaultAction)
      }
    }
    .padding(28)
    .task {
      if hasCompletedFirstRun && !supervisor.isDevelopmentMode {
        try? await Task.sleep(nanoseconds: 250_000_000)
        NSApp.windows.first(where: { $0.title == "Codex Tweaks" })?.close()
      }
    }
    .onChange(of: supervisor.state) { state in
      markFirstRunCompleteIfReady(hostState: state, loginState: loginItem.state)
    }
    .onChange(of: loginItem.state) { state in
      markFirstRunCompleteIfReady(hostState: supervisor.state, loginState: state)
    }
  }

  @ViewBuilder
  private var primaryAction: some View {
    switch supervisor.state {
    case .ready:
      Button("重新连接") {
        supervisor.restart()
      }
      .disabled(supervisor.isWorking)
    case .needsCodexRestart:
      Button("重新打开 Codex") {
        supervisor.restartCodex()
      }
      .disabled(supervisor.isWorking)
    case .starting:
      Button("正在启动…") {}
        .disabled(true)
    default:
      Button("启动增强功能") {
        supervisor.start()
      }
      .disabled(supervisor.isWorking)
    }
  }

  private var stateColor: Color {
    switch supervisor.state {
    case .ready:
      return .green
    case .starting, .waiting:
      return .orange
    case .needsCodexRestart:
      return .orange
    case .failed:
      return .red
    case .stopped:
      return .secondary
    }
  }

  private func markFirstRunCompleteIfReady(hostState: HostState, loginState: LoginItemState) {
    if !supervisor.isDevelopmentMode, case .ready = hostState, loginState == .enabled {
      hasCompletedFirstRun = true
    }
  }
}

struct MenuContent: View {
  @ObservedObject var supervisor: HostSupervisor
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    Text(supervisor.state.title)
    Text(supervisor.state.detail)
      .foregroundStyle(.secondary)

    Divider()

    if case .needsCodexRestart = supervisor.state {
      Button("重新打开 Codex") {
        supervisor.restartCodex()
      }
      .disabled(supervisor.isWorking)
    } else {
      Button("启动或重新连接") {
        supervisor.restart()
      }
      .disabled(supervisor.isWorking)
    }

    Button("打开控制面板…") {
      NSApp.activate(ignoringOtherApps: true)
      openWindow(id: "control")
    }

    if #available(macOS 14.0, *) {
      SettingsLink {
        Text("设置…")
      }
    } else {
      Button("设置…") {
        NSApp.activate(ignoringOtherApps: true)
        openWindow(id: "control")
      }
    }

    Divider()

    Button("退出 Codex Tweaks") {
      supervisor.shutdown()
      NSApp.terminate(nil)
    }
  }
}

struct SettingsView: View {
  @ObservedObject var supervisor: HostSupervisor
  @ObservedObject private var loginItem: LoginItemManager

  init(supervisor: HostSupervisor) {
    self.supervisor = supervisor
    loginItem = supervisor.loginItem
  }

  var body: some View {
    Form {
      if supervisor.isDevelopmentMode {
        LabeledContent("运行环境", value: "工作区开发模式")
        Text("开发模式不会注册或修改 macOS 登录项。")
          .foregroundStyle(.secondary)
      } else {
        Toggle(
          "登录后自动运行",
          isOn: Binding(
            get: { loginItem.state == .enabled || loginItem.state == .requiresApproval },
            set: { enabled in
              enabled ? loginItem.enable() : loginItem.disable()
            }
          )
        )

        if loginItem.state == .requiresApproval {
          Button("在系统设置中允许") {
            loginItem.openSystemSettings()
          }
        }
      }

      HStack {
        Button("刷新状态") {
          loginItem.refresh()
          supervisor.refresh()
        }
        Button("打开日志目录") {
          supervisor.openLogs()
        }
      }
    }
    .padding(24)
  }
}
