package ua.home.meters.nativeplugin;

import android.app.Activity;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Base64;

import org.apache.cordova.CallbackContext;
import org.apache.cordova.CordovaPlugin;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;

public class MetersPlugin extends CordovaPlugin {
    private static final int REQ_NOTIFY = 701;
    private static final int REQ_SAVE = 702;
    private static final String POST = "android.permission.POST_NOTIFICATIONS";

    private CallbackContext notifyCallback;
    private CallbackContext saveCallback;
    private byte[] saveContent;
    private CallbackContext folderCallback;
    private static final int REQ_FOLDER = 703;

    private Context ctx() {
        return cordova.getActivity().getApplicationContext();
    }

    @Override
    public boolean execute(String action, JSONArray args, CallbackContext cb) throws JSONException {
        switch (action) {
            case "sync": {
                JSONObject o = args.getJSONObject(0);
                Set<String> done = new HashSet<>();
                JSONArray arr = o.getJSONArray("done");
                for (int i = 0; i < arr.length(); i++) done.add(arr.getString(i));
                Reminders.save(ctx(), o.getBoolean("enabled"), done,
                        o.getString("title"), o.getString("body"), o.getString("channel"));
                Reminders.ensureChannel(ctx());
                Reminders.schedule(ctx());
                Reminders.cancelShownIfDone(ctx());
                cb.success();
                return true;
            }
            case "status":
                cb.success(status());
                return true;
            case "requestNotifications":
                if (Build.VERSION.SDK_INT >= 33 && !cordova.hasPermission(POST)) {
                    notifyCallback = cb;
                    cordova.requestPermission(this, REQ_NOTIFY, POST);
                } else {
                    cb.success(status());
                }
                return true;
            case "requestBattery":
                requestBattery(cb);
                return true;
            case "openSettings":
                openSettings(args.getString(0), cb);
                return true;
            case "testNotification":
                Reminders.scheduleTest(ctx());
                cb.success();
                return true;
            case "copy": {
                final String text = args.getString(0);
                cordova.getActivity().runOnUiThread(() -> {
                    ClipboardManager cm = (ClipboardManager) ctx().getSystemService(Context.CLIPBOARD_SERVICE);
                    cm.setPrimaryClip(ClipData.newPlainText("meters", text));
                    cb.success();
                });
                return true;
            }
            case "saveFile": {
                try {
                    saveContent = args.getBoolean(3)
                            ? Base64.decode(args.getString(1), Base64.DEFAULT)
                            : args.getString(1).getBytes(StandardCharsets.UTF_8);
                } catch (IllegalArgumentException e) {
                    cb.error("data");
                    return true;
                }
                saveCallback = cb;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType(args.getString(2));
                i.putExtra(Intent.EXTRA_TITLE, args.getString(0));
                try {
                    cordova.startActivityForResult(this, i, REQ_SAVE);
                } catch (Exception e) {
                    cb.error(String.valueOf(e.getMessage()));
                }
                return true;
            }
            case "openFile":
            case "shareFile":
                sendFile("openFile".equals(action), Uri.parse(args.getString(0)), args.getString(1), cb);
                return true;
            case "chooseFolder": {
                folderCallback = cb;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                try {
                    cordova.startActivityForResult(this, i, REQ_FOLDER);
                } catch (Exception e) {
                    folderCallback = null;
                    cb.error(String.valueOf(e.getMessage()));
                }
                return true;
            }
            case "writeBackup": {
                final String name = args.getString(0);
                final String content = args.getString(1);
                cordova.getThreadPool().execute(() -> {
                    try {
                        BackupFolder.write(ctx(), name, content.getBytes(StandardCharsets.UTF_8));
                        cb.success();
                    } catch (Exception e) {
                        cb.error(String.valueOf(e.getMessage()));
                    }
                });
                return true;
            }
            case "releaseFolder":
                BackupFolder.release(ctx());
                cb.success();
                return true;
            default:
                return false;
        }
    }

    private JSONObject status() throws JSONException {
        Context c = ctx();
        JSONObject o = new JSONObject();
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        boolean notifications = Build.VERSION.SDK_INT < 24 || nm.areNotificationsEnabled();
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        o.put("notifications", notifications);
        o.put("battery", pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        o.put("exact", Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms());
        o.put("manufacturer", Build.MANUFACTURER);
        return o;
    }

    private boolean tryStart(Intent i) {
        try {
            cordova.getActivity().startActivity(i);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private Intent appDetails() {
        return new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + ctx().getPackageName()));
    }

    private void requestBattery(CallbackContext cb) {
        Intent direct = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + ctx().getPackageName()));
        if (tryStart(direct)
                || tryStart(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                || tryStart(appDetails())) {
            cb.success();
        } else {
            cb.error("unavailable");
        }
    }

    private void openSettings(String kind, CallbackContext cb) {
        boolean ok = false;
        String pkg = ctx().getPackageName();
        if ("notifications".equals(kind) && Build.VERSION.SDK_INT >= 26) {
            ok = tryStart(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, pkg));
        } else if ("exact".equals(kind) && Build.VERSION.SDK_INT >= 31) {
            ok = tryStart(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                    Uri.parse("package:" + pkg)));
        }
        if (!ok) ok = tryStart(appDetails());
        if (ok) cb.success(); else cb.error("unavailable");
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onRequestPermissionResult(int requestCode, String[] permissions, int[] grantResults)
            throws JSONException {
        if (requestCode == REQ_NOTIFY && notifyCallback != null) {
            JSONObject o = status();
            o.put("denied", grantResults.length == 0 || grantResults[0] != PackageManager.PERMISSION_GRANTED);
            notifyCallback.success(o);
            notifyCallback = null;
        }
    }

    private void sendFile(boolean view, Uri uri, String mime, CallbackContext cb) {
        Intent i;
        if (view) {
            i = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime);
        } else {
            Intent send = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri);
            send.setClipData(ClipData.newRawUri("", uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            i = Intent.createChooser(send, null);
        }
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (tryStart(i)) cb.success(); else cb.error("unavailable");
    }

    private void onFolderResult(int resultCode, Intent data) {
        final CallbackContext cb = folderCallback;
        folderCallback = null;
        if (cb == null) return;
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
            cb.error("cancelled");
            return;
        }
        final Uri tree = data.getData();
        cordova.getThreadPool().execute(() -> {
            try {
                cb.success(BackupFolder.select(ctx(), tree));
            } catch (Exception e) {
                cb.error(String.valueOf(e.getMessage()));
            }
        });
    }

    @Override
    public void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FOLDER) {
            onFolderResult(resultCode, data);
            return;
        }
        if (requestCode != REQ_SAVE || saveCallback == null) return;
        final CallbackContext cb = saveCallback;
        final byte[] content = saveContent;
        saveCallback = null;
        saveContent = null;
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
            cb.error("cancelled");
            return;
        }
        final Uri uri = data.getData();
        cordova.getThreadPool().execute(() -> {
            try (OutputStream out = ctx().getContentResolver().openOutputStream(uri, "wt")) {
                out.write(content);
                cb.success(new JSONObject().put("uri", uri.toString()));
            } catch (Exception e) {
                cb.error(String.valueOf(e.getMessage()));
            }
        });
    }
}
