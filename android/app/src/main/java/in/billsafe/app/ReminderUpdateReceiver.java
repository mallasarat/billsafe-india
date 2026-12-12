package in.billsafe.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import com.capacitorjs.plugins.localnotifications.LocalNotificationRestoreReceiver;

/**
 * Restores scheduled local warranty and reorder notifications immediately after an app update
 * (`ACTION_MY_PACKAGE_REPLACED`), complementing the plugin's BOOT_COMPLETED receiver.
 */
public class ReminderUpdateReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) {
            return;
        }
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) {
            return;
        }
        try {
            new LocalNotificationRestoreReceiver().onReceive(context, intent);
        } catch (Exception ignored) {
            // Re-rescheduled cleanly from Dexie on next app launch if background restore fails
        }
    }
}
