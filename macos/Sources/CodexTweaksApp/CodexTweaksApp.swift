import AppKit
import CodexTweaksCore
import SwiftUI

@main
struct CodexTweaksApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
  @StateObject private var supervisor: HostSupervisor

  init() {
    let resources = Bundle.main.resourceURL ?? Bundle.main.bundleURL
    let paths = HostRuntimePaths.resolve(resourcesURL: resources)
    let supervisor = HostSupervisor(paths: paths)
    AppDelegate.supervisor = supervisor
    _supervisor = StateObject(wrappedValue: supervisor)
  }

  var body: some Scene {
    Window("Codex Tweaks", id: "control") {
      ControlView(supervisor: supervisor)
        .frame(minWidth: 480, idealWidth: 520, minHeight: 440, idealHeight: 500)
        .font(.system(size: 14))
    }
    .windowResizability(.contentSize)

    MenuBarExtra {
      MenuContent(supervisor: supervisor)
        .font(.system(size: 14))
    } label: {
      Label("Codex Tweaks", systemImage: supervisor.state.symbolName)
    }

    Settings {
      SettingsView(supervisor: supervisor)
        .frame(width: 480)
        .font(.system(size: 14))
    }
  }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
  static weak var supervisor: HostSupervisor?

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.setActivationPolicy(.accessory)
    Self.supervisor?.activate()
  }

  func applicationWillTerminate(_ notification: Notification) {
    Self.supervisor?.shutdown()
  }
}
