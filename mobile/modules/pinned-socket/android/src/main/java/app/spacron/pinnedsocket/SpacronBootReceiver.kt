package app.spacron.pinnedsocket

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Resumes the background alert service after reboot, app update, or task removal. */
class SpacronBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    if (
      action != Intent.ACTION_BOOT_COMPLETED &&
      action != Intent.ACTION_MY_PACKAGE_REPLACED &&
      action != SpacronAlertService.ACTION_RESTART
    ) {
      return
    }
    if (AlertServiceStore.load(context) != null) {
      SpacronAlertService.start(context)
    }
  }
}
