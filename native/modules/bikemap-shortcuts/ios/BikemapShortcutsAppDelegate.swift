import ExpoModulesCore

/// Receives home-screen quick actions. Under the scene life cycle (SDK 58)
/// Expo's scene delegate forwards both kinds here: one that cold-starts the
/// app (from the scene's connection options) and one chosen while it runs.
public class BikemapShortcutsAppDelegate: ExpoAppDelegateSubscriber {
  #if os(iOS)
  public func application(
    _ application: UIApplication,
    performActionFor shortcutItem: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    PendingShortcut.shared.set(shortcutItem.type)
    NotificationCenter.default.post(name: shortcutNotification, object: nil)
    completionHandler(true)
  }
  #endif
}
