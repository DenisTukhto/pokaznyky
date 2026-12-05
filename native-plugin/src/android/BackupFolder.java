package ua.home.meters.nativeplugin;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Папка автокопий, выбранная пользователем. Трогаем в ней только файлы pokaznyky-auto-*. */
final class BackupFolder {
    private static final Pattern NAME = Pattern.compile("^pokaznyky-auto-(\\d{8})-(\\d{6}).*\\.json$");
    private static final String KEY = "backupTree";
    private static final int KEEP_DAYS = 3;
    private static final int FLAGS = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;

    private BackupFolder() {}

    private static final class Entry {
        final String id, day, stamp;
        Entry(String id, String day, String time) {
            this.id = id;
            this.day = day;
            this.stamp = day + time;
        }
    }

    private static Uri saved(Context c) {
        String s = Reminders.prefs(c).getString(KEY, null);
        return s == null ? null : Uri.parse(s);
    }

    static synchronized JSONObject select(Context c, Uri tree) throws IOException, JSONException {
        c.getContentResolver().takePersistableUriPermission(tree, FLAGS);
        Uri old = saved(c);
        if (old != null && !old.equals(tree)) releaseUri(c, old);
        Reminders.prefs(c).edit().putString(KEY, tree.toString()).apply();

        String name = DocumentsContract.getTreeDocumentId(tree);
        Uri root = DocumentsContract.buildDocumentUriUsingTree(tree, name);
        try (Cursor cur = c.getContentResolver().query(root,
                new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            if (cur != null && cur.moveToFirst() && cur.getString(0) != null) name = cur.getString(0);
        }
        return new JSONObject().put("name", name).put("backups", list(c, tree).size());
    }

    private static void releaseUri(Context c, Uri tree) {
        try {
            c.getContentResolver().releasePersistableUriPermission(tree, FLAGS);
        } catch (SecurityException ignored) { }
    }

    static synchronized void release(Context c) {
        Uri tree = saved(c);
        if (tree != null) releaseUri(c, tree);
        Reminders.prefs(c).edit().remove(KEY).apply();
    }

    private static List<Entry> list(Context c, Uri tree) throws IOException {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree,
                DocumentsContract.getTreeDocumentId(tree));
        List<Entry> out = new ArrayList<>();
        try (Cursor cur = c.getContentResolver().query(children, new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            if (cur == null) throw new IOException("folder unavailable");
            while (cur.moveToNext()) {
                String name = cur.getString(1);
                if (name == null) continue;
                Matcher m = NAME.matcher(name);
                if (m.matches()) out.add(new Entry(cur.getString(0), m.group(1), m.group(2)));
            }
        }
        return out;
    }

    /** Сначала записываем новую копию, и только после успеха удаляем лишние старые. */
    static synchronized void write(Context c, String name, byte[] data) throws Exception {
        Uri tree = saved(c);
        if (tree == null) throw new IOException("no folder");
        ContentResolver resolver = c.getContentResolver();
        Uri root = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        Uri file = DocumentsContract.createDocument(resolver, root, "application/json", name);
        if (file == null) throw new IOException("create failed");
        try (OutputStream out = resolver.openOutputStream(file, "w")) {
            if (out == null) throw new IOException("open failed");
            out.write(data);
        } catch (Exception e) {
            try {
                DocumentsContract.deleteDocument(resolver, file);
            } catch (Exception ignored) { }
            throw e;
        }
        try {
            prune(c, tree, DocumentsContract.getDocumentId(file));
        } catch (Exception ignored) {
            // Новая копия уже сохранена; неудачная уборка не является ошибкой.
        }
    }

    /** Оставляем по одной (самой новой) копии за каждый из 3 последних дней с изменениями. */
    private static void prune(Context c, Uri tree, String newId) throws Exception {
        List<Entry> entries = list(c, tree);
        Collections.sort(entries, (a, b) -> b.stamp.compareTo(a.stamp));
        Set<String> days = new HashSet<>();
        for (Entry e : entries) {
            if (e.id.equals(newId)) days.add(e.day);
        }
        for (Entry e : entries) {
            if (e.id.equals(newId)) continue;
            if (!days.contains(e.day) && days.size() < KEEP_DAYS) {
                days.add(e.day);
                continue;
            }
            DocumentsContract.deleteDocument(c.getContentResolver(),
                    DocumentsContract.buildDocumentUriUsingTree(tree, e.id));
        }
    }
}
