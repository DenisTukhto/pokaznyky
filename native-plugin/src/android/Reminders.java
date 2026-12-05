package ua.home.meters.nativeplugin;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import java.util.Calendar;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Напоминания 1-го числа в 8:00, 12:00, 15:00 и 20:00.
 * Всегда запланирован только один (ближайший) будильник; после срабатывания ставится следующий,
 * поэтому напоминания работают, даже если приложение месяцами не открывали.
 */
final class Reminders {
    static final int[] HOURS = {8, 12, 15, 20};
    static final String PREFS = "meters_reminders";
    private static final String CHANNEL = "meters_reminder";
    private static final int NOTIFY_ID = 1001;
    private static final int TEST_ID = 1002;

    private Reminders() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Период, за который снимают показания в этом месяце (предыдущий месяц), формат ГГГГ-ММ. */
    static String periodFor(Calendar when) {
        Calendar p = (Calendar) when.clone();
        p.set(Calendar.DAY_OF_MONTH, 1);
        p.add(Calendar.MONTH, -1);
        return String.format(Locale.US, "%04d-%02d", p.get(Calendar.YEAR), p.get(Calendar.MONTH) + 1);
    }

    static boolean isDone(Context c, String period) {
        return prefs(c).getStringSet("done", new HashSet<String>()).contains(period);
    }

    private static Calendar slot(Calendar base, int monthOffset, int hour) {
        Calendar s = (Calendar) base.clone();
        s.set(Calendar.DAY_OF_MONTH, 1);
        s.add(Calendar.MONTH, monthOffset);
        s.set(Calendar.HOUR_OF_DAY, hour);
        s.set(Calendar.MINUTE, 0);
        s.set(Calendar.SECOND, 0);
        s.set(Calendar.MILLISECOND, 0);
        return s;
    }

    private static Calendar nextSlot(Context c, long after) {
        Calendar now = Calendar.getInstance();
        now.setTimeInMillis(after);
        for (int m = 0; m <= 14; m++) {
            for (int hour : HOURS) {
                Calendar s = slot(now, m, hour);
                if (s.getTimeInMillis() > after && !isDone(c, periodFor(s))) return s;
            }
        }
        return null;
    }

    private static PendingIntent alarmIntent(Context c, long time) {
        Intent i = new Intent(c, ReminderReceiver.class);
        i.putExtra("time", time);
        return PendingIntent.getBroadcast(c, 1, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static void setAlarm(Context c, long time, PendingIntent pi) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        boolean exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms();
        try {
            if (exact) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, time, pi);
                return;
            }
        } catch (SecurityException ignored) { }
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, time, pi);
    }

    static void schedule(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        am.cancel(alarmIntent(c, 0));
        if (!prefs(c).getBoolean("enabled", false)) return;
        Calendar next = nextSlot(c, System.currentTimeMillis());
        if (next != null) {
            prefs(c).edit().putLong("next", next.getTimeInMillis()).apply();
            setAlarm(c, next.getTimeInMillis(), alarmIntent(c, next.getTimeInMillis()));
        }
    }

    /** Если телефон был выключен в момент напоминания 1-го числа, показываем его после включения. */
    static void showMissed(Context c) {
        SharedPreferences p = prefs(c);
        long next = p.getLong("next", 0);
        long now = System.currentTimeMillis();
        if (!p.getBoolean("enabled", false) || next == 0 || next > now) return;
        Calendar today = Calendar.getInstance();
        if (today.get(Calendar.DAY_OF_MONTH) == 1 && !isDone(c, periodFor(today))) show(c, false);
        p.edit().putLong("next", 0).apply();
    }

    static void cancelShownIfDone(Context c) {
        if (isDone(c, periodFor(Calendar.getInstance())) || !prefs(c).getBoolean("enabled", false)) {
            manager(c).cancel(NOTIFY_ID);
        }
    }

    private static NotificationManager manager(Context c) {
        return (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
    }

    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL,
                    prefs(c).getString("channel", "Нагадування"), NotificationManager.IMPORTANCE_HIGH);
            ch.enableVibration(true);
            manager(c).createNotificationChannel(ch);
        }
    }

    @SuppressWarnings("deprecation")
    static void show(Context c, boolean test) {
        ensureChannel(c);
        SharedPreferences p = prefs(c);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(c, CHANNEL)
                : new Notification.Builder(c).setPriority(Notification.PRIORITY_HIGH)
                        .setDefaults(Notification.DEFAULT_ALL);
        String title = p.getString("title", "Час записати показники");
        String body = p.getString("body", "Внесіть показники лічильників за минулий місяць");
        int icon = c.getResources().getIdentifier("ic_meter_notify", "drawable", c.getPackageName());
        b.setSmallIcon(icon != 0 ? icon : android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setAutoCancel(true);
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (open != null) {
            b.setContentIntent(PendingIntent.getActivity(c, 2, open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        }
        try {
            manager(c).notify(test ? TEST_ID : NOTIFY_ID, b.build());
        } catch (SecurityException ignored) { }
    }

    static void scheduleTest(Context c) {
        Intent i = new Intent(c, ReminderReceiver.class);
        i.putExtra("test", true);
        PendingIntent pi = PendingIntent.getBroadcast(c, 3, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        setAlarm(c, System.currentTimeMillis() + 15000, pi);
    }

    static void save(Context c, boolean enabled, Set<String> done, String title, String body, String channel) {
        prefs(c).edit().putBoolean("enabled", enabled).putStringSet("done", done)
                .putString("title", title).putString("body", body).putString("channel", channel).apply();
    }
}
