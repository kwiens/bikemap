import ExpoModulesCore

let shortcutEvent = "onShortcut"
let shortcutNotification = Notification.Name("BikemapShortcut")

/// The quick action that opened or resumed the app, held until JavaScript
/// takes it. A cold start delivers the action while React Native is still
/// loading, before anything could listen for an event.
final class PendingShortcut: @unchecked Sendable {
  static let shared = PendingShortcut()

  private let lock = NSLock()
  private var type: String?

  func set(_ type: String) {
    lock.lock()
    self.type = type
    lock.unlock()
  }

  func take() -> String? {
    lock.lock()
    defer { lock.unlock() }
    let taken = type
    type = nil
    return taken
  }
}

/// `takePendingShortcut()` returns the waiting action's type once;
/// `onShortcut` says one is waiting. The JavaScript side
/// (src/adapters/shortcuts.ts) turns the type into the shortcut's link.
public class BikemapShortcutsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BikemapShortcuts")

    Events(shortcutEvent)

    Function("takePendingShortcut") { () -> String? in
      return PendingShortcut.shared.take()
    }

    OnStartObserving(shortcutEvent) {
      NotificationCenter.default.addObserver(
        self,
        selector: #selector(handleShortcutNotification),
        name: shortcutNotification,
        object: nil
      )
    }

    OnStopObserving(shortcutEvent) {
      NotificationCenter.default.removeObserver(
        self,
        name: shortcutNotification,
        object: nil
      )
    }
  }

  @objc func handleShortcutNotification(_ notification: Notification) {
    sendEvent(shortcutEvent, [:])
  }
}
