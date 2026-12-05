package ua.home.meters.nativeplugin;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import java.util.Calendar;

public class ReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent.getBooleanExtra("test", false)) {
            Reminders.show(context, true);
            return;
        }
        Calendar when = Calendar.getInstance();
        long time = intent.getLongExtra("time", 0);
        if (time > 0) when.setTimeInMillis(time);
        // Сильно опоздавшее напоминание (не в тот день) не показываем.
        boolean fresh = System.currentTimeMillis() - when.getTimeInMillis() < 24L * 60 * 60 * 1000;
        if (fresh && !Reminders.isDone(context, Reminders.periodFor(when))) {
            Reminders.show(context, false);
        }
        Reminders.schedule(context);
    }
}
