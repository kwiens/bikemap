package expo.modules.ridenotification

import android.app.Notification
import android.app.NotificationManager
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Rewrites the text of the notification that expo-location's foreground
// service shows while a ride records, so the lock screen carries the ride's
// time and distance.
//
// expo-location has no call for this: `startLocationUpdatesAsync` with new
// options restarts the location request and refuses to run from the
// background, which is exactly when the lock screen is showing. Android's
// documented way to change a foreground service's notification is to post
// it again under the same id, so this finds the service's notification by
// its channel (expo-location names it "<app>:<task name>"), rebuilds it with
// `recoverBuilder` (keeping its icon, tap action and flags) and reposts it.
//
// Only an active foreground-service notification is ever touched: when the
// service has stopped there is nothing to find, and nothing is posted.
class RideNotificationModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RideNotification")

    // Returns false when there was no such notification to update.
    Function("update") { channelSuffix: String, title: String, body: String, clockStartedAt: Double? ->
      // Notification channels, and expo-location's foreground service with
      // them, start at Android 8.
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@Function false
      val context = appContext.reactContext ?: return@Function false
      val manager = context.getSystemService(NotificationManager::class.java)
        ?: return@Function false
      val current = manager.activeNotifications.firstOrNull {
        (it.notification.flags and Notification.FLAG_FOREGROUND_SERVICE) != 0 &&
          it.notification.channelId?.endsWith(channelSuffix) == true
      } ?: return@Function false

      val builder = Notification.Builder.recoverBuilder(context, current.notification)
        .setContentTitle(title)
        .setContentText(body)
        .setOnlyAlertOnce(true)
      if (clockStartedAt != null) {
        // The system ticks the chronometer itself: no update per second.
        builder.setWhen(clockStartedAt.toLong()).setShowWhen(true).setUsesChronometer(true)
      } else {
        builder.setUsesChronometer(false).setShowWhen(false)
      }
      manager.notify(current.tag, current.id, builder.build())
      true
    }
  }
}
