package com.selectra.app;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.pm.Signature;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Point;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.os.storage.StorageManager;
import android.os.storage.StorageVolume;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.webkit.MimeTypeMap;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.exifinterface.media.ExifInterface;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.auth.GoogleAuthUtil;
import com.google.android.gms.auth.UserRecoverableAuthException;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import com.google.android.gms.auth.api.signin.GoogleSignInClient;
import com.google.android.gms.auth.api.signin.GoogleSignInOptions;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Task;
import com.google.android.gms.tasks.Tasks;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

@CapacitorPlugin(
    name = "SelectraNative",
    permissions = {
        @Permission(
            alias = "legacyStorage",
            strings = {
                Manifest.permission.READ_EXTERNAL_STORAGE,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            }
        ),
        @Permission(
            alias = "notifications",
            strings = {
                "android.permission.POST_NOTIFICATIONS"
            }
        )
    }
)
public class SelectraNativePlugin extends Plugin {

    public static volatile String pendingOpenTab = null;

    private static final String PREFS_SAF = "selectra_saf_trees_v1";
    private static final String PREFS_FS = "selectra_fs_folders_v1";
    private static final String PREFS_SHARED = "selectra_shared_sessions_v1";
    private static final String SHARED_CACHE_ROOT_DIR = "shared_sessions";
    private static final int MAX_PERSISTED_SHARED_SESSIONS = 8;
    private static final Object SHARED_SESSION_LOCK = new Object();
    private static final ExecutorService SHARE_INGEST_EXECUTOR = Executors.newSingleThreadExecutor();
    private static final AtomicLong SHARE_SESSION_SEQ = new AtomicLong(0L);
    private static volatile JSONObject pendingSharedSessionJson = null;
    private static volatile Future<?> pendingSharedIngestFuture = null;
    private static final String DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
    private static final String PHOTOS_APPEND_SCOPE = "https://www.googleapis.com/auth/photoslibrary.appendonly";
    private static final String PHOTOS_APPCREATED_SCOPE = "https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata";
    private static final String PHOTOS_OAUTH_SCOPE = "oauth2:" + PHOTOS_APPEND_SCOPE + " " + PHOTOS_APPCREATED_SCOPE;

    private static final Set<String> IGNORED_DIRS = new HashSet<>(Arrays.asList(
        "liked",
        "_vyrazene",
        "_trash",
        ".trash",
        ".trashed",
        "lost.dir",
        "system volume information",
        ".android_secure"
    ));

    private static final Set<String> SUPPORTED_EXTS = new HashSet<>(Arrays.asList(
        "jpg", "jpeg", "png", "webp", "heic", "heif", "avif", "gif", "bmp", "tif", "tiff",
        "cr3", "cr2", "crw", "nef", "nrw", "arw", "sr2", "srf", "dng", "raf", "orf", "rw2",
        "pef", "raw", "rwl", "iiq", "3fr"
    ));

    private static final Set<String> RASTER_THUMB_EXTS = new HashSet<>(Arrays.asList(
        "jpg", "jpeg", "png", "webp", "bmp", "heic", "heif"
    ));

    private static final String[] DOC_PROJECTION = new String[] {
        DocumentsContract.Document.COLUMN_DOCUMENT_ID,
        DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        DocumentsContract.Document.COLUMN_MIME_TYPE,
        DocumentsContract.Document.COLUMN_SIZE,
        DocumentsContract.Document.COLUMN_LAST_MODIFIED
    };

    private static final String TAG = "SelectraNative";
    private static final AtomicLong TEMP_FILE_SEQ = new AtomicLong(0L);
    private static final AtomicLong RAW_CACHE_WRITE_COUNT = new AtomicLong(0L);
    private static final Object SHARE_CACHE_LOCK = new Object();
    private static final int MAX_SHARED_URIS = 500;
    private static final long MAX_SHARED_STAGE_BYTES = 512L * 1024L * 1024L;
    private static final long STALE_TMP_AGE_MS = 6L * 60L * 60L * 1000L;
    private static final int RAW_THUMB_MAX_FILES = 800;
    private static final long RAW_THUMB_MAX_BYTES = 40L * 1024L * 1024L;
    private static final int RAW_PREVIEW_MAX_FILES = 200;
    private static final long RAW_PREVIEW_MAX_BYTES = 150L * 1024L * 1024L;
    private static final long GALLERY_CACHE_TTL_MS = 60_000L;
    private static final int MAX_GALLERY_DEPTH = 5;
    private static final int MAX_GALLERY_DIRS = 1200;
    private static final int MAX_GALLERY_PHOTOS = 40000;
    private static final int MAX_OPEN_ALL_PHOTOS = 4000;
    private static final String GALLERY_ALL_FOLDER_ID = "gallery-all";
    private static final Object GALLERY_CACHE_LOCK = new Object();
    private static volatile GallerySnapshot cachedGallerySnapshot = null;

    static void invalidateGalleryCache() {
        synchronized (GALLERY_CACHE_LOCK) {
            cachedGallerySnapshot = null;
        }
    }

    private static final class DirectVolumeInfo {
        final String id;
        final String name;
        final String canonicalPath;
        final String volumeType;

        DirectVolumeInfo(String id, String name, String canonicalPath, String volumeType) {
            this.id = id;
            this.name = name;
            this.canonicalPath = canonicalPath;
            this.volumeType = volumeType;
        }
    }

    private static final class GalleryPhotoRecord {
        final String id;
        final String uri;
        final String name;
        final String relativePath;
        final String mimeType;
        final long sizeBytes;
        final long lastModifiedMs;
        final String albumId;
        final String albumName;
        final String albumPath;
        final String albumRelativePath;
        final boolean isRaw;
        final String fileExtension;
        final String monthKey;
        final int year;
        final int month;

        GalleryPhotoRecord(
            String id,
            String uri,
            String name,
            String relativePath,
            String mimeType,
            long sizeBytes,
            long lastModifiedMs,
            String albumId,
            String albumName,
            String albumPath,
            String albumRelativePath,
            boolean isRaw,
            String fileExtension,
            String monthKey,
            int year,
            int month
        ) {
            this.id = id;
            this.uri = uri;
            this.name = name;
            this.relativePath = relativePath;
            this.mimeType = mimeType;
            this.sizeBytes = sizeBytes;
            this.lastModifiedMs = lastModifiedMs;
            this.albumId = albumId;
            this.albumName = albumName;
            this.albumPath = albumPath;
            this.albumRelativePath = albumRelativePath;
            this.isRaw = isRaw;
            this.fileExtension = fileExtension;
            this.monthKey = monthKey;
            this.year = year;
            this.month = month;
        }

        JSObject toGalleryJsObject() {
            JSObject obj = new JSObject();
            obj.put("id", id);
            obj.put("uri", uri);
            obj.put("name", name);
            obj.put("relativePath", relativePath);
            obj.put("mimeType", mimeType);
            obj.put("sizeBytes", sizeBytes);
            obj.put("lastModifiedMs", lastModifiedMs);
            obj.put("albumId", albumId);
            obj.put("albumName", albumName);
            obj.put("albumPath", albumPath);
            obj.put("albumRelativePath", albumRelativePath);
            obj.put("isRaw", isRaw);
            obj.put("fileExtension", fileExtension);
            return obj;
        }

        JSObject toDescriptorJsObject() {
            JSObject obj = new JSObject();
            obj.put("id", id);
            obj.put("uri", uri);
            obj.put("name", name);
            obj.put("relativePath", relativePath);
            obj.put("mimeType", mimeType);
            obj.put("sizeBytes", sizeBytes);
            obj.put("lastModifiedMs", lastModifiedMs);
            return obj;
        }
    }

    private static final class GalleryAlbumRecord {
        final String id;
        final String name;
        final String path;
        final String relativePath;
        final String volumeType;
        final String volumeLabel;
        final boolean isPrimaryCamera;
        final int photoCount;
        final int rawCount;
        final long latestModifiedMs;
        final GalleryPhotoRecord coverPhoto;
        final List<GalleryPhotoRecord> photos;

        GalleryAlbumRecord(
            String id,
            String name,
            String path,
            String relativePath,
            String volumeType,
            String volumeLabel,
            boolean isPrimaryCamera,
            int photoCount,
            int rawCount,
            long latestModifiedMs,
            GalleryPhotoRecord coverPhoto,
            List<GalleryPhotoRecord> photos
        ) {
            this.id = id;
            this.name = name;
            this.path = path;
            this.relativePath = relativePath;
            this.volumeType = volumeType;
            this.volumeLabel = volumeLabel;
            this.isPrimaryCamera = isPrimaryCamera;
            this.photoCount = photoCount;
            this.rawCount = rawCount;
            this.latestModifiedMs = latestModifiedMs;
            this.coverPhoto = coverPhoto;
            this.photos = photos;
        }

        JSObject toJsObject() {
            JSObject obj = new JSObject();
            obj.put("id", id);
            obj.put("name", name);
            obj.put("path", path);
            obj.put("relativePath", relativePath);
            obj.put("volumeType", volumeType);
            obj.put("volumeLabel", volumeLabel);
            obj.put("photoCount", photoCount);
            obj.put("rawCount", rawCount);
            obj.put("latestModifiedMs", latestModifiedMs);
            if (coverPhoto != null) {
                obj.put("coverPhoto", coverPhoto.toGalleryJsObject());
            }
            return obj;
        }
    }

    private static final class GallerySnapshot {
        final long createdAtMs;
        final List<GalleryAlbumRecord> albums;
        final Map<String, GalleryAlbumRecord> albumsByPath;
        final List<GalleryPhotoRecord> allPhotos;

        GallerySnapshot(
            long createdAtMs,
            List<GalleryAlbumRecord> albums,
            Map<String, GalleryAlbumRecord> albumsByPath,
            List<GalleryPhotoRecord> allPhotos
        ) {
            this.createdAtMs = createdAtMs;
            this.albums = albums;
            this.albumsByPath = albumsByPath;
            this.allPhotos = allPhotos;
        }
    }

    private final ExecutorService ioExecutor = Executors.newFixedThreadPool(4);
    private final ExecutorService networkExecutor = Executors.newFixedThreadPool(3);
    private final ExecutorService thumbExecutor = Executors.newFixedThreadPool(3);
    private final ExecutorService bgControlExecutor = Executors.newSingleThreadExecutor();
    private volatile GoogleSignInAccount pendingConsentAccount = null;
    private volatile GoogleSignInAccount pendingPhotosConsentAccount = null;
    private volatile File pendingUpdateApkFile = null;

    private boolean runOnUiThreadSafe(PluginCall call, Runnable action) {
        Activity act = getActivity();
        if (act == null || act.isFinishing() || act.isDestroyed()) {
            if (call != null) {
                call.reject("Aplikace není v popředí.");
            }
            return false;
        }
        act.runOnUiThread(action);
        return true;
    }

    private static void pruneCacheDir(File dir, int maxFiles, long maxTotalBytes, long maxTmpAgeMs) {
        if (dir == null || !dir.exists() || !dir.isDirectory()) return;
        try {
            File[] files = dir.listFiles();
            if (files == null || files.length == 0) return;
            long now = System.currentTimeMillis();
            List<File> kept = new ArrayList<>(files.length);
            long totalBytes = 0L;
            for (File f : files) {
                if (f == null || !f.isFile()) continue;
                String name = f.getName();
                if (name != null && (name.endsWith(".tmp") || name.endsWith(".part"))) {
                    if (maxTmpAgeMs >= 0L && now - f.lastModified() > maxTmpAgeMs) {
                        f.delete();
                    }
                    continue;
                }
                kept.add(f);
                totalBytes += Math.max(0L, f.length());
            }
            if (kept.size() <= maxFiles && totalBytes <= maxTotalBytes) {
                return;
            }
            Collections.sort(kept, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
            int count = kept.size();
            for (File f : kept) {
                if (count <= maxFiles && totalBytes <= maxTotalBytes) break;
                long len = Math.max(0L, f.length());
                if (f.delete()) {
                    count--;
                    totalBytes = Math.max(0L, totalBytes - len);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Cache prune failed for " + dir.getName() + ": " + e.getMessage());
        }
    }

    private static void deleteOlderFiles(File dir, long maxAgeMs) {
        if (dir == null || !dir.exists() || !dir.isDirectory()) return;
        try {
            File[] files = dir.listFiles();
            if (files == null) return;
            long cutoff = System.currentTimeMillis() - maxAgeMs;
            for (File f : files) {
                if (f != null && f.isFile() && f.lastModified() < cutoff) {
                    f.delete();
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Temp cleanup failed for " + dir.getName() + ": " + e.getMessage());
        }
    }

    private static JSArray toJsArray(JSONArray src) {
        JSArray out = new JSArray();
        if (src == null) return out;
        for (int i = 0; i < src.length(); i++) {
            Object val = src.opt(i);
            if (val instanceof JSONObject) {
                try {
                    out.put(new JSObject(val.toString()));
                } catch (Exception ignored) {
                }
            } else if (val instanceof JSONArray) {
                out.put(toJsArray((JSONArray) val));
            } else if (val != null) {
                out.put(val);
            }
        }
        return out;
    }

    @Override
    public void load() {
        super.load();
        SelectraBackgroundService.setStateListener((jobsSnapshot, meta) -> {
            try {
                JSObject payload = new JSObject();
                payload.put("jobs", toJsArray(jobsSnapshot));
                if (meta != null) {
                    payload.put("meta", new JSObject(meta.toString()));
                }
                notifyListeners("backgroundJobsUpdated", payload, false);
            } catch (Exception ignored) {
            }
        });
        SelectraBackgroundService.resumePendingJobsIfAny(getContext());
        final Context appCtx = getContext() != null ? getContext().getApplicationContext() : null;
        if (appCtx != null) {
            bgControlExecutor.execute(() -> {
                File cacheDir = appCtx.getCacheDir();
                deleteOlderFiles(new File(cacheDir, "bg_raw_jpg_tmp"), STALE_TMP_AGE_MS);
                deleteOlderFiles(new File(cacheDir, "bg_upload_tmp"), STALE_TMP_AGE_MS);
                pruneCacheDir(new File(cacheDir, "raw_thumbs_v2"), RAW_THUMB_MAX_FILES, RAW_THUMB_MAX_BYTES, STALE_TMP_AGE_MS);
                pruneCacheDir(new File(cacheDir, "raw_previews_v2"), RAW_PREVIEW_MAX_FILES, RAW_PREVIEW_MAX_BYTES, STALE_TMP_AGE_MS);
            });
        }
    }

    @Override
    protected void handleOnDestroy() {
        SelectraBackgroundService.setStateListener(null);
        ioExecutor.shutdownNow();
        networkExecutor.shutdownNow();
        thumbExecutor.shutdownNow();
        bgControlExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    private String computeFolderId(Uri treeUri) {
        int hash = treeUri.toString().hashCode();
        return "saf-tree-" + Integer.toUnsignedString(hash, 36);
    }

    private String computeSafSubfolderId(Uri treeUri, String docId) {
        String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
        if (docId == null || docId.isEmpty() || docId.equals(rootDocId)) {
            return computeFolderId(treeUri);
        }
        int hash = (treeUri.toString() + "::" + docId).hashCode();
        return "saf-sub-" + Integer.toUnsignedString(hash, 36);
    }

    private String computeFsFolderId(String canonicalPath) {
        int hash = canonicalPath.hashCode();
        return "fs-" + Integer.toUnsignedString(hash, 36);
    }

    private static boolean isFileSchemeUri(String uriStr) {
        if (uriStr == null) return false;
        return uriStr.startsWith("file://") || uriStr.startsWith("/");
    }

    private static File resolveFileFromUri(String uriStr) {
        if (uriStr == null || uriStr.isEmpty()) return null;
        if (uriStr.startsWith("/")) {
            return new File(uriStr);
        }
        if (uriStr.startsWith("file://")) {
            Uri parsed = Uri.parse(uriStr);
            String p = parsed.getPath();
            if (p != null && !p.isEmpty()) {
                return new File(p);
            }
        }
        return null;
    }

    static String guessMimeTypeForFileName(String name) {
        String ext = getExtensionLower(name);
        if (ext.isEmpty()) return "application/octet-stream";
        String mapped = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        if (mapped != null && !mapped.isEmpty()) return mapped;
        if ("jpg".equals(ext) || "jpeg".equals(ext)) return "image/jpeg";
        if ("png".equals(ext)) return "image/png";
        if ("webp".equals(ext)) return "image/webp";
        if ("heic".equals(ext) || "heif".equals(ext)) return "image/heic";
        return "application/octet-stream";
    }

    private boolean hasAllFilesPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager();
        }
        return ContextCompat.checkSelfPermission(
            getContext(),
            Manifest.permission.READ_EXTERNAL_STORAGE
        ) == PackageManager.PERMISSION_GRANTED;
    }

    private void savePersistedFsFolder(String folderId, String folderName, String canonicalPath) {
        savePersistedFsFolder(folderId, folderName, canonicalPath, true);
    }

    private void savePersistedFsFolder(String folderId, String folderName, String canonicalPath, boolean recursive) {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_FS, Context.MODE_PRIVATE);
            JSONObject obj = new JSONObject();
            obj.put("folderId", folderId);
            obj.put("folderName", folderName);
            obj.put("path", canonicalPath);
            obj.put("recursive", recursive);
            obj.put("updatedAtMs", System.currentTimeMillis());
            prefs.edit().putString(folderId, obj.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    private boolean getPersistedFsRecursive(String folderId) {
        if (folderId == null || folderId.isEmpty()) return true;
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_FS, Context.MODE_PRIVATE);
            String raw = prefs.getString(folderId, null);
            if (raw == null) return true;
            JSONObject obj = new JSONObject(raw);
            return obj.optBoolean("recursive", true);
        } catch (Exception e) {
            return true;
        }
    }

    private String getPersistedFsPath(String folderId) {
        return getPersistedFsPathStatic(getContext(), folderId);
    }

    private String extractDocumentDisplayName(ContentResolver resolver, Uri treeUri, String docId, String fallback) {
        try {
            Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
            try (Cursor c = resolver.query(
                docUri,
                new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME },
                null,
                null,
                null
            )) {
                if (c != null && c.moveToFirst() && !c.isNull(0)) {
                    String name = c.getString(0);
                    if (name != null && !name.trim().isEmpty()) {
                        return name.trim();
                    }
                }
            }
            if (docId != null) {
                int slash = docId.lastIndexOf('/');
                if (slash >= 0 && slash + 1 < docId.length()) {
                    return docId.substring(slash + 1);
                }
                int colon = docId.lastIndexOf(':');
                if (colon >= 0 && colon + 1 < docId.length()) {
                    return docId.substring(colon + 1);
                }
            }
        } catch (Exception ignored) {
        }
        return (fallback != null && !fallback.isEmpty()) ? fallback : "Lokální složka";
    }

    private String extractFolderDisplayName(ContentResolver resolver, Uri treeUri) {
        String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
        return extractDocumentDisplayName(resolver, treeUri, rootDocId, "Lokální složka");
    }

    private void savePersistedTree(String folderId, String folderName, Uri treeUri) {
        String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
        savePersistedSafEntry(folderId, folderName, treeUri, rootDocId, true, true, null);
    }

    private void savePersistedSafEntry(
        String folderId,
        String folderName,
        Uri treeUri,
        String docId,
        boolean markAsRoot
    ) {
        savePersistedSafEntry(folderId, folderName, treeUri, docId, markAsRoot, true, null);
    }

    private void savePersistedSafEntry(
        String folderId,
        String folderName,
        Uri treeUri,
        String docId,
        boolean markAsRoot,
        boolean markOpenedForCulling
    ) {
        savePersistedSafEntry(folderId, folderName, treeUri, docId, markAsRoot, markOpenedForCulling, null);
    }

    private void savePersistedSafEntry(
        String folderId,
        String folderName,
        Uri treeUri,
        String docId,
        boolean markAsRoot,
        boolean markOpenedForCulling,
        String folderPath
    ) {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_SAF, Context.MODE_PRIVATE);
            boolean keepRoot = markAsRoot;
            boolean keepCulled = markOpenedForCulling;
            String keepFolderPath = (folderPath != null && !folderPath.trim().isEmpty()) ? folderPath.trim() : null;
            String existingRaw = prefs.getString(folderId, null);
            if (existingRaw != null) {
                try {
                    JSONObject prev = new JSONObject(existingRaw);
                    if (!keepRoot && prev.optBoolean("isRoot", false)) {
                        keepRoot = true;
                    }
                    if (!keepCulled && prev.optBoolean("openedForCulling", true)) {
                        keepCulled = true;
                    }
                    if (keepFolderPath == null) {
                        String prevPath = prev.optString("folderPath", "");
                        if (!prevPath.isEmpty()) {
                            keepFolderPath = prevPath;
                        }
                    }
                } catch (Exception ignored) {
                }
            }
            JSONObject obj = new JSONObject();
            obj.put("folderId", folderId);
            obj.put("folderName", folderName);
            obj.put("treeUri", treeUri.toString());
            if (docId != null && !docId.isEmpty()) {
                obj.put("docId", docId);
            }
            if (keepFolderPath != null && !keepFolderPath.isEmpty()) {
                obj.put("folderPath", keepFolderPath);
            }
            obj.put("isRoot", keepRoot);
            obj.put("openedForCulling", keepCulled);
            obj.put("updatedAtMs", System.currentTimeMillis());
            prefs.edit().putString(folderId, obj.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    private JSONObject getPersistedSafRecord(String folderId) {
        if (folderId == null || folderId.isEmpty()) return null;
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS_SAF, Context.MODE_PRIVATE);
            String raw = prefs.getString(folderId, null);
            if (raw == null) return null;
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    private Uri getPersistedTreeUri(String folderId) {
        JSONObject obj = getPersistedSafRecord(folderId);
        if (obj == null) return null;
        String uriStr = obj.optString("treeUri", "");
        if (uriStr.isEmpty()) return null;
        return Uri.parse(uriStr);
    }

    private String getPersistedSafDocId(String folderId, Uri treeUri) {
        JSONObject obj = getPersistedSafRecord(folderId);
        if (obj != null) {
            String stored = obj.optString("docId", "");
            if (!stored.isEmpty()) return stored;
        }
        return DocumentsContract.getTreeDocumentId(treeUri);
    }

    private boolean hasValidPersistedPermission(ContentResolver resolver, Uri treeUri) {
        List<UriPermission> perms = resolver.getPersistedUriPermissions();
        String target = treeUri.toString();
        for (UriPermission p : perms) {
            if (p.getUri().toString().equals(target) && p.isReadPermission()) {
                return true;
            }
        }
        return false;
    }

    private static String getExtensionLower(String name) {
        if (name == null) return "";
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot + 1 >= name.length()) return "";
        return name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    private static boolean isSupportedPhotoEntry(String name, String mime) {
        String ext = getExtensionLower(name);
        if (SUPPORTED_EXTS.contains(ext)) return true;
        return mime != null && mime.startsWith("image/");
    }

    private void scanDirectoryRecursive(
        ContentResolver resolver,
        Uri treeUri,
        String folderId,
        String parentDocId,
        String relativePrefix,
        int depth,
        JSArray outFiles
    ) {
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        try (Cursor c = resolver.query(childrenUri, DOC_PROJECTION, null, null, null)) {
            if (c == null) return;
            while (c.moveToNext()) {
                String docId = c.getString(0);
                String name = c.isNull(1) ? "" : c.getString(1);
                String mime = c.isNull(2) ? "" : c.getString(2);
                long size = c.isNull(3) ? 0L : c.getLong(3);
                long lastMod = c.isNull(4) ? 0L : c.getLong(4);

                if (docId == null || name == null || name.isEmpty()) continue;

                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    if (depth < 2) {
                        String lower = name.trim().toLowerCase(Locale.ROOT);
                        if (!lower.startsWith(".") && !IGNORED_DIRS.contains(lower)) {
                            String nextPrefix = relativePrefix.isEmpty()
                                ? name
                                : (relativePrefix + "/" + name);
                            scanDirectoryRecursive(
                                resolver,
                                treeUri,
                                folderId,
                                docId,
                                nextPrefix,
                                depth + 1,
                                outFiles
                            );
                        }
                    }
                } else {
                    if (name.startsWith(".")) continue;
                    if (!isSupportedPhotoEntry(name, mime)) continue;

                    Uri fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                    String relPath = relativePrefix.isEmpty()
                        ? name
                        : (relativePrefix + "/" + name);

                    JSObject item = new JSObject();
                    item.put("id", "saf:" + folderId + ":" + docId);
                    item.put("uri", fileUri.toString());
                    item.put("name", name);
                    item.put("relativePath", relPath);
                    item.put("mimeType", mime);
                    item.put("sizeBytes", size);
                    item.put("lastModifiedMs", lastMod);
                    outFiles.put(item);
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void scanFileDirectoryRecursive(
        File dir,
        String folderId,
        String relativePrefix,
        int depth,
        JSArray outFiles
    ) {
        scanFileDirectoryRecursive(dir, folderId, relativePrefix, depth, 2, outFiles);
    }

    private void scanFileDirectoryRecursive(
        File dir,
        String folderId,
        String relativePrefix,
        int depth,
        int maxDepth,
        JSArray outFiles
    ) {
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (child == null) continue;
            String name = child.getName();
            if (name == null || name.isEmpty() || name.startsWith(".")) continue;
            if (child.isDirectory()) {
                if (depth < maxDepth && child.canRead()) {
                    String lower = name.trim().toLowerCase(Locale.ROOT);
                    if (!IGNORED_DIRS.contains(lower)) {
                        String nextPrefix = relativePrefix.isEmpty()
                            ? name
                            : (relativePrefix + "/" + name);
                        scanFileDirectoryRecursive(child, folderId, nextPrefix, depth + 1, maxDepth, outFiles);
                    }
                }
            } else if (child.isFile()) {
                String mime = guessMimeTypeForFileName(name);
                if (!isSupportedPhotoEntry(name, mime)) continue;
                String relPath = relativePrefix.isEmpty()
                    ? name
                    : (relativePrefix + "/" + name);
                JSObject item = new JSObject();
                item.put("id", "fs:" + folderId + ":" + relPath);
                item.put("uri", Uri.fromFile(child).toString());
                item.put("name", name);
                item.put("relativePath", relPath);
                item.put("mimeType", mime);
                item.put("sizeBytes", child.length());
                item.put("lastModifiedMs", child.lastModified());
                outFiles.put(item);
            }
        }
    }

    @PluginMethod
    public void getStoragePermissionStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasAllFilesPermission());
        ret.put("apiLevel", Build.VERSION.SDK_INT);
        ret.put("requiresAllFilesSettings", Build.VERSION.SDK_INT >= Build.VERSION_CODES.R);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestAllFilesAccess(PluginCall call) {
        if (hasAllFilesPermission()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                    Uri.parse("package:" + getContext().getPackageName())
                );
                startActivityForResult(call, intent, "handleAllFilesPermissionResult");
            } catch (Exception e) {
                try {
                    Intent fallback = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                    startActivityForResult(call, fallback, "handleAllFilesPermissionResult");
                } catch (Exception ex) {
                    try {
                        Intent appDetails = new Intent(
                            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.parse("package:" + getContext().getPackageName())
                        );
                        startActivityForResult(call, appDetails, "handleAllFilesPermissionResult");
                    } catch (Exception ex2) {
                        call.reject("Nepodařilo se otevřít nastavení oprávnění k souborům: " + ex2.getMessage(), ex2);
                    }
                }
            }
            return;
        }
        requestPermissionForAlias("legacyStorage", call, "handleLegacyStoragePermResult");
    }

    @ActivityCallback
    private void handleAllFilesPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject ret = new JSObject();
        ret.put("granted", hasAllFilesPermission());
        call.resolve(ret);
    }

    @PermissionCallback
    private void handleLegacyStoragePermResult(PluginCall call) {
        if (call == null) return;
        JSObject ret = new JSObject();
        ret.put("granted", hasAllFilesPermission());
        call.resolve(ret);
    }

    private List<DirectVolumeInfo> discoverDirectStorageVolumes() {
        List<DirectVolumeInfo> result = new ArrayList<>();
        if (!hasAllFilesPermission()) {
            return result;
        }
        Set<String> seenPaths = new HashSet<>();

        File primaryDir = Environment.getExternalStorageDirectory();
        if (primaryDir != null && primaryDir.exists() && primaryDir.isDirectory()) {
            String primaryPath;
            try {
                primaryPath = primaryDir.getCanonicalPath();
            } catch (Exception e) {
                primaryPath = primaryDir.getAbsolutePath();
            }
            seenPaths.add(primaryPath);
            result.add(new DirectVolumeInfo("root-internal", "Interní úložiště", primaryPath, "internal"));
        }

        // Discover removable SD cards & mounted USB volumes via StorageManager (API 30+)
        try {
            StorageManager sm = (StorageManager) getContext().getSystemService(Context.STORAGE_SERVICE);
            if (sm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                List<StorageVolume> volumes = sm.getStorageVolumes();
                for (StorageVolume vol : volumes) {
                    if (vol == null || vol.isPrimary()) continue;
                    if (!Environment.MEDIA_MOUNTED.equals(vol.getState()) &&
                        !Environment.MEDIA_MOUNTED_READ_ONLY.equals(vol.getState())) {
                        continue;
                    }
                    File dir = vol.getDirectory();
                    if (dir == null || !dir.exists() || !dir.isDirectory() || !dir.canRead()) {
                        continue;
                    }
                    String volPath;
                    try {
                        volPath = dir.getCanonicalPath();
                    } catch (Exception e) {
                        volPath = dir.getAbsolutePath();
                    }
                    if (seenPaths.contains(volPath)) continue;
                    seenPaths.add(volPath);

                    String desc = vol.getDescription(getContext());
                    if (desc == null || desc.trim().isEmpty()) {
                        desc = dir.getName();
                    }
                    String lowerDesc = desc.toLowerCase(Locale.ROOT);
                    String vType = lowerDesc.contains("usb") ? "usb" : "sd";
                    String id = "root-vol-" + Integer.toUnsignedString(volPath.hashCode(), 36);
                    result.add(new DirectVolumeInfo(id, desc.trim(), volPath, vType));
                }
            }
        } catch (Exception ignored) {
        }

        // Fallback scan of /storage/* for additional removable cards/USB sticks
        try {
            File storageRoot = new File("/storage");
            File[] mounted = storageRoot.listFiles();
            if (mounted != null) {
                for (File volDir : mounted) {
                    if (volDir == null || !volDir.isDirectory() || !volDir.canRead()) continue;
                    String name = volDir.getName();
                    if (name == null || name.isEmpty()
                        || "emulated".equalsIgnoreCase(name)
                        || "self".equalsIgnoreCase(name)
                        || "enc_emulated".equalsIgnoreCase(name)) {
                        continue;
                    }
                    String volPath;
                    try {
                        volPath = volDir.getCanonicalPath();
                    } catch (Exception e) {
                        volPath = volDir.getAbsolutePath();
                    }
                    if (seenPaths.contains(volPath)) continue;
                    seenPaths.add(volPath);

                    String id = "root-vol-" + Integer.toUnsignedString(volPath.hashCode(), 36);
                    result.add(new DirectVolumeInfo(id, "SD / USB (" + name + ")", volPath, "sd"));
                }
            }
        } catch (Exception ignored) {
        }

        return result;
    }

    private GallerySnapshot getOrBuildGallerySnapshot(boolean forceRefresh) {
        long now = System.currentTimeMillis();
        synchronized (GALLERY_CACHE_LOCK) {
            GallerySnapshot existing = cachedGallerySnapshot;
            if (!forceRefresh && existing != null && (now - existing.createdAtMs) < GALLERY_CACHE_TTL_MS) {
                return existing;
            }
        }

        List<DirectVolumeInfo> volumes = discoverDirectStorageVolumes();
        List<GalleryAlbumRecord> albums = new ArrayList<>();
        Map<String, GalleryAlbumRecord> albumsByPath = new HashMap<>();
        List<GalleryPhotoRecord> allPhotos = new ArrayList<>();
        Set<String> visitedCanonicalDirs = new HashSet<>();
        int[] dirCount = new int[] { 0 };
        int[] totalPhotos = new int[] { 0 };
        Calendar cal = Calendar.getInstance();

        for (DirectVolumeInfo vol : volumes) {
            File rootDir = new File(vol.canonicalPath);
            if (!rootDir.exists() || !rootDir.isDirectory() || !rootDir.canRead()) continue;
            scanGalleryVolumeDir(
                rootDir,
                vol,
                "",
                0,
                visitedCanonicalDirs,
                dirCount,
                totalPhotos,
                cal,
                albums,
                albumsByPath,
                allPhotos
            );
        }

        Collections.sort(albums, (a, b) -> SelectraHelpers.compareGalleryAlbums(
            a.isPrimaryCamera,
            a.latestModifiedMs,
            a.photoCount,
            a.name,
            b.isPrimaryCamera,
            b.latestModifiedMs,
            b.photoCount,
            b.name
        ));

        Collections.sort(allPhotos, (a, b) -> SelectraHelpers.comparePhotoEntries(
            a.lastModifiedMs,
            a.name,
            b.lastModifiedMs,
            b.name
        ));

        GallerySnapshot snapshot = new GallerySnapshot(
            System.currentTimeMillis(),
            albums,
            albumsByPath,
            allPhotos
        );
        synchronized (GALLERY_CACHE_LOCK) {
            cachedGallerySnapshot = snapshot;
        }
        return snapshot;
    }

    private void scanGalleryVolumeDir(
        File dir,
        DirectVolumeInfo vol,
        String relPathFromVolume,
        int depth,
        Set<String> visitedCanonicalDirs,
        int[] dirCount,
        int[] totalPhotos,
        Calendar cal,
        List<GalleryAlbumRecord> albums,
        Map<String, GalleryAlbumRecord> albumsByPath,
        List<GalleryPhotoRecord> allPhotos
    ) {
        if (dir == null || depth > MAX_GALLERY_DEPTH) return;
        if (dirCount[0] >= MAX_GALLERY_DIRS || totalPhotos[0] >= MAX_GALLERY_PHOTOS) return;

        String canonicalPath;
        try {
            canonicalPath = dir.getCanonicalPath();
        } catch (Exception e) {
            canonicalPath = dir.getAbsolutePath();
        }
        if (!visitedCanonicalDirs.add(canonicalPath)) return;

        if (depth > 0 && new File(dir, ".nomedia").exists()) {
            return;
        }

        dirCount[0]++;
        File[] children;
        try {
            children = dir.listFiles();
        } catch (Exception e) {
            return;
        }
        if (children == null || children.length == 0) return;

        String albumId = computeFsFolderId(canonicalPath);
        boolean isVolumeRoot = relPathFromVolume == null || relPathFromVolume.isEmpty();
        String albumName = isVolumeRoot ? vol.name : dir.getName();
        if (albumName == null || albumName.isEmpty()) {
            albumName = vol.name;
        }
        String albumDisplayRelPath = isVolumeRoot
            ? vol.name
            : ("internal".equals(vol.volumeType) ? relPathFromVolume : (vol.name + "/" + relPathFromVolume));

        List<File> subDirs = new ArrayList<>();
        List<GalleryPhotoRecord> dirPhotos = new ArrayList<>();
        int rawCount = 0;
        long latestMod = 0L;

        for (File child : children) {
            if (child == null) continue;
            String name = child.getName();
            if (name == null || name.isEmpty() || name.startsWith(".")) continue;
            if (child.isDirectory()) {
                if (depth < MAX_GALLERY_DEPTH && child.canRead() && !SelectraHelpers.shouldSkipGalleryDir(name, relPathFromVolume)) {
                    subDirs.add(child);
                }
            } else if (child.isFile()) {
                if (totalPhotos[0] >= MAX_GALLERY_PHOTOS) break;
                String mime = guessMimeTypeForFileName(name);
                if (!isSupportedPhotoEntry(name, mime)) continue;
                String ext = getExtensionLower(name);
                boolean isRaw = SelectraHelpers.isRawExtension(ext);
                long lastMod = child.lastModified();
                String monthKey = "";
                int year = 0;
                int month = 0;
                if (lastMod > 0L) {
                    cal.setTimeInMillis(lastMod);
                    year = cal.get(Calendar.YEAR);
                    month = cal.get(Calendar.MONTH) + 1;
                    monthKey = String.format(Locale.US, "%04d-%02d", year, month);
                }
                if (isRaw) rawCount++;
                if (lastMod > latestMod) latestMod = lastMod;

                String photoRelPath = albumDisplayRelPath.isEmpty()
                    ? name
                    : (albumDisplayRelPath + "/" + name);
                GalleryPhotoRecord rec = new GalleryPhotoRecord(
                    "fs:" + albumId + ":" + name,
                    Uri.fromFile(child).toString(),
                    name,
                    photoRelPath,
                    mime,
                    child.length(),
                    lastMod,
                    albumId,
                    albumName,
                    canonicalPath,
                    albumDisplayRelPath,
                    isRaw,
                    ext,
                    monthKey,
                    year,
                    month
                );
                dirPhotos.add(rec);
                totalPhotos[0]++;
            }
        }

        if (!dirPhotos.isEmpty()) {
            Collections.sort(dirPhotos, (a, b) -> SelectraHelpers.comparePhotoEntries(
                a.lastModifiedMs,
                a.name,
                b.lastModifiedMs,
                b.name
            ));
            boolean isPrimaryCamera = "internal".equals(vol.volumeType)
                && "dcim/camera".equalsIgnoreCase(relPathFromVolume);
            GalleryAlbumRecord album = new GalleryAlbumRecord(
                albumId,
                albumName,
                canonicalPath,
                albumDisplayRelPath,
                vol.volumeType,
                vol.name,
                isPrimaryCamera,
                dirPhotos.size(),
                rawCount,
                latestMod,
                dirPhotos.get(0),
                dirPhotos
            );
            albums.add(album);
            albumsByPath.put(canonicalPath, album);
            allPhotos.addAll(dirPhotos);
        }

        for (File sub : subDirs) {
            if (dirCount[0] >= MAX_GALLERY_DIRS || totalPhotos[0] >= MAX_GALLERY_PHOTOS) break;
            String nextRel = isVolumeRoot ? sub.getName() : (relPathFromVolume + "/" + sub.getName());
            scanGalleryVolumeDir(
                sub,
                vol,
                nextRel,
                depth + 1,
                visitedCanonicalDirs,
                dirCount,
                totalPhotos,
                cal,
                albums,
                albumsByPath,
                allPhotos
            );
        }
    }

    private JSObject buildGalleryAllPickResult(String anchorPhotoId, boolean forceRefresh) {
        GallerySnapshot snap = getOrBuildGallerySnapshot(forceRefresh);
        List<GalleryPhotoRecord> all = snap.allPhotos;
        int start = 0;
        int end = all.size();
        if (all.size() > MAX_OPEN_ALL_PHOTOS) {
            int anchorIdx = -1;
            if (anchorPhotoId != null && !anchorPhotoId.isEmpty()) {
                for (int i = 0; i < all.size(); i++) {
                    if (anchorPhotoId.equals(all.get(i).id)) {
                        anchorIdx = i;
                        break;
                    }
                }
            }
            start = SelectraHelpers.computeCenteredWindowStart(all.size(), anchorIdx, MAX_OPEN_ALL_PHOTOS);
            end = Math.min(all.size(), start + MAX_OPEN_ALL_PHOTOS);
        }

        JSArray files = new JSArray();
        for (int i = start; i < end; i++) {
            files.put(all.get(i).toDescriptorJsObject());
        }

        JSObject ret = new JSObject();
        ret.put("folderId", GALLERY_ALL_FOLDER_ID);
        ret.put("folderName", "Všechny fotky");
        ret.put("folderPath", "Galerie · Všechny fotky");
        ret.put("isGalleryAll", true);
        ret.put("sortOrder", "newest-first");
        ret.put("totalInGallery", all.size());
        ret.put("files", files);
        return ret;
    }

    @PluginMethod
    public void listGalleryAlbums(PluginCall call) {
        final boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh", false));
        ioExecutor.execute(() -> {
            try {
                if (!hasAllFilesPermission()) {
                    JSObject denied = new JSObject();
                    denied.put("hasAllFilesAccess", false);
                    denied.put("totalPhotoCount", 0);
                    denied.put("albums", new JSArray());
                    call.resolve(denied);
                    return;
                }
                GallerySnapshot snap = getOrBuildGallerySnapshot(forceRefresh);
                JSArray albumsArr = new JSArray();
                for (GalleryAlbumRecord album : snap.albums) {
                    albumsArr.put(album.toJsObject());
                }
                JSObject ret = new JSObject();
                ret.put("hasAllFilesAccess", true);
                ret.put("totalPhotoCount", snap.allPhotos.size());
                ret.put("albums", albumsArr);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se načíst alba z galerie: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void listGalleryPhotos(PluginCall call) {
        final String albumPathArg = call.getString("albumPath", "");
        final String monthKeyArg = call.getString("monthKey", "");
        final int rawOffset = call.getInt("offset", 0);
        final int rawLimit = call.getInt("limit", 120);
        final boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh", false));

        final int offset = Math.max(0, rawOffset);
        final int limit = Math.max(1, Math.min(500, rawLimit));

        ioExecutor.execute(() -> {
            try {
                if (!hasAllFilesPermission()) {
                    JSObject denied = new JSObject();
                    denied.put("hasAllFilesAccess", false);
                    denied.put("totalCount", 0);
                    denied.put("filteredCount", 0);
                    denied.put("offset", 0);
                    denied.put("hasMore", false);
                    denied.put("nextOffset", 0);
                    denied.put("months", new JSArray());
                    denied.put("photos", new JSArray());
                    call.resolve(denied);
                    return;
                }

                GallerySnapshot snap = getOrBuildGallerySnapshot(forceRefresh);
                List<GalleryPhotoRecord> source;
                if (albumPathArg != null && !albumPathArg.trim().isEmpty()) {
                    String lookupPath = albumPathArg.trim();
                    try {
                        lookupPath = new File(lookupPath).getCanonicalPath();
                    } catch (Exception ignored) {
                    }
                    GalleryAlbumRecord album = snap.albumsByPath.get(lookupPath);
                    source = album != null ? album.photos : Collections.emptyList();
                } else {
                    source = snap.allPhotos;
                }

                LinkedHashMap<String, int[]> monthBuckets = new LinkedHashMap<>();
                for (GalleryPhotoRecord rec : source) {
                    if (rec.monthKey == null || rec.monthKey.isEmpty()) continue;
                    int[] meta = monthBuckets.get(rec.monthKey);
                    if (meta == null) {
                        monthBuckets.put(rec.monthKey, new int[] { rec.year, rec.month, 1 });
                    } else {
                        meta[2]++;
                    }
                }

                String activeMonth = monthKeyArg != null ? monthKeyArg.trim() : "";
                List<GalleryPhotoRecord> filtered;
                if (!activeMonth.isEmpty()) {
                    filtered = new ArrayList<>();
                    for (GalleryPhotoRecord rec : source) {
                        if (activeMonth.equals(rec.monthKey)) {
                            filtered.add(rec);
                        }
                    }
                } else {
                    filtered = source;
                }

                int safeOffset = Math.min(offset, filtered.size());
                int end = Math.min(filtered.size(), safeOffset + limit);
                JSArray photosArr = new JSArray();
                for (int i = safeOffset; i < end; i++) {
                    photosArr.put(filtered.get(i).toGalleryJsObject());
                }

                JSArray monthsArr = new JSArray();
                for (Map.Entry<String, int[]> entry : monthBuckets.entrySet()) {
                    int[] m = entry.getValue();
                    JSObject mo = new JSObject();
                    mo.put("monthKey", entry.getKey());
                    mo.put("year", m[0]);
                    mo.put("month", m[1]);
                    mo.put("count", m[2]);
                    monthsArr.put(mo);
                }

                JSObject ret = new JSObject();
                ret.put("hasAllFilesAccess", true);
                ret.put("totalCount", source.size());
                ret.put("filteredCount", filtered.size());
                ret.put("offset", safeOffset);
                ret.put("hasMore", end < filtered.size());
                ret.put("nextOffset", end);
                ret.put("months", monthsArr);
                ret.put("photos", photosArr);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se načíst fotografie z galerie: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void openGalleryAllPhotos(PluginCall call) {
        final String anchorPhotoId = call.getString("anchorPhotoId", "");
        final boolean forceRefresh = Boolean.TRUE.equals(call.getBoolean("forceRefresh", false));
        ioExecutor.execute(() -> {
            try {
                if (!hasAllFilesPermission()) {
                    call.reject("Chybí oprávnění pro přístup ke všem souborům.");
                    return;
                }
                call.resolve(buildGalleryAllPickResult(anchorPhotoId, forceRefresh));
            } catch (Exception e) {
                call.reject("Nepodařilo se otevřít všechny fotografie: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void listStorageRoots(PluginCall call) {
        ioExecutor.execute(() -> {
            JSArray roots = new JSArray();
            JSArray shortcuts = new JSArray();
            boolean granted = hasAllFilesPermission();

            if (granted) {
                for (DirectVolumeInfo vol : discoverDirectStorageVolumes()) {
                    JSObject volObj = new JSObject();
                    volObj.put("id", vol.id);
                    volObj.put("kind", "file");
                    volObj.put("name", vol.name);
                    volObj.put("path", vol.canonicalPath);
                    volObj.put("volumeType", vol.volumeType);
                    roots.put(volObj);
                }

                File primaryDir = Environment.getExternalStorageDirectory();
                if (primaryDir != null && primaryDir.exists() && primaryDir.isDirectory()) {
                    String[][] quickDefs = new String[][] {
                        { "DCIM", "DCIM", "dcim" },
                        { "Pictures", "Pictures", "pictures" },
                        { "Download", "Download", "download" },
                        { "Documents", "Documents", "documents" }
                    };
                    for (String[] def : quickDefs) {
                        File qDir = new File(primaryDir, def[0]);
                        if (qDir.exists() && qDir.isDirectory() && qDir.canRead()) {
                            String qPath;
                            try {
                                qPath = qDir.getCanonicalPath();
                            } catch (Exception e) {
                                qPath = qDir.getAbsolutePath();
                            }
                            JSObject sc = new JSObject();
                            sc.put("id", "shortcut-" + def[2]);
                            sc.put("kind", "file");
                            sc.put("name", def[1]);
                            sc.put("path", qPath);
                            sc.put("volumeType", "shortcut");
                            sc.put("shortcutKey", def[2]);
                            shortcuts.put(sc);
                        }
                    }
                }
            }

            // Include persisted SAF roots (e.g. attached USB-C OTG readers or manually mounted trees)
            try {
                ContentResolver resolver = getContext().getContentResolver();
                SharedPreferences prefs = getContext().getSharedPreferences(PREFS_SAF, Context.MODE_PRIVATE);
                Map<String, ?> all = prefs.getAll();
                Set<String> seenTrees = new HashSet<>();
                for (Map.Entry<String, ?> entry : all.entrySet()) {
                    Object rawVal = entry.getValue();
                    if (!(rawVal instanceof String)) continue;
                    try {
                        JSONObject obj = new JSONObject((String) rawVal);
                        String uriStr = obj.optString("treeUri", "");
                        if (uriStr.isEmpty() || seenTrees.contains(uriStr)) continue;
                        boolean isRoot = obj.optBoolean("isRoot", true);
                        String id = obj.optString("folderId", entry.getKey());
                        if (!isRoot || id.startsWith("saf-sub-")) continue;

                        Uri treeUri = Uri.parse(uriStr);
                        if (!hasValidPersistedPermission(resolver, treeUri)) continue;
                        seenTrees.add(uriStr);

                        String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                        String name = obj.optString("folderName", "Externí úložiště");
                        JSObject safRoot = new JSObject();
                        safRoot.put("id", id);
                        safRoot.put("kind", "saf");
                        safRoot.put("treeId", id);
                        safRoot.put("docId", rootDocId);
                        safRoot.put("name", name);
                        safRoot.put("volumeType", "saf");
                        roots.put(safRoot);
                    } catch (Exception ignored) {
                    }
                }
            } catch (Exception ignored) {
            }

            JSObject ret = new JSObject();
            ret.put("hasAllFilesAccess", granted);
            ret.put("roots", roots);
            ret.put("shortcuts", shortcuts);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void attachSafRoot(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION |
                Intent.FLAG_GRANT_WRITE_URI_PERMISSION |
                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
                Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
            );
            startActivityForResult(call, intent, "handleAttachSafRootResult");
        } catch (Exception e) {
            call.reject("Nepodařilo se otevřít výběr externího úložiště: " + e.getMessage(), e);
        }
    }

    @ActivityCallback
    private void handleAttachSafRootResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }
        final Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        ioExecutor.execute(() -> {
            try {
                ContentResolver resolver = getContext().getContentResolver();
                final int takeFlags =
                    Intent.FLAG_GRANT_READ_URI_PERMISSION |
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
                try {
                    resolver.takePersistableUriPermission(treeUri, takeFlags);
                } catch (SecurityException se) {
                    try {
                        resolver.takePersistableUriPermission(
                            treeUri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION
                        );
                    } catch (Exception ignored) {
                    }
                }
                String folderId = computeFolderId(treeUri);
                String folderName = extractFolderDisplayName(resolver, treeUri);
                String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                savePersistedSafEntry(folderId, folderName, treeUri, rootDocId, true, false);

                JSObject root = new JSObject();
                root.put("id", folderId);
                root.put("kind", "saf");
                root.put("treeId", folderId);
                root.put("docId", rootDocId);
                root.put("name", folderName);
                root.put("volumeType", "saf");

                JSObject ret = new JSObject();
                ret.put("cancelled", false);
                ret.put("root", root);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se připojit externí složku: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void removeSafRoot(PluginCall call) {
        final String treeId = call.getString("treeId", "");
        if (treeId != null && !treeId.isEmpty()) {
            try {
                Uri treeUri = getPersistedTreeUri(treeId);
                SharedPreferences prefs = getContext().getSharedPreferences(PREFS_SAF, Context.MODE_PRIVATE);
                SharedPreferences.Editor ed = prefs.edit();
                ed.remove(treeId);
                if (treeUri != null) {
                    String uriStr = treeUri.toString();
                    Map<String, ?> all = prefs.getAll();
                    for (Map.Entry<String, ?> e : all.entrySet()) {
                        if (!(e.getValue() instanceof String)) continue;
                        try {
                            JSONObject obj = new JSONObject((String) e.getValue());
                            if (uriStr.equals(obj.optString("treeUri", ""))) {
                                ed.remove(e.getKey());
                            }
                        } catch (Exception ignored) {
                        }
                    }
                    try {
                        getContext().getContentResolver().releasePersistableUriPermission(
                            treeUri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        );
                    } catch (Exception ignored) {
                    }
                }
                ed.apply();
            } catch (Exception ignored) {
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void listLocalDirectory(PluginCall call) {
        final String kind = call.getString("kind", "file");
        final String pathArg = call.getString("path", "");
        final String treeId = call.getString("treeId", "");
        final String docIdArg = call.getString("docId", "");

        ioExecutor.execute(() -> {
            try {
                if ("saf".equals(kind)) {
                    ContentResolver resolver = getContext().getContentResolver();
                    Uri treeUri = getPersistedTreeUri(treeId);
                    if (treeUri == null || !hasValidPersistedPermission(resolver, treeUri)) {
                        call.reject("Připojené externí úložiště již není dostupné.");
                        return;
                    }
                    String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                    String targetDocId = (docIdArg != null && !docIdArg.isEmpty()) ? docIdArg : rootDocId;
                    String folderId = computeSafSubfolderId(treeUri, targetDocId);
                    String displayName = extractDocumentDisplayName(resolver, treeUri, targetDocId, "Externí složka");

                    Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, targetDocId);
                    List<JSObject> subList = new ArrayList<>();
                    List<JSObject> photoList = new ArrayList<>();

                    try (Cursor c = resolver.query(childrenUri, DOC_PROJECTION, null, null, null)) {
                        if (c != null) {
                            while (c.moveToNext()) {
                                String docId = c.getString(0);
                                String name = c.isNull(1) ? "" : c.getString(1);
                                String mime = c.isNull(2) ? "" : c.getString(2);
                                long size = c.isNull(3) ? 0L : c.getLong(3);
                                long lastMod = c.isNull(4) ? 0L : c.getLong(4);
                                if (docId == null || name == null || name.isEmpty() || name.startsWith(".")) continue;

                                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                                    String lower = name.trim().toLowerCase(Locale.ROOT);
                                    if (IGNORED_DIRS.contains(lower)) continue;
                                    JSObject sub = new JSObject();
                                    sub.put("id", computeSafSubfolderId(treeUri, docId));
                                    sub.put("name", name);
                                    sub.put("treeId", treeId);
                                    sub.put("docId", docId);
                                    sub.put("lastModifiedMs", lastMod);
                                    subList.add(sub);
                                } else {
                                    if (!isSupportedPhotoEntry(name, mime)) continue;
                                    Uri fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                                    JSObject item = new JSObject();
                                    item.put("id", "saf:" + folderId + ":" + docId);
                                    item.put("uri", fileUri.toString());
                                    item.put("name", name);
                                    item.put("relativePath", name);
                                    item.put("mimeType", mime);
                                    item.put("sizeBytes", size);
                                    item.put("lastModifiedMs", lastMod);
                                    photoList.add(item);
                                }
                            }
                        }
                    }

                    Collections.sort(subList, (a, b) ->
                        a.optString("name", "").compareToIgnoreCase(b.optString("name", ""))
                    );
                    Collections.sort(photoList, (a, b) ->
                        SelectraHelpers.comparePhotoEntries(
                            a.optLong("lastModifiedMs", 0L),
                            a.optString("name", ""),
                            b.optLong("lastModifiedMs", 0L),
                            b.optString("name", "")
                        )
                    );

                    JSArray subfoldersArr = new JSArray();
                    for (JSObject s : subList) subfoldersArr.put(s);
                    JSArray photosArr = new JSArray();
                    for (JSObject p : photoList) photosArr.put(p);

                    JSObject ret = new JSObject();
                    ret.put("folderId", folderId);
                    ret.put("name", displayName);
                    ret.put("kind", "saf");
                    ret.put("treeId", treeId);
                    ret.put("docId", targetDocId);
                    ret.put("canGoUp", !targetDocId.equals(rootDocId));
                    ret.put("subfolders", subfoldersArr);
                    ret.put("photos", photosArr);
                    call.resolve(ret);
                    return;
                }

                // Direct filesystem listing
                if (!hasAllFilesPermission()) {
                    call.reject("Chybí oprávnění pro přístup k souborům v úložišti.");
                    return;
                }
                File dir = (pathArg != null && !pathArg.isEmpty())
                    ? new File(pathArg)
                    : Environment.getExternalStorageDirectory();
                if (dir == null || !dir.exists() || !dir.isDirectory()) {
                    call.reject("Složka v úložišti nebyla nalezena.");
                    return;
                }
                String canonicalPath;
                try {
                    canonicalPath = dir.getCanonicalPath();
                } catch (Exception e) {
                    canonicalPath = dir.getAbsolutePath();
                }
                String folderId = computeFsFolderId(canonicalPath);
                File[] children = dir.listFiles();

                List<JSObject> subList = new ArrayList<>();
                List<JSObject> photoList = new ArrayList<>();

                if (children != null) {
                    boolean fastCountMode = children.length <= 80;
                    for (File child : children) {
                        if (child == null) continue;
                        String name = child.getName();
                        if (name == null || name.isEmpty() || name.startsWith(".")) continue;
                        if (child.isDirectory()) {
                            if (!child.canRead()) continue;
                            String lower = name.trim().toLowerCase(Locale.ROOT);
                            if (IGNORED_DIRS.contains(lower)) continue;
                            String childCanonical;
                            try {
                                childCanonical = child.getCanonicalPath();
                            } catch (Exception e) {
                                childCanonical = child.getAbsolutePath();
                            }

                            int directPhotos = 0;
                            int directSubdirs = 0;
                            if (fastCountMode) {
                                File[] grand = child.listFiles();
                                if (grand != null) {
                                    int cap = Math.min(grand.length, 2500);
                                    for (int i = 0; i < cap; i++) {
                                        File g = grand[i];
                                        if (g == null) continue;
                                        String gn = g.getName();
                                        if (gn == null || gn.isEmpty() || gn.startsWith(".")) continue;
                                        if (g.isDirectory()) {
                                            if (!IGNORED_DIRS.contains(gn.trim().toLowerCase(Locale.ROOT))) {
                                                directSubdirs++;
                                            }
                                        } else if (isSupportedPhotoEntry(gn, null)) {
                                            directPhotos++;
                                        }
                                    }
                                }
                            }

                            JSObject sub = new JSObject();
                            sub.put("id", computeFsFolderId(childCanonical));
                            sub.put("name", name);
                            sub.put("path", childCanonical);
                            sub.put("lastModifiedMs", child.lastModified());
                            if (fastCountMode) {
                                sub.put("photoCount", directPhotos);
                                sub.put("subfolderCount", directSubdirs);
                            }
                            subList.add(sub);
                        } else if (child.isFile()) {
                            String mime = guessMimeTypeForFileName(name);
                            if (!isSupportedPhotoEntry(name, mime)) continue;
                            JSObject item = new JSObject();
                            item.put("id", "fs:" + folderId + ":" + name);
                            item.put("uri", Uri.fromFile(child).toString());
                            item.put("name", name);
                            item.put("relativePath", name);
                            item.put("mimeType", mime);
                            item.put("sizeBytes", child.length());
                            item.put("lastModifiedMs", child.lastModified());
                            photoList.add(item);
                        }
                    }
                }

                Collections.sort(subList, (a, b) ->
                    a.optString("name", "").compareToIgnoreCase(b.optString("name", ""))
                );
                Collections.sort(photoList, (a, b) ->
                    SelectraHelpers.comparePhotoEntries(
                        a.optLong("lastModifiedMs", 0L),
                        a.optString("name", ""),
                        b.optLong("lastModifiedMs", 0L),
                        b.optString("name", "")
                    )
                );

                JSArray subfoldersArr = new JSArray();
                for (JSObject s : subList) subfoldersArr.put(s);
                JSArray photosArr = new JSArray();
                for (JSObject p : photoList) photosArr.put(p);

                File parent = dir.getParentFile();
                boolean canGoUp = parent != null && parent.canRead()
                    && !"/storage".equals(parent.getAbsolutePath())
                    && !"/storage/emulated".equals(parent.getAbsolutePath())
                    && !"/".equals(canonicalPath);

                String displayName = dir.getName();
                File primaryDir = Environment.getExternalStorageDirectory();
                if (primaryDir != null) {
                    try {
                        if (primaryDir.getCanonicalPath().equals(canonicalPath)) {
                            displayName = "Interní úložiště";
                            canGoUp = false;
                        }
                    } catch (Exception ignored) {
                    }
                }
                if (displayName == null || displayName.isEmpty()) {
                    displayName = "Lokální úložiště";
                }

                JSObject ret = new JSObject();
                ret.put("folderId", folderId);
                ret.put("name", displayName);
                ret.put("kind", "file");
                ret.put("path", canonicalPath);
                if (canGoUp && parent != null) {
                    try {
                        ret.put("parentPath", parent.getCanonicalPath());
                    } catch (Exception e) {
                        ret.put("parentPath", parent.getAbsolutePath());
                    }
                }
                ret.put("canGoUp", canGoUp);
                ret.put("subfolders", subfoldersArr);
                ret.put("photos", photosArr);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se načíst obsah složky: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void openLocalDirectory(PluginCall call) {
        final String kind = call.getString("kind", "file");
        final String pathArg = call.getString("path", "");
        final String treeId = call.getString("treeId", "");
        final String docIdArg = call.getString("docId", "");
        final String customName = call.getString("folderName", "");
        final String customFolderPath = call.getString("folderPath", "");
        final boolean recursive = !Boolean.FALSE.equals(call.getBoolean("recursive", true));

        ioExecutor.execute(() -> {
            try {
                if ("saf".equals(kind)) {
                    ContentResolver resolver = getContext().getContentResolver();
                    Uri treeUri = getPersistedTreeUri(treeId);
                    if (treeUri == null || !hasValidPersistedPermission(resolver, treeUri)) {
                        call.reject("Oprávnění k externímu úložišti vypršelo.");
                        return;
                    }
                    String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                    String targetDocId = (docIdArg != null && !docIdArg.isEmpty()) ? docIdArg : rootDocId;
                    String folderId = computeSafSubfolderId(treeUri, targetDocId);
                    String folderName = (customName != null && !customName.trim().isEmpty())
                        ? customName.trim()
                        : extractDocumentDisplayName(resolver, treeUri, targetDocId, "Lokální složka");
                    String resolvedFolderPath = (customFolderPath != null && !customFolderPath.trim().isEmpty())
                        ? customFolderPath.trim()
                        : targetDocId;

                    savePersistedSafEntry(
                        folderId,
                        folderName,
                        treeUri,
                        targetDocId,
                        targetDocId.equals(rootDocId),
                        true,
                        resolvedFolderPath
                    );

                    JSArray files = new JSArray();
                    scanDirectoryRecursive(resolver, treeUri, folderId, targetDocId, "", 0, files);

                    JSObject ret = new JSObject();
                    ret.put("folderId", folderId);
                    ret.put("folderName", folderName);
                    if (resolvedFolderPath != null && !resolvedFolderPath.isEmpty()) {
                        ret.put("folderPath", resolvedFolderPath);
                    }
                    ret.put("files", files);
                    call.resolve(ret);
                    return;
                }

                if (!hasAllFilesPermission()) {
                    call.reject("Chybí oprávnění pro přístup ke všem souborům.");
                    return;
                }
                if (pathArg == null || pathArg.isEmpty()) {
                    call.reject("Chybí cesta ke složce.");
                    return;
                }
                File dir = new File(pathArg);
                if (!dir.exists() || !dir.isDirectory()) {
                    call.reject("Vybraná složka nebyla nalezena.");
                    return;
                }
                String canonicalPath;
                try {
                    canonicalPath = dir.getCanonicalPath();
                } catch (Exception e) {
                    canonicalPath = dir.getAbsolutePath();
                }
                String folderId = computeFsFolderId(canonicalPath);
                String folderName = (customName != null && !customName.trim().isEmpty())
                    ? customName.trim()
                    : (dir.getName() != null && !dir.getName().isEmpty() ? dir.getName() : "Lokální složka");

                savePersistedFsFolder(folderId, folderName, canonicalPath, recursive);

                JSArray files = new JSArray();
                scanFileDirectoryRecursive(dir, folderId, "", 0, recursive ? 2 : 0, files);

                JSObject ret = new JSObject();
                ret.put("folderId", folderId);
                ret.put("folderName", folderName);
                ret.put("folderPath", canonicalPath);
                ret.put("files", files);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se otevřít složku: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void pickDirectoryTree(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION |
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION |
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
            Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        startActivityForResult(call, intent, "handlePickDirectoryResult");
    }

    @ActivityCallback
    private void handlePickDirectoryResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        final Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        ioExecutor.execute(() -> {
            try {
                ContentResolver resolver = getContext().getContentResolver();
                final int takeFlags =
                    Intent.FLAG_GRANT_READ_URI_PERMISSION |
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
                try {
                    resolver.takePersistableUriPermission(treeUri, takeFlags);
                } catch (SecurityException se) {
                    try {
                        resolver.takePersistableUriPermission(
                            treeUri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION
                        );
                    } catch (Exception ignored) {
                    }
                }

                String folderId = computeFolderId(treeUri);
                String folderName = extractFolderDisplayName(resolver, treeUri);
                String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                savePersistedSafEntry(folderId, folderName, treeUri, rootDocId, true, true, rootDocId);

                JSArray files = new JSArray();
                scanDirectoryRecursive(resolver, treeUri, folderId, rootDocId, "", 0, files);

                JSObject ret = new JSObject();
                ret.put("folderId", folderId);
                ret.put("folderName", folderName);
                if (rootDocId != null && !rootDocId.isEmpty()) {
                    ret.put("folderPath", rootDocId);
                }
                ret.put("files", files);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se načíst vybranou složku: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void listPersistedFolders(PluginCall call) {
        ioExecutor.execute(() -> {
            JSArray folders = new JSArray();
            if (hasAllFilesPermission()) {
                try {
                    SharedPreferences fsPrefs = getContext().getSharedPreferences(PREFS_FS, Context.MODE_PRIVATE);
                    Map<String, ?> allFs = fsPrefs.getAll();
                    for (Map.Entry<String, ?> entry : allFs.entrySet()) {
                        Object rawVal = entry.getValue();
                        if (!(rawVal instanceof String)) continue;
                        try {
                            JSONObject obj = new JSONObject((String) rawVal);
                            String path = obj.optString("path", "");
                            if (path.isEmpty()) continue;
                            File dir = new File(path);
                            if (!dir.exists() || !dir.isDirectory()) continue;
                            JSObject item = new JSObject();
                            item.put("folderId", obj.optString("folderId", entry.getKey()));
                            item.put("folderName", obj.optString("folderName", dir.getName()));
                            item.put("folderPath", path);
                            item.put("treeUri", Uri.fromFile(dir).toString());
                            item.put("updatedAtMs", obj.optLong("updatedAtMs", 0L));
                            folders.put(item);
                        } catch (Exception ignored) {
                        }
                    }
                } catch (Exception ignored) {
                }
            }
            try {
                ContentResolver resolver = getContext().getContentResolver();
                SharedPreferences prefs = getContext().getSharedPreferences(PREFS_SAF, Context.MODE_PRIVATE);
                Map<String, ?> all = prefs.getAll();
                for (Map.Entry<String, ?> entry : all.entrySet()) {
                    Object rawVal = entry.getValue();
                    if (!(rawVal instanceof String)) continue;
                    try {
                        JSONObject obj = new JSONObject((String) rawVal);
                        if (!obj.optBoolean("openedForCulling", true)) {
                            continue;
                        }
                        String uriStr = obj.optString("treeUri", "");
                        if (uriStr.isEmpty()) continue;
                        Uri treeUri = Uri.parse(uriStr);
                        if (!hasValidPersistedPermission(resolver, treeUri)) {
                            continue;
                        }
                        String docId = obj.optString("docId", "");
                        if (docId.isEmpty()) {
                            docId = DocumentsContract.getTreeDocumentId(treeUri);
                        }
                        String storedPath = obj.optString("folderPath", "");
                        JSObject item = new JSObject();
                        item.put("folderId", obj.optString("folderId", entry.getKey()));
                        item.put("folderName", obj.optString("folderName", "Lokální složka"));
                        item.put("treeUri", uriStr);
                        if (docId != null && !docId.isEmpty()) {
                            item.put("docId", docId);
                        }
                        if (!storedPath.isEmpty()) {
                            item.put("folderPath", storedPath);
                        } else if (docId != null && !docId.isEmpty()) {
                            item.put("folderPath", docId);
                        }
                        item.put("updatedAtMs", obj.optLong("updatedAtMs", 0L));
                        folders.put(item);
                    } catch (Exception ignored) {
                    }
                }
            } catch (Exception ignored) {
            }
            JSObject ret = new JSObject();
            ret.put("folders", folders);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void openPersistedDirectoryTree(PluginCall call) {
        final String folderId = call.getString("folderId", "");
        if (folderId == null || folderId.isEmpty()) {
            call.reject("Chybí identifikátor složky.");
            return;
        }
        ioExecutor.execute(() -> {
            try {
                // 0. Check persisted shared-from-gallery sessions
                if (folderId.startsWith("shared-")) {
                    JSONObject reopened = reopenPersistedSharedSession(getContext(), folderId);
                    if (reopened == null) {
                        call.reject("Sdílené fotografie již v zařízení nejsou dostupné.");
                        return;
                    }
                    call.resolve(new JSObject(reopened.toString()));
                    return;
                }

                // 0b. Check unified Gallery "All Photos" timeline
                if (GALLERY_ALL_FOLDER_ID.equals(folderId)) {
                    if (!hasAllFilesPermission()) {
                        call.reject("Chybí oprávnění pro přístup ke všem souborům.");
                        return;
                    }
                    call.resolve(buildGalleryAllPickResult(null, false));
                    return;
                }

                // 1. Check direct filesystem persisted folders first
                String fsPath = getPersistedFsPath(folderId);
                if (fsPath != null) {
                    if (!hasAllFilesPermission()) {
                        call.reject("Chybí oprávnění pro přístup ke všem souborům.");
                        return;
                    }
                    File dir = new File(fsPath);
                    if (!dir.exists() || !dir.isDirectory()) {
                        call.reject("Uložená složka již v úložišti neexistuje.");
                        return;
                    }
                    String folderName = dir.getName() != null && !dir.getName().isEmpty()
                        ? dir.getName()
                        : "Lokální složka";
                    boolean recursive = getPersistedFsRecursive(folderId);
                    savePersistedFsFolder(folderId, folderName, fsPath, recursive);
                    JSArray files = new JSArray();
                    scanFileDirectoryRecursive(dir, folderId, "", 0, recursive ? 2 : 0, files);

                    JSObject ret = new JSObject();
                    ret.put("folderId", folderId);
                    ret.put("folderName", folderName);
                    ret.put("folderPath", fsPath);
                    ret.put("files", files);
                    call.resolve(ret);
                    return;
                }

                // 2. Fall back to persisted SAF tree / subfolder
                ContentResolver resolver = getContext().getContentResolver();
                JSONObject safRec = getPersistedSafRecord(folderId);
                Uri treeUri = getPersistedTreeUri(folderId);
                if (treeUri == null || !hasValidPersistedPermission(resolver, treeUri)) {
                    call.reject("Oprávnění k uložené složce vypršelo.");
                    return;
                }
                String docId = getPersistedSafDocId(folderId, treeUri);
                String folderName = extractDocumentDisplayName(resolver, treeUri, docId, "Lokální složka");
                String storedPath = safRec != null ? safRec.optString("folderPath", "") : "";
                String resolvedPath = !storedPath.isEmpty() ? storedPath : docId;
                savePersistedSafEntry(
                    folderId,
                    folderName,
                    treeUri,
                    docId,
                    docId.equals(DocumentsContract.getTreeDocumentId(treeUri)),
                    true,
                    resolvedPath
                );

                JSArray files = new JSArray();
                scanDirectoryRecursive(resolver, treeUri, folderId, docId, "", 0, files);

                JSObject ret = new JSObject();
                ret.put("folderId", folderId);
                ret.put("folderName", folderName);
                if (resolvedPath != null && !resolvedPath.isEmpty()) {
                    ret.put("folderPath", resolvedPath);
                }
                ret.put("files", files);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se znovu otevřít složku: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void forgetPersistedFolder(PluginCall call) {
        String folderId = call.getString("folderId", "");
        if (folderId != null && !folderId.isEmpty()) {
            if (folderId.startsWith("shared-")) {
                forgetPersistedSharedSession(getContext(), folderId);
            }
            try {
                SharedPreferences fsPrefs = getContext().getSharedPreferences(PREFS_FS, Context.MODE_PRIVATE);
                fsPrefs.edit().remove(folderId).apply();
            } catch (Exception ignored) {
            }
            try {
                Uri treeUri = getPersistedTreeUri(folderId);
                SharedPreferences prefs = getContext().getSharedPreferences(PREFS_SAF, Context.MODE_PRIVATE);
                prefs.edit().remove(folderId).apply();
                if (treeUri != null) {
                    // Only release persistable permission if no other SAF root/entry still references this treeUri
                    String targetStr = treeUri.toString();
                    boolean stillReferenced = false;
                    for (Map.Entry<String, ?> e : prefs.getAll().entrySet()) {
                        if (!(e.getValue() instanceof String)) continue;
                        try {
                            JSONObject obj = new JSONObject((String) e.getValue());
                            if (targetStr.equals(obj.optString("treeUri", ""))) {
                                stillReferenced = true;
                                break;
                            }
                        } catch (Exception ignored) {
                        }
                    }
                    if (!stillReferenced) {
                        getContext().getContentResolver().releasePersistableUriPermission(
                            treeUri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                        );
                    }
                }
            } catch (Exception ignored) {
            }
        }
        call.resolve();
    }

    private String findSubfolderDocId(ContentResolver resolver, Uri treeUri, String parentDocId, String subfolderName) {
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] proj = new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE
        };
        try (Cursor c = resolver.query(childrenUri, proj, null, null, null)) {
            if (c == null) return null;
            while (c.moveToNext()) {
                String docId = c.getString(0);
                String name = c.isNull(1) ? "" : c.getString(1);
                String mime = c.isNull(2) ? "" : c.getString(2);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime) &&
                    name != null &&
                    name.trim().equalsIgnoreCase(subfolderName.trim())) {
                    return docId;
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private String findOrCreateSubfolderDocId(
        ContentResolver resolver,
        Uri treeUri,
        String parentDocId,
        String subfolderName
    ) throws Exception {
        String baseDocId = (parentDocId != null && !parentDocId.isEmpty())
            ? parentDocId
            : DocumentsContract.getTreeDocumentId(treeUri);
        String existing = findSubfolderDocId(resolver, treeUri, baseDocId, subfolderName);
        if (existing != null) return existing;

        Uri baseDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, baseDocId);
        Uri createdUri = DocumentsContract.createDocument(
            resolver,
            baseDocUri,
            DocumentsContract.Document.MIME_TYPE_DIR,
            subfolderName
        );
        if (createdUri == null) {
            throw new IllegalStateException("Android nepovolil vytvořit podsložku " + subfolderName);
        }
        return DocumentsContract.getDocumentId(createdUri);
    }

    private Set<String> readChildFileNamesLower(ContentResolver resolver, Uri treeUri, String dirDocId) {
        Set<String> names = new HashSet<>();
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, dirDocId);
        String[] proj = new String[] {
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE
        };
        try (Cursor c = resolver.query(childrenUri, proj, null, null, null)) {
            if (c == null) return names;
            while (c.moveToNext()) {
                String name = c.isNull(0) ? "" : c.getString(0);
                String mime = c.isNull(1) ? "" : c.getString(1);
                if (!DocumentsContract.Document.MIME_TYPE_DIR.equals(mime) &&
                    name != null &&
                    !name.trim().isEmpty()) {
                    names.add(name.trim().toLowerCase(Locale.ROOT));
                }
            }
        } catch (Exception ignored) {
        }
        return names;
    }

    @PluginMethod
    public void listSubfolderFileNames(PluginCall call) {
        final String folderId = call.getString("folderId", "");
        final String subfolderName = call.getString("subfolderName", "Liked");
        ioExecutor.execute(() -> {
            JSArray arr = new JSArray();
            try {
                String fsPath = getPersistedFsPath(folderId);
                if (fsPath != null) {
                    File subDir = SelectraHelpers.resolveSafeChild(new File(fsPath), subfolderName);
                    if (subDir != null && subDir.exists() && subDir.isDirectory()) {
                        File[] children = subDir.listFiles();
                        if (children != null) {
                            for (File f : children) {
                                if (f != null && f.isFile() && f.getName() != null && !f.getName().trim().isEmpty()) {
                                    arr.put(f.getName().trim());
                                }
                            }
                        }
                    }
                    JSObject ret = new JSObject();
                    ret.put("names", arr);
                    call.resolve(ret);
                    return;
                }

                Uri treeUri = getPersistedTreeUri(folderId);
                if (treeUri != null) {
                    ContentResolver resolver = getContext().getContentResolver();
                    String baseDocId = getPersistedSafDocId(folderId, treeUri);
                    String subDocId = findSubfolderDocId(resolver, treeUri, baseDocId, subfolderName);
                    if (subDocId != null) {
                        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, subDocId);
                        String[] proj = new String[] {
                            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                            DocumentsContract.Document.COLUMN_MIME_TYPE
                        };
                        try (Cursor c = resolver.query(childrenUri, proj, null, null, null)) {
                            if (c != null) {
                                while (c.moveToNext()) {
                                    String name = c.isNull(0) ? "" : c.getString(0);
                                    String mime = c.isNull(1) ? "" : c.getString(1);
                                    if (!DocumentsContract.Document.MIME_TYPE_DIR.equals(mime) &&
                                        name != null &&
                                        !name.trim().isEmpty()) {
                                        arr.put(name.trim());
                                    }
                                }
                            }
                        }
                    }
                }
            } catch (Exception ignored) {
            }
            JSObject ret = new JSObject();
            ret.put("names", arr);
            call.resolve(ret);
        });
    }

    private static long getLongArg(PluginCall call, String name, long defaultValue) {
        if (call == null || call.getData() == null) return defaultValue;
        Object raw = call.getData().opt(name);
        if (raw instanceof Number) {
            return ((Number) raw).longValue();
        }
        if (raw instanceof String) {
            try {
                return Long.parseLong(((String) raw).trim());
            } catch (NumberFormatException ignored) {
                return defaultValue;
            }
        }
        return defaultValue;
    }

    @PluginMethod
    public void readFileSlice(PluginCall call) {
        final String uriStr = call.getString("uri", "");
        final long start = Math.max(0L, getLongArg(call, "start", 0L));
        final long end = Math.max(start, getLongArg(call, "end", 0L));

        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("Chybí URI souboru.");
            return;
        }

        ioExecutor.execute(() -> {
            try {
                int maxLen = SelectraHelpers.computeSafeSliceLength(start, end, 24L * 1024L * 1024L);
                byte[] outBytes;

                if (isFileSchemeUri(uriStr)) {
                    File file = resolveFileFromUri(uriStr);
                    if (file == null || !file.exists() || !file.isFile()) {
                        call.reject("Soubor nebyl nalezen.");
                        return;
                    }
                    try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
                        long fileSize = raf.length();
                        if (fileSize <= 0 || start >= fileSize) {
                            outBytes = new byte[0];
                        } else {
                            int toRead = (int) Math.min((long) maxLen, fileSize - start);
                            byte[] buf = new byte[toRead];
                            raf.seek(start);
                            int total = 0;
                            while (total < toRead) {
                                int r = raf.read(buf, total, toRead - total);
                                if (r <= 0) break;
                                total += r;
                            }
                            outBytes = (total == toRead) ? buf : Arrays.copyOf(buf, total);
                        }
                    }
                } else {
                    Uri uri = Uri.parse(uriStr);
                    ContentResolver resolver = getContext().getContentResolver();

                    try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) {
                        if (pfd != null) {
                            try (FileInputStream fis = new FileInputStream(pfd.getFileDescriptor());
                                 FileChannel channel = fis.getChannel()) {
                                long fileSize = channel.size();
                                if (fileSize > 0 && start >= fileSize) {
                                    outBytes = new byte[0];
                                } else {
                                    int toRead = fileSize > 0
                                        ? (int) Math.min((long) maxLen, fileSize - start)
                                        : maxLen;
                                    ByteBuffer buffer = ByteBuffer.allocate(toRead);
                                    channel.position(start);
                                    int total = 0;
                                    while (total < toRead) {
                                        int r = channel.read(buffer);
                                        if (r <= 0) break;
                                        total += r;
                                    }
                                    if (total == toRead) {
                                        outBytes = buffer.array();
                                    } else {
                                        outBytes = Arrays.copyOf(buffer.array(), total);
                                    }
                                }
                            }
                        } else {
                            outBytes = new byte[0];
                        }
                    } catch (Exception fallbackEx) {
                        try (InputStream is = resolver.openInputStream(uri)) {
                            if (is == null) throw fallbackEx;
                            long remainingSkip = start;
                            while (remainingSkip > 0) {
                                long skipped = is.skip(remainingSkip);
                                if (skipped <= 0) {
                                    if (is.read() == -1) break;
                                    skipped = 1;
                                }
                                remainingSkip -= skipped;
                            }
                            ByteArrayOutputStream bos = new ByteArrayOutputStream(Math.min(maxLen, 65536));
                            byte[] chunk = new byte[16384];
                            int left = maxLen;
                            while (left > 0) {
                                int r = is.read(chunk, 0, Math.min(chunk.length, left));
                                if (r <= 0) break;
                                bos.write(chunk, 0, r);
                                left -= r;
                            }
                            outBytes = bos.toByteArray();
                        }
                    }
                }

                String b64 = Base64.encodeToString(outBytes, Base64.NO_WRAP);
                JSObject ret = new JSObject();
                ret.put("data", b64);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Chyba při čtení souboru: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void getThumbnail(PluginCall call) {
        final String uriStr = call.getString("uri", "");
        if (uriStr == null || uriStr.isEmpty()) {
            JSObject empty = new JSObject();
            empty.put("dataUrl", JSObject.NULL);
            call.resolve(empty);
            return;
        }

        thumbExecutor.execute(() -> {
            String dataUrl = null;
            try {
                if (isFileSchemeUri(uriStr)) {
                    File file = resolveFileFromUri(uriStr);
                    if (file == null || !file.exists() || !file.isFile()) {
                        JSObject empty = new JSObject();
                        empty.put("dataUrl", JSObject.NULL);
                        call.resolve(empty);
                        return;
                    }
                    String ext = getExtensionLower(file.getName());
                    if (!RASTER_THUMB_EXTS.contains(ext)) {
                        JSObject rawRet = new JSObject();
                        rawRet.put("dataUrl", JSObject.NULL);
                        call.resolve(rawRet);
                        return;
                    }
                    BitmapFactory.Options bounds = new BitmapFactory.Options();
                    bounds.inJustDecodeBounds = true;
                    BitmapFactory.decodeFile(file.getAbsolutePath(), bounds);
                    Bitmap bmp = null;
                    if (bounds.outWidth > 0 && bounds.outHeight > 0) {
                        int sample = 1;
                        int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
                        while (maxDim / (sample * 2) >= 240) {
                            sample *= 2;
                        }
                        BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
                        decodeOpts.inSampleSize = sample;
                        decodeOpts.inPreferredConfig = Bitmap.Config.RGB_565;
                        bmp = BitmapFactory.decodeFile(file.getAbsolutePath(), decodeOpts);
                        if (bmp != null) {
                            try {
                                ExifInterface exif = new ExifInterface(file.getAbsolutePath());
                                int orientation = exif.getAttributeInt(
                                    ExifInterface.TAG_ORIENTATION,
                                    ExifInterface.ORIENTATION_NORMAL
                                );
                                if (orientation > 1 && orientation <= 8) {
                                    bmp = applyExifOrientationTransform(bmp, orientation);
                                }
                            } catch (Exception ignored) {
                            }
                        }
                    }
                    if (bmp != null) {
                        ByteArrayOutputStream bos = new ByteArrayOutputStream(12288);
                        try {
                            bmp.compress(Bitmap.CompressFormat.JPEG, 76, bos);
                        } finally {
                            bmp.recycle();
                        }
                        dataUrl = "data:image/jpeg;base64," +
                            Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                    }
                    JSObject ret = new JSObject();
                    ret.put("dataUrl", dataUrl != null ? dataUrl : JSObject.NULL);
                    call.resolve(ret);
                    return;
                }

                Uri uri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();

                String[] meta = queryNameAndMime(resolver, uri);
                String ext = getExtensionLower(meta[0]);
                if (ext.isEmpty()) {
                    ext = getExtensionLower(uri.getLastPathSegment());
                }
                // Skip OS DocumentsContract thumbnails for RAW files (CR3/NEF/ARW/CR2/etc.)
                // because Android returns embedded RAW thumbnails without applying CMT1/IFD0 EXIF orientation.
                if (!RASTER_THUMB_EXTS.contains(ext)) {
                    JSObject rawRet = new JSObject();
                    rawRet.put("dataUrl", JSObject.NULL);
                    call.resolve(rawRet);
                    return;
                }

                Bitmap bmp = null;

                try {
                    bmp = DocumentsContract.getDocumentThumbnail(
                        resolver,
                        uri,
                        new Point(220, 220),
                        null
                    );
                } catch (Exception ignored) {
                }

                if (bmp == null) {
                    BitmapFactory.Options bounds = new BitmapFactory.Options();
                    bounds.inJustDecodeBounds = true;
                    try (InputStream boundsIn = resolver.openInputStream(uri)) {
                        if (boundsIn != null) {
                            BitmapFactory.decodeStream(boundsIn, null, bounds);
                        }
                    }
                    if (bounds.outWidth > 0 && bounds.outHeight > 0) {
                        int sample = 1;
                        int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
                        while (maxDim / (sample * 2) >= 220) {
                            sample *= 2;
                        }
                        BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
                        decodeOpts.inSampleSize = sample;
                        decodeOpts.inPreferredConfig = Bitmap.Config.RGB_565;
                        try (InputStream imgIn = resolver.openInputStream(uri)) {
                            if (imgIn != null) {
                                bmp = BitmapFactory.decodeStream(imgIn, null, decodeOpts);
                            }
                        }
                        if (bmp != null) {
                            try (InputStream exifIn = resolver.openInputStream(uri)) {
                                if (exifIn != null) {
                                    ExifInterface exif = new ExifInterface(exifIn);
                                    int orientation = exif.getAttributeInt(
                                        ExifInterface.TAG_ORIENTATION,
                                        ExifInterface.ORIENTATION_NORMAL
                                    );
                                    if (orientation > 1 && orientation <= 8) {
                                        bmp = applyExifOrientationTransform(bmp, orientation);
                                    }
                                }
                            } catch (Exception ignored) {
                            }
                        }
                    }
                }

                if (bmp != null) {
                    ByteArrayOutputStream bos = new ByteArrayOutputStream(12288);
                    try {
                        bmp.compress(Bitmap.CompressFormat.JPEG, 76, bos);
                    } finally {
                        bmp.recycle();
                    }
                    dataUrl = "data:image/jpeg;base64," +
                        Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                }
            } catch (Exception ignored) {
            }

            JSObject ret = new JSObject();
            ret.put("dataUrl", dataUrl != null ? dataUrl : JSObject.NULL);
            call.resolve(ret);
        });
    }

    private static int readUint16Endian(byte[] buf, int off, boolean littleEndian) {
        if (off < 0 || off + 2 > buf.length) return 0;
        int b0 = buf[off] & 0xFF;
        int b1 = buf[off + 1] & 0xFF;
        return littleEndian ? (b0 | (b1 << 8)) : ((b0 << 8) | b1);
    }

    private static long readUint32Endian(byte[] buf, int off, boolean littleEndian) {
        if (off < 0 || off + 4 > buf.length) return 0L;
        long b0 = buf[off] & 0xFFL;
        long b1 = buf[off + 1] & 0xFFL;
        long b2 = buf[off + 2] & 0xFFL;
        long b3 = buf[off + 3] & 0xFFL;
        return littleEndian
            ? (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24))
            : ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3);
    }

    private static int parseTiffOrientationAt(byte[] buf, int tiffStart, int maxLen) {
        if (tiffStart < 0 || tiffStart + 8 > buf.length || maxLen < 8) return 0;
        int endLimit = Math.min(buf.length, tiffStart + maxLen);
        boolean le;
        if (buf[tiffStart] == 0x49 && buf[tiffStart + 1] == 0x49) {
            le = true;
        } else if (buf[tiffStart] == 0x4D && buf[tiffStart + 1] == 0x4D) {
            le = false;
        } else {
            return 0;
        }
        long ifdRel = readUint32Endian(buf, tiffStart + 4, le);
        if (ifdRel < 8 || tiffStart + ifdRel + 2 > endLimit) return 0;
        int ifdOff = tiffStart + (int) ifdRel;
        int count = readUint16Endian(buf, ifdOff, le);
        int entriesBase = ifdOff + 2;
        for (int i = 0; i < count && i < 256; i++) {
            int entryOff = entriesBase + i * 12;
            if (entryOff + 12 > endLimit) break;
            int tag = readUint16Endian(buf, entryOff, le);
            if (tag == 0x0112) {
                int val = readUint16Endian(buf, entryOff + 8, le);
                if (val >= 1 && val <= 8) return val;
            }
        }
        return 0;
    }

    private static int detectRawContainerOrientation(byte[] buf, int len) {
        if (len < 16) return 1;
        // 1. Direct TIFF header (CR2, NEF, ARW, DNG, ORF, RW2, PEF)
        int directTiff = parseTiffOrientationAt(buf, 0, len);
        if (directTiff >= 1 && directTiff <= 8) {
            return directTiff;
        }
        // 2. Canon CR3 ISO BMFF: scan for 'CMT1' box containing IFD0 TIFF header
        int cmtScanLimit = Math.min(len, 1024 * 1024);
        for (int i = 4; i + 16 < cmtScanLimit; i++) {
            if (buf[i] == 0x43 && buf[i + 1] == 0x4D && buf[i + 2] == 0x54 && buf[i + 3] == 0x31) {
                int boxSize = (int) readUint32Endian(buf, i - 4, false);
                int payloadStart = i + 4;
                int payloadLen = boxSize > 8 ? Math.min(boxSize - 8, len - payloadStart) : (len - payloadStart);
                int cmtOri = parseTiffOrientationAt(buf, payloadStart, payloadLen);
                if (cmtOri >= 1 && cmtOri <= 8) {
                    return cmtOri;
                }
            }
        }
        return 1;
    }

    private Bitmap applyExifOrientationTransform(Bitmap bmp, int orientation) {
        if (bmp == null || orientation <= 1 || orientation > 8) return bmp;
        Matrix m = new Matrix();
        switch (orientation) {
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL:
                m.setScale(-1f, 1f);
                break;
            case ExifInterface.ORIENTATION_ROTATE_180:
                m.setRotate(180f);
                break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL:
                m.setScale(1f, -1f);
                break;
            case ExifInterface.ORIENTATION_TRANSPOSE:
                m.setRotate(90f);
                m.postScale(-1f, 1f);
                break;
            case ExifInterface.ORIENTATION_ROTATE_90:
                m.setRotate(90f);
                break;
            case ExifInterface.ORIENTATION_TRANSVERSE:
                m.setRotate(270f);
                m.postScale(-1f, 1f);
                break;
            case ExifInterface.ORIENTATION_ROTATE_270:
                m.setRotate(270f);
                break;
            default:
                return bmp;
        }
        try {
            Bitmap transformed = Bitmap.createBitmap(
                bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true
            );
            if (transformed != null && transformed != bmp) {
                bmp.recycle();
                return transformed;
            }
        } catch (Throwable ignored) {
        }
        return bmp;
    }

    private byte[] readUriHeadBytes(ContentResolver resolver, Uri uri, int maxBytes) {
        if (uri != null && "file".equalsIgnoreCase(uri.getScheme())) {
            File file = resolveFileFromUri(uri.toString());
            if (file == null || !file.exists() || !file.isFile()) return null;
            try (FileInputStream fis = new FileInputStream(file);
                 FileChannel channel = fis.getChannel()) {
                long fileSize = channel.size();
                int toRead = fileSize > 0
                    ? (int) Math.min((long) maxBytes, fileSize)
                    : maxBytes;
                if (toRead <= 0) return null;
                ByteBuffer bb = ByteBuffer.allocate(toRead);
                int total = 0;
                while (total < toRead) {
                    int r = channel.read(bb);
                    if (r <= 0) break;
                    total += r;
                }
                return total == toRead ? bb.array() : Arrays.copyOf(bb.array(), total);
            } catch (Exception ignored) {
                return null;
            }
        }
        try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) {
            if (pfd != null) {
                try (FileInputStream fis = new FileInputStream(pfd.getFileDescriptor());
                     FileChannel channel = fis.getChannel()) {
                    long fileSize = channel.size();
                    int toRead = fileSize > 0
                        ? (int) Math.min((long) maxBytes, fileSize)
                        : maxBytes;
                    if (toRead <= 0) return null;
                    ByteBuffer bb = ByteBuffer.allocate(toRead);
                    int total = 0;
                    while (total < toRead) {
                        int r = channel.read(bb);
                        if (r <= 0) break;
                        total += r;
                    }
                    return total == toRead ? bb.array() : Arrays.copyOf(bb.array(), total);
                }
            }
        } catch (Exception fallbackEx) {
            try (InputStream is = resolver.openInputStream(uri)) {
                if (is != null) {
                    ByteArrayOutputStream bos = new ByteArrayOutputStream(Math.min(maxBytes, 131072));
                    byte[] chunk = new byte[32768];
                    int left = maxBytes;
                    while (left > 0) {
                        int r = is.read(chunk, 0, Math.min(chunk.length, left));
                        if (r <= 0) break;
                        bos.write(chunk, 0, r);
                        left -= r;
                    }
                    return bos.toByteArray();
                }
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    private int[] findFastThumbnailJpegRange(byte[] buf, int len) {
        int bestStart = -1;
        int bestLen = 0;
        int bestScore = -1;

        // 1. Canon CR3 PRVW box ('PRVW' + 16-byte header + 4-byte jpegSize + JPEG)
        for (int i = 4; i + 24 < len; i++) {
            if (buf[i] == 0x50 && buf[i + 1] == 0x52 && buf[i + 2] == 0x56 && buf[i + 3] == 0x57) {
                int jpegSize = (int) readUint32Endian(buf, i + 16, false);
                int jpegStart = i + 20;
                if (jpegSize > 4096 && jpegStart + jpegSize <= len
                    && (buf[jpegStart] & 0xFF) == 0xFF && (buf[jpegStart + 1] & 0xFF) == 0xD8) {
                    BitmapFactory.Options opts = new BitmapFactory.Options();
                    opts.inJustDecodeBounds = true;
                    BitmapFactory.decodeByteArray(buf, jpegStart, jpegSize, opts);
                    if (opts.outWidth >= 160 && opts.outHeight >= 120) {
                        return new int[] { jpegStart, jpegSize };
                    }
                }
            }
        }

        // 2. General SOI..EOI scan (catches Canon THMB 160x120 as well as PRVW / Track 1 / NEF / ARW / DNG)
        int searchPos = 0;
        int candidatesChecked = 0;
        while (searchPos + 4 < len && candidatesChecked < 32) {
            int soi = -1;
            for (int i = searchPos; i + 3 < len; i++) {
                if ((buf[i] & 0xFF) == 0xFF
                    && (buf[i + 1] & 0xFF) == 0xD8
                    && (buf[i + 2] & 0xFF) == 0xFF) {
                    int m = buf[i + 3] & 0xFF;
                    if (m == 0xDB || m == 0xE0 || m == 0xE1 || m == 0xE2 || m == 0xEE || m == 0xC0 || m == 0xC4) {
                        soi = i;
                        break;
                    }
                }
            }
            if (soi < 0) break;

            int cursor = soi + 2;
            int eoiEnd = -1;
            while (cursor + 1 < len) {
                if ((buf[cursor] & 0xFF) != 0xFF) {
                    cursor++;
                    continue;
                }
                while (cursor < len && (buf[cursor] & 0xFF) == 0xFF) {
                    cursor++;
                }
                if (cursor >= len) break;
                int marker = buf[cursor++] & 0xFF;
                if (marker == 0x00 || (marker >= 0xD0 && marker <= 0xD7) || marker == 0x01) {
                    continue;
                }
                if (marker == 0xD9) {
                    eoiEnd = cursor;
                    break;
                }
                if (marker == 0xDA) {
                    while (cursor + 1 < len) {
                        if ((buf[cursor] & 0xFF) == 0xFF) {
                            int nextB = buf[cursor + 1] & 0xFF;
                            if (nextB == 0xD9) {
                                eoiEnd = cursor + 2;
                                break;
                            }
                        }
                        cursor++;
                    }
                    break;
                }
                if (cursor + 2 > len) break;
                int segLen = ((buf[cursor] & 0xFF) << 8) | (buf[cursor + 1] & 0xFF);
                if (segLen < 2 || cursor + segLen > len) break;
                cursor += segLen;
            }

            if (eoiEnd > soi + 1536) {
                candidatesChecked++;
                int candLen = eoiEnd - soi;
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(buf, soi, candLen, opts);
                if (opts.outWidth >= 120 && opts.outHeight >= 90) {
                    int pixels = opts.outWidth * opts.outHeight;
                    if (pixels > bestScore) {
                        bestScore = pixels;
                        bestStart = soi;
                        bestLen = candLen;
                    }
                    if (opts.outWidth >= 320) {
                        break;
                    }
                }
                searchPos = eoiEnd;
            } else {
                searchPos = soi + 2;
            }
        }

        if (bestStart >= 0 && bestLen > 0) {
            return new int[] { bestStart, bestLen };
        }
        return null;
    }

    private static int[] findBestEmbeddedJpegRange(byte[] buf, int len) {
        int bestStart = -1;
        int bestLen = 0;
        int bestScore = -1;

        // Fast check for Canon CR3 PRVW box ('PRVW' followed by 14-byte header + 4-byte jpegSize + JPEG)
        for (int i = 4; i + 24 < len; i++) {
            if (buf[i] == 0x50 && buf[i + 1] == 0x52 && buf[i + 2] == 0x56 && buf[i + 3] == 0x57) {
                int jpegSize = (int) readUint32Endian(buf, i + 16, false);
                int jpegStart = i + 20;
                if (jpegSize > 8192 && jpegStart + jpegSize <= len
                    && (buf[jpegStart] & 0xFF) == 0xFF && (buf[jpegStart + 1] & 0xFF) == 0xD8) {
                    BitmapFactory.Options opts = new BitmapFactory.Options();
                    opts.inJustDecodeBounds = true;
                    BitmapFactory.decodeByteArray(buf, jpegStart, jpegSize, opts);
                    if (opts.outWidth >= 240 && opts.outHeight >= 160) {
                        bestStart = jpegStart;
                        bestLen = jpegSize;
                        bestScore = opts.outWidth * opts.outHeight;
                    }
                }
            }
        }

        // General SOI..EOI scan across buffer (catches Canon CR3 mdat Track 1 full-res JPEG, NEF, ARW, CR2, DNG, RAF)
        int searchPos = 0;
        int candidatesChecked = 0;
        while (searchPos + 4 < len && candidatesChecked < 40) {
            int soi = -1;
            for (int i = searchPos; i + 3 < len; i++) {
                if ((buf[i] & 0xFF) == 0xFF
                    && (buf[i + 1] & 0xFF) == 0xD8
                    && (buf[i + 2] & 0xFF) == 0xFF) {
                    int m = buf[i + 3] & 0xFF;
                    if (m == 0xDB || m == 0xE0 || m == 0xE1 || m == 0xE2 || m == 0xEE || m == 0xC0 || m == 0xC4) {
                        soi = i;
                        break;
                    }
                }
            }
            if (soi < 0) break;

            // Walk JPEG markers from SOI to matching EOI (skips nested EXIF thumbnail EOIs!)
            int cursor = soi + 2;
            int eoiEnd = -1;
            while (cursor + 1 < len) {
                if ((buf[cursor] & 0xFF) != 0xFF) {
                    cursor++;
                    continue;
                }
                while (cursor < len && (buf[cursor] & 0xFF) == 0xFF) {
                    cursor++;
                }
                if (cursor >= len) break;
                int marker = buf[cursor++] & 0xFF;
                if (marker == 0x00 || (marker >= 0xD0 && marker <= 0xD7) || marker == 0x01) {
                    continue;
                }
                if (marker == 0xD9) {
                    eoiEnd = cursor;
                    break;
                }
                if (marker == 0xDA) {
                    // Entropy-coded scan data: scan forward to next unescaped FF D9 (skipping FF 00 and FF D0..D7)
                    while (cursor + 1 < len) {
                        if ((buf[cursor] & 0xFF) == 0xFF) {
                            int nextB = buf[cursor + 1] & 0xFF;
                            if (nextB == 0xD9) {
                                eoiEnd = cursor + 2;
                                break;
                            }
                        }
                        cursor++;
                    }
                    break;
                }
                if (cursor + 2 > len) break;
                int segLen = ((buf[cursor] & 0xFF) << 8) | (buf[cursor + 1] & 0xFF);
                if (segLen < 2 || cursor + segLen > len) break;
                cursor += segLen;
            }

            if (eoiEnd > soi + 8192) {
                candidatesChecked++;
                int candLen = eoiEnd - soi;
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(buf, soi, candLen, opts);
                if (opts.outWidth >= 240 && opts.outHeight >= 160) {
                    int pixels = opts.outWidth * opts.outHeight;
                    if (pixels > bestScore) {
                        bestScore = pixels;
                        bestStart = soi;
                        bestLen = candLen;
                    }
                }
                searchPos = eoiEnd;
            } else {
                searchPos = soi + 2;
            }
        }

        if (bestStart >= 0 && bestLen > 0) {
            return new int[] { bestStart, bestLen };
        }
        return null;
    }

    @PluginMethod
    public void extractRawThumbnail(PluginCall call) {
        final String uriStr = call.getString("uri", "");
        if (uriStr == null || uriStr.isEmpty()) {
            JSObject empty = new JSObject();
            empty.put("filePath", JSObject.NULL);
            call.resolve(empty);
            return;
        }

        thumbExecutor.execute(() -> {
            try {
                File thumbDir = new File(getContext().getCacheDir(), "raw_thumbs_v2");
                if (!thumbDir.exists()) {
                    thumbDir.mkdirs();
                }
                String cacheName = "rthumb_" + Integer.toUnsignedString(uriStr.hashCode(), 36) + "_" + uriStr.length() + ".jpg";
                File outFile = new File(thumbDir, cacheName);

                if (outFile.exists() && outFile.length() > 1024L) {
                    JSObject hit = new JSObject();
                    hit.put("filePath", outFile.getAbsolutePath());
                    hit.put("orientation", 1);
                    call.resolve(hit);
                    return;
                }

                // Also reuse existing sharp raw_previews_v2 if already cached & small? Still generate fast 360px thumb for grid stability
                Uri uri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();

                // Fast path reads only 1.5 MB header (covers CMT1 + THMB + PRVW on almost all CR3/RAW files)
                byte[] headBytes = readUriHeadBytes(resolver, uri, 1536 * 1024);
                int[] range = (headBytes != null && headBytes.length >= 64)
                    ? findFastThumbnailJpegRange(headBytes, headBytes.length)
                    : null;

                // Secondary path for unusual RAW layouts where preview lies between 1.5 MB and 5 MB
                if (range == null) {
                    byte[] deeper = readUriHeadBytes(resolver, uri, 5 * 1024 * 1024);
                    if (deeper != null && deeper.length >= 64) {
                        headBytes = deeper;
                        range = findFastThumbnailJpegRange(headBytes, headBytes.length);
                    }
                }

                if (headBytes == null || range == null) {
                    JSObject empty = new JSObject();
                    empty.put("filePath", JSObject.NULL);
                    call.resolve(empty);
                    return;
                }

                int rawOrientation = detectRawContainerOrientation(headBytes, headBytes.length);
                if (rawOrientation <= 1) {
                    int innerOri = parseTiffOrientationAt(headBytes, range[0] + 10, Math.min(range[1], 65536));
                    if (innerOri >= 1 && innerOri <= 8) {
                        rawOrientation = innerOri;
                    }
                }

                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(headBytes, range[0], range[1], bounds);

                int sample = 1;
                int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
                while (maxDim / (sample * 2) >= 240) {
                    sample *= 2;
                }

                BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
                decodeOpts.inSampleSize = sample;
                decodeOpts.inPreferredConfig = Bitmap.Config.RGB_565;
                Bitmap bmp = BitmapFactory.decodeByteArray(headBytes, range[0], range[1], decodeOpts);

                if (bmp == null) {
                    JSObject empty = new JSObject();
                    empty.put("filePath", JSObject.NULL);
                    call.resolve(empty);
                    return;
                }

                if (rawOrientation > 1 && rawOrientation <= 8) {
                    bmp = applyExifOrientationTransform(bmp, rawOrientation);
                }

                File tempOut = new File(thumbDir, cacheName + "." + TEMP_FILE_SEQ.incrementAndGet() + ".tmp");
                boolean renamed = false;
                try {
                    try (FileOutputStream fos = new FileOutputStream(tempOut)) {
                        bmp.compress(Bitmap.CompressFormat.JPEG, 82, fos);
                        fos.flush();
                    } finally {
                        bmp.recycle();
                    }
                    if (tempOut.renameTo(outFile)) {
                        renamed = true;
                    } else {
                        outFile = tempOut;
                    }
                } finally {
                    if (!renamed && tempOut.exists() && !tempOut.equals(outFile)) {
                        tempOut.delete();
                    }
                }

                if (RAW_CACHE_WRITE_COUNT.incrementAndGet() % 25L == 0L) {
                    pruneCacheDir(thumbDir, RAW_THUMB_MAX_FILES, RAW_THUMB_MAX_BYTES, STALE_TMP_AGE_MS);
                }

                JSObject ret = new JSObject();
                ret.put("filePath", outFile.getAbsolutePath());
                ret.put("orientation", 1);
                call.resolve(ret);
            } catch (Throwable e) {
                JSObject empty = new JSObject();
                empty.put("filePath", JSObject.NULL);
                call.resolve(empty);
            }
        });
    }

    @PluginMethod
    public void extractRawPreview(PluginCall call) {
        final String uriStr = call.getString("uri", "");
        if (uriStr == null || uriStr.isEmpty()) {
            JSObject empty = new JSObject();
            empty.put("filePath", JSObject.NULL);
            call.resolve(empty);
            return;
        }

        ioExecutor.execute(() -> {
            try {
                File previewDir = new File(getContext().getCacheDir(), "raw_previews_v2");
                if (!previewDir.exists()) {
                    previewDir.mkdirs();
                }
                String cacheName = "raw_" + Integer.toUnsignedString(uriStr.hashCode(), 36) + ".jpg";
                File outFile = new File(previewDir, cacheName);

                if (outFile.exists() && outFile.length() > 4096L) {
                    int cachedOri = 1;
                    try {
                        ExifInterface cachedExif = new ExifInterface(outFile.getAbsolutePath());
                        cachedOri = cachedExif.getAttributeInt(
                            ExifInterface.TAG_ORIENTATION,
                            ExifInterface.ORIENTATION_NORMAL
                        );
                    } catch (Exception ignored) {
                    }
                    JSObject hit = new JSObject();
                    hit.put("filePath", outFile.getAbsolutePath());
                    hit.put("orientation", cachedOri);
                    call.resolve(hit);
                    return;
                }

                Uri uri = Uri.parse(uriStr);
                ContentResolver resolver = getContext().getContentResolver();
                int maxHeadBytes = 12 * 1024 * 1024; // 12 MB covers CR3 mdat Track 1 JPEG & all RAW previews
                byte[] headBytes = null;
                byte[] tailBytes = null;

                if (isFileSchemeUri(uriStr)) {
                    File file = resolveFileFromUri(uriStr);
                    if (file != null && file.exists() && file.isFile()) {
                        try (FileInputStream fis = new FileInputStream(file);
                             FileChannel channel = fis.getChannel()) {
                            long fileSize = channel.size();
                            int toRead = fileSize > 0
                                ? (int) Math.min((long) maxHeadBytes, fileSize)
                                : maxHeadBytes;
                            ByteBuffer bb = ByteBuffer.allocate(toRead);
                            int total = 0;
                            while (total < toRead) {
                                int r = channel.read(bb);
                                if (r <= 0) break;
                                total += r;
                            }
                            headBytes = total == toRead ? bb.array() : Arrays.copyOf(bb.array(), total);

                            if (fileSize > total + 65536L) {
                                int tailRead = (int) Math.min(2L * 1024L * 1024L, fileSize - total);
                                ByteBuffer tailBb = ByteBuffer.allocate(tailRead);
                                channel.position(fileSize - tailRead);
                                int tTotal = 0;
                                while (tTotal < tailRead) {
                                    int r = channel.read(tailBb);
                                    if (r <= 0) break;
                                    tTotal += r;
                                }
                                tailBytes = tTotal == tailRead
                                    ? tailBb.array()
                                    : Arrays.copyOf(tailBb.array(), tTotal);
                            }
                        }
                    }
                } else {
                    try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) {
                        if (pfd != null) {
                            try (FileInputStream fis = new FileInputStream(pfd.getFileDescriptor());
                                 FileChannel channel = fis.getChannel()) {
                                long fileSize = channel.size();
                                int toRead = fileSize > 0
                                    ? (int) Math.min((long) maxHeadBytes, fileSize)
                                    : maxHeadBytes;
                                ByteBuffer bb = ByteBuffer.allocate(toRead);
                                int total = 0;
                                while (total < toRead) {
                                    int r = channel.read(bb);
                                    if (r <= 0) break;
                                    total += r;
                                }
                                headBytes = total == toRead ? bb.array() : Arrays.copyOf(bb.array(), total);

                                if (fileSize > total + 65536L) {
                                    int tailRead = (int) Math.min(2L * 1024L * 1024L, fileSize - total);
                                    ByteBuffer tailBb = ByteBuffer.allocate(tailRead);
                                    channel.position(fileSize - tailRead);
                                    int tTotal = 0;
                                    while (tTotal < tailRead) {
                                        int r = channel.read(tailBb);
                                        if (r <= 0) break;
                                        tTotal += r;
                                    }
                                    tailBytes = tTotal == tailRead
                                        ? tailBb.array()
                                        : Arrays.copyOf(tailBb.array(), tTotal);
                                }
                            }
                        }
                    } catch (Exception fallbackEx) {
                        try (InputStream is = resolver.openInputStream(uri)) {
                            if (is != null) {
                                ByteArrayOutputStream bos = new ByteArrayOutputStream(524288);
                                byte[] chunk = new byte[32768];
                                int left = maxHeadBytes;
                                while (left > 0) {
                                    int r = is.read(chunk, 0, Math.min(chunk.length, left));
                                    if (r <= 0) break;
                                    bos.write(chunk, 0, r);
                                    left -= r;
                                }
                                headBytes = bos.toByteArray();
                            }
                        }
                    }
                }

                if (headBytes == null || headBytes.length < 64) {
                    JSObject empty = new JSObject();
                    empty.put("filePath", JSObject.NULL);
                    call.resolve(empty);
                    return;
                }

                int rawOrientation = detectRawContainerOrientation(headBytes, headBytes.length);
                byte[] sourceBuf = headBytes;
                int[] range = findBestEmbeddedJpegRange(headBytes, headBytes.length);

                if (range == null && tailBytes != null && tailBytes.length > 8192) {
                    range = findBestEmbeddedJpegRange(tailBytes, tailBytes.length);
                    if (range != null) {
                        sourceBuf = tailBytes;
                    }
                }

                if (range == null) {
                    JSObject empty = new JSObject();
                    empty.put("filePath", JSObject.NULL);
                    call.resolve(empty);
                    return;
                }

                File tempOut = new File(previewDir, cacheName + "." + TEMP_FILE_SEQ.incrementAndGet() + ".tmp");
                boolean renamed = false;
                try {
                    try (FileOutputStream fos = new FileOutputStream(tempOut)) {
                        fos.write(sourceBuf, range[0], range[1]);
                        fos.flush();
                    }

                    if (rawOrientation > 1 && rawOrientation <= 8) {
                        boolean stamped = false;
                        try {
                            ExifInterface outExif = new ExifInterface(tempOut.getAbsolutePath());
                            int existingOri = outExif.getAttributeInt(
                                ExifInterface.TAG_ORIENTATION,
                                ExifInterface.ORIENTATION_UNDEFINED
                            );
                            if (existingOri <= 1) {
                                outExif.setAttribute(
                                    ExifInterface.TAG_ORIENTATION,
                                    String.valueOf(rawOrientation)
                                );
                                outExif.saveAttributes();
                            }
                            stamped = true;
                        } catch (Exception ignored) {
                        }

                        if (!stamped) {
                            int deg = 0;
                            if (rawOrientation == ExifInterface.ORIENTATION_ROTATE_90) deg = 90;
                            else if (rawOrientation == ExifInterface.ORIENTATION_ROTATE_180) deg = 180;
                            else if (rawOrientation == ExifInterface.ORIENTATION_ROTATE_270) deg = 270;
                            if (deg != 0) {
                                Bitmap decoded = BitmapFactory.decodeFile(tempOut.getAbsolutePath());
                                if (decoded != null) {
                                    Bitmap rotated = null;
                                    try {
                                        Matrix m = new Matrix();
                                        m.postRotate(deg);
                                        rotated = Bitmap.createBitmap(
                                            decoded, 0, 0, decoded.getWidth(), decoded.getHeight(), m, true
                                        );
                                        try (FileOutputStream rotOut = new FileOutputStream(tempOut)) {
                                            rotated.compress(Bitmap.CompressFormat.JPEG, 92, rotOut);
                                        }
                                    } finally {
                                        if (rotated != null && rotated != decoded) {
                                            rotated.recycle();
                                        }
                                        decoded.recycle();
                                    }
                                }
                            }
                        }
                    }

                    if (tempOut.renameTo(outFile)) {
                        renamed = true;
                    } else {
                        outFile = tempOut;
                    }
                } finally {
                    if (!renamed && tempOut.exists() && !tempOut.equals(outFile)) {
                        tempOut.delete();
                    }
                }

                if (RAW_CACHE_WRITE_COUNT.incrementAndGet() % 25L == 0L) {
                    pruneCacheDir(previewDir, RAW_PREVIEW_MAX_FILES, RAW_PREVIEW_MAX_BYTES, STALE_TMP_AGE_MS);
                }

                JSObject ret = new JSObject();
                ret.put("filePath", outFile.getAbsolutePath());
                ret.put("orientation", rawOrientation);
                call.resolve(ret);
            } catch (Exception e) {
                JSObject empty = new JSObject();
                empty.put("filePath", JSObject.NULL);
                call.resolve(empty);
            }
        });
    }

    private String[] queryNameAndMime(ContentResolver resolver, Uri fileUri) {
        String name = "photo.jpg";
        String mime = "application/octet-stream";
        String[] proj = new String[] {
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE
        };
        try (Cursor c = resolver.query(fileUri, proj, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                if (!c.isNull(0) && c.getString(0) != null) name = c.getString(0);
                if (!c.isNull(1) && c.getString(1) != null) mime = c.getString(1);
            }
        } catch (Exception ignored) {
        }
        return new String[] { name, mime };
    }

    private Uri resolveTreeUriWithFallback(String folderId, JSONArray fileUris) {
        Uri treeUri = getPersistedTreeUri(folderId);
        if (treeUri != null) return treeUri;
        if (fileUris != null && fileUris.length() > 0) {
            try {
                Uri first = Uri.parse(fileUris.getString(0));
                String treeDocId = DocumentsContract.getTreeDocumentId(first);
                if (treeDocId != null && first.getAuthority() != null) {
                    return DocumentsContract.buildTreeDocumentUri(first.getAuthority(), treeDocId);
                }
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    private void executeDirectFsSubfolderTransfer(
        PluginCall call,
        File baseDir,
        String subfolderName,
        JSArray urisArray,
        boolean deleteSourceAfter
    ) {
        JSArray succeeded = new JSArray();
        JSArray failed = new JSArray();
        List<String> changedPaths = new ArrayList<>();

        File targetSubDir = SelectraHelpers.resolveSafeChild(baseDir, subfolderName);
        if (targetSubDir == null) {
            call.reject("Neplatný název podsložky.");
            return;
        }
        if (!targetSubDir.exists() && !targetSubDir.mkdirs()) {
            call.reject("Nelze vytvořit podsložku " + subfolderName);
            return;
        }

        boolean skipDuplicates = "liked".equalsIgnoreCase(subfolderName.trim());
        Set<String> existingLower = new HashSet<>();
        if (skipDuplicates) {
            File[] existing = targetSubDir.listFiles();
            if (existing != null) {
                for (File f : existing) {
                    if (f != null && f.isFile() && f.getName() != null) {
                        existingLower.add(f.getName().trim().toLowerCase(Locale.ROOT));
                    }
                }
            }
        }

        byte[] copyBuf = new byte[65536];
        for (int i = 0; i < urisArray.length(); i++) {
            String uriStr = "";
            try {
                uriStr = urisArray.getString(i);
                File srcFile = resolveFileFromUri(uriStr);
                if (srcFile == null || !srcFile.exists() || !srcFile.isFile()) {
                    throw new IllegalStateException("Zdrojový soubor nebyl nalezen.");
                }
                String fileName = srcFile.getName();
                String lowerKey = fileName.trim().toLowerCase(Locale.ROOT);
                if (skipDuplicates && existingLower.contains(lowerKey)) {
                    succeeded.put(uriStr);
                    continue;
                }

                File destFile = new File(targetSubDir, fileName);
                if (destFile.exists() && !skipDuplicates) {
                    String stem = fileName;
                    String ext = "";
                    int dot = fileName.lastIndexOf('.');
                    if (dot > 0) {
                        stem = fileName.substring(0, dot);
                        ext = fileName.substring(dot);
                    }
                    int suffix = 1;
                    while (destFile.exists() && suffix < 1000) {
                        destFile = new File(targetSubDir, stem + "_" + suffix + ext);
                        suffix++;
                    }
                }

                boolean movedAtomically = false;
                if (deleteSourceAfter) {
                    movedAtomically = srcFile.renameTo(destFile);
                }

                if (!movedAtomically) {
                    File tempDest = new File(targetSubDir, destFile.getName() + ".selectra_tmp");
                    boolean copyOk = false;
                    try (FileInputStream in = new FileInputStream(srcFile);
                         FileOutputStream out = new FileOutputStream(tempDest)) {
                        int read;
                        while ((read = in.read(copyBuf)) != -1) {
                            out.write(copyBuf, 0, read);
                        }
                        out.flush();
                        copyOk = true;
                    } finally {
                        if (!copyOk && tempDest.exists()) {
                            tempDest.delete();
                        }
                    }
                    if (!tempDest.renameTo(destFile)) {
                        if (tempDest.exists()) tempDest.delete();
                        throw new IllegalStateException("Nepodařilo se uložit cílový soubor.");
                    }
                    if (deleteSourceAfter) {
                        srcFile.delete();
                    }
                }

                existingLower.add(lowerKey);
                changedPaths.add(destFile.getAbsolutePath());
                if (deleteSourceAfter) {
                    changedPaths.add(srcFile.getAbsolutePath());
                }
                succeeded.put(uriStr);
            } catch (Exception e) {
                JSObject errObj = new JSObject();
                errObj.put("uri", uriStr);
                errObj.put("error", e.getMessage() != null ? e.getMessage() : "Chyba zápisu");
                failed.put(errObj);
            }
        }

        if (!changedPaths.isEmpty()) {
            try {
                MediaScannerConnection.scanFile(
                    getContext(),
                    changedPaths.toArray(new String[0]),
                    null,
                    null
                );
            } catch (Exception ignored) {
            }
        }

        if (succeeded.length() > 0) {
            invalidateGalleryCache();
        }
        JSObject ret = new JSObject();
        ret.put("succeeded", succeeded);
        ret.put("failed", failed);
        call.resolve(ret);
    }

    private void executeSubfolderTransfer(PluginCall call, final boolean deleteSourceAfter) {
        final String folderId = call.getString("folderId", "");
        final String subfolderName = call.getString("subfolderName", "Liked");
        final JSArray urisArray = call.getArray("fileUris");

        if (urisArray == null || urisArray.length() == 0) {
            JSObject empty = new JSObject();
            empty.put("succeeded", new JSArray());
            empty.put("failed", new JSArray());
            call.resolve(empty);
            return;
        }

        networkExecutor.execute(() -> {
            // Check if this is a direct filesystem folder or file:// URIs (unless target folderId is explicitly a SAF tree)
            String fsPath = getPersistedFsPath(folderId);
            Uri explicitTargetSafTree = getPersistedTreeUri(folderId);
            String firstUriStr = urisArray.optString(0, "");
            if (fsPath != null || (explicitTargetSafTree == null && isFileSchemeUri(firstUriStr))) {
                File baseDir = fsPath != null ? new File(fsPath) : null;
                if (baseDir == null || !baseDir.isDirectory()) {
                    File firstFile = resolveFileFromUri(firstUriStr);
                    if (firstFile != null) {
                        baseDir = firstFile.getParentFile();
                    }
                }
                if (baseDir == null || !baseDir.exists()) {
                    call.reject("Cílová složka v úložišti nebyla nalezena.");
                    return;
                }
                executeDirectFsSubfolderTransfer(call, baseDir, subfolderName, urisArray, deleteSourceAfter);
                return;
            }

            JSArray succeeded = new JSArray();
            JSArray failed = new JSArray();
            List<String> deletedLocalPaths = new ArrayList<>();
            ContentResolver resolver = getContext().getContentResolver();

            Uri treeUri = resolveTreeUriWithFallback(folderId, urisArray);
            if (treeUri == null) {
                call.reject("Chybí oprávnění pro zápis do vybrané složky.");
                return;
            }

            String baseDocId = getPersistedSafDocId(folderId, treeUri);
            String targetSubDocId;
            try {
                targetSubDocId = findOrCreateSubfolderDocId(resolver, treeUri, baseDocId, subfolderName);
            } catch (Exception e) {
                call.reject("Nelze vytvořit podsložku " + subfolderName + ": " + e.getMessage(), e);
                return;
            }

            Uri targetSubUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, targetSubDocId);
            Uri baseDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, baseDocId);

            boolean skipDuplicates = "liked".equalsIgnoreCase(subfolderName.trim());
            Set<String> existingLower = skipDuplicates
                ? readChildFileNamesLower(resolver, treeUri, targetSubDocId)
                : new HashSet<>();

            byte[] copyBuf = new byte[65536];

            for (int i = 0; i < urisArray.length(); i++) {
                String uriStr = "";
                try {
                    uriStr = urisArray.getString(i);
                    boolean srcIsFile = isFileSchemeUri(uriStr);
                    File srcFile = srcIsFile ? resolveFileFromUri(uriStr) : null;
                    Uri srcUri = srcIsFile ? null : Uri.parse(uriStr);
                    String fileName;
                    String mimeType;
                    if (srcIsFile) {
                        if (srcFile == null || !srcFile.exists() || !srcFile.isFile()) {
                            throw new IllegalStateException("Zdrojový soubor nebyl nalezen.");
                        }
                        fileName = srcFile.getName();
                        mimeType = guessMimeTypeForFileName(fileName);
                    } else {
                        String[] meta = queryNameAndMime(resolver, srcUri);
                        fileName = meta[0];
                        mimeType = meta[1];
                    }
                    String lowerKey = fileName.trim().toLowerCase(Locale.ROOT);

                    if (skipDuplicates && existingLower.contains(lowerKey)) {
                        succeeded.put(uriStr);
                        continue;
                    }

                    boolean movedAtomically = false;
                    if (!srcIsFile && deleteSourceAfter && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        try {
                            Uri parentUri = baseDocUri;
                            String srcDocId = DocumentsContract.getDocumentId(srcUri);
                            if (srcDocId != null) {
                                int slash = srcDocId.lastIndexOf('/');
                                if (slash > 0) {
                                    String parentDocId = srcDocId.substring(0, slash);
                                    parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId);
                                }
                            }
                            Uri movedUri = DocumentsContract.moveDocument(
                                resolver,
                                srcUri,
                                parentUri,
                                targetSubUri
                            );
                            if (movedUri != null) {
                                movedAtomically = true;
                            }
                        } catch (Exception ignored) {
                            movedAtomically = false;
                        }
                    }

                    if (!movedAtomically) {
                        Uri destUri = DocumentsContract.createDocument(
                            resolver,
                            targetSubUri,
                            mimeType,
                            fileName
                        );
                        if (destUri == null) {
                            throw new IllegalStateException("Nepodařilo se vytvořit cílový soubor.");
                        }
                        boolean copyOk = false;
                        try (InputStream in = srcIsFile ? new FileInputStream(srcFile) : resolver.openInputStream(srcUri);
                             OutputStream out = resolver.openOutputStream(destUri, "w")) {
                            if (in == null || out == null) {
                                throw new IllegalStateException("Nelze otevřít datový proud souboru.");
                            }
                            int read;
                            while ((read = in.read(copyBuf)) != -1) {
                                out.write(copyBuf, 0, read);
                            }
                            out.flush();
                            copyOk = true;
                        } finally {
                            if (!copyOk) {
                                try {
                                    DocumentsContract.deleteDocument(resolver, destUri);
                                } catch (Exception ignored) {
                                }
                            }
                        }

                        if (deleteSourceAfter) {
                            if (srcIsFile && srcFile != null) {
                                if (srcFile.delete()) {
                                    deletedLocalPaths.add(srcFile.getAbsolutePath());
                                }
                            } else if (srcUri != null) {
                                DocumentsContract.deleteDocument(resolver, srcUri);
                            }
                        }
                    }

                    existingLower.add(lowerKey);
                    succeeded.put(uriStr);
                } catch (Exception e) {
                    JSObject errObj = new JSObject();
                    errObj.put("uri", uriStr);
                    errObj.put("error", e.getMessage() != null ? e.getMessage() : "Chyba zápisu");
                    failed.put(errObj);
                }
            }

            if (!deletedLocalPaths.isEmpty()) {
                try {
                    MediaScannerConnection.scanFile(
                        getContext(),
                        deletedLocalPaths.toArray(new String[0]),
                        null,
                        null
                    );
                } catch (Exception ignored) {
                }
            }

            if (succeeded.length() > 0) {
                invalidateGalleryCache();
            }
            JSObject ret = new JSObject();
            ret.put("succeeded", succeeded);
            ret.put("failed", failed);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void copyToSubfolder(PluginCall call) {
        executeSubfolderTransfer(call, false);
    }

    @PluginMethod
    public void moveToSubfolder(PluginCall call) {
        executeSubfolderTransfer(call, true);
    }

    @PluginMethod
    public void deleteFilesPermanently(PluginCall call) {
        final JSArray urisArray = call.getArray("fileUris");
        if (urisArray == null || urisArray.length() == 0) {
            JSObject empty = new JSObject();
            empty.put("succeeded", new JSArray());
            empty.put("failed", new JSArray());
            call.resolve(empty);
            return;
        }

        networkExecutor.execute(() -> {
            JSArray succeeded = new JSArray();
            JSArray failed = new JSArray();
            List<String> deletedPaths = new ArrayList<>();
            ContentResolver resolver = getContext().getContentResolver();

            for (int i = 0; i < urisArray.length(); i++) {
                String uriStr = "";
                try {
                    uriStr = urisArray.getString(i);
                    if (isFileSchemeUri(uriStr)) {
                        File f = resolveFileFromUri(uriStr);
                        if (f != null && (!f.exists() || f.delete())) {
                            deletedPaths.add(f.getAbsolutePath());
                            succeeded.put(uriStr);
                        } else {
                            JSObject errObj = new JSObject();
                            errObj.put("uri", uriStr);
                            errObj.put("error", "Systém Android nepovolil smazání souboru.");
                            failed.put(errObj);
                        }
                    } else {
                        Uri uri = Uri.parse(uriStr);
                        boolean deleted = DocumentsContract.deleteDocument(resolver, uri);
                        if (deleted) {
                            succeeded.put(uriStr);
                        } else {
                            JSObject errObj = new JSObject();
                            errObj.put("uri", uriStr);
                            errObj.put("error", "Systém Android nepovolil smazání souboru.");
                            failed.put(errObj);
                        }
                    }
                } catch (Exception e) {
                    JSObject errObj = new JSObject();
                    errObj.put("uri", uriStr);
                    errObj.put("error", e.getMessage() != null ? e.getMessage() : "Chyba mazání");
                    failed.put(errObj);
                }
            }

            if (!deletedPaths.isEmpty()) {
                try {
                    MediaScannerConnection.scanFile(
                        getContext(),
                        deletedPaths.toArray(new String[0]),
                        null,
                        null
                    );
                } catch (Exception ignored) {
                }
            }

            if (succeeded.length() > 0) {
                invalidateGalleryCache();
            }
            JSObject ret = new JSObject();
            ret.put("succeeded", succeeded);
            ret.put("failed", failed);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void triggerHaptic(PluginCall call) {
        String intensity = call.getString("intensity", "medium");
        long durationMs = 16L;
        int amplitude = 130;
        if ("light".equals(intensity)) {
            durationMs = 8L;
            amplitude = 75;
        } else if ("heavy".equals(intensity)) {
            durationMs = 26L;
            amplitude = 220;
        }

        try {
            Vibrator vibrator = getSystemVibratorCompat();
            if (vibrator != null && vibrator.hasVibrator()) {
                vibrateOneShotCompat(vibrator, durationMs, amplitude);
            }
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    @SuppressWarnings("deprecation")
    private Vibrator getSystemVibratorCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm = (VibratorManager) getContext().getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            return vm != null ? vm.getDefaultVibrator() : null;
        }
        return (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
    }

    @SuppressWarnings("deprecation")
    private static void vibrateOneShotCompat(Vibrator vibrator, long durationMs, int amplitude) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator.vibrate(VibrationEffect.createOneShot(durationMs, amplitude));
        } else {
            vibrator.vibrate(durationMs);
        }
    }

    @SuppressWarnings("deprecation")
    private static PackageInfo getPackageInfoCompat(PackageManager pm, String packageName, int flags)
        throws PackageManager.NameNotFoundException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(flags));
        }
        return pm.getPackageInfo(packageName, flags);
    }

    @SuppressWarnings("deprecation")
    private static List<ResolveInfo> queryIntentActivitiesCompat(PackageManager pm, Intent intent, int flags) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(flags));
        }
        return pm.queryIntentActivities(intent, flags);
    }

    @SuppressWarnings("deprecation")
    private static long getVersionCodeCompat(PackageInfo pInfo) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return pInfo.getLongVersionCode();
        }
        return pInfo.versionCode;
    }

    @SuppressWarnings("deprecation")
    private static Signature[] getApkSignaturesCompat(PackageManager pm, String packageName)
        throws PackageManager.NameNotFoundException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageInfo pi = getPackageInfoCompat(pm, packageName, PackageManager.GET_SIGNING_CERTIFICATES);
            if (pi.signingInfo != null) {
                return pi.signingInfo.hasMultipleSigners()
                    ? pi.signingInfo.getApkContentsSigners()
                    : pi.signingInfo.getSigningCertificateHistory();
            }
            return null;
        }
        PackageInfo pi = pm.getPackageInfo(packageName, PackageManager.GET_SIGNATURES);
        return pi.signatures;
    }

    @SuppressWarnings("deprecation")
    private static Signature[] getArchiveSignaturesCompat(PackageManager pm, String apkPath) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageInfo pi = pm.getPackageArchiveInfo(apkPath, PackageManager.GET_SIGNING_CERTIFICATES);
            if (pi != null && pi.signingInfo != null) {
                return pi.signingInfo.hasMultipleSigners()
                    ? pi.signingInfo.getApkContentsSigners()
                    : pi.signingInfo.getSigningCertificateHistory();
            }
            return null;
        }
        PackageInfo pi = pm.getPackageArchiveInfo(apkPath, PackageManager.GET_SIGNATURES);
        return pi != null ? pi.signatures : null;
    }

    private static Set<String> computeSigningSha256Set(Signature[] sigs) {
        Set<String> out = new HashSet<>();
        if (sigs == null) return out;
        for (Signature sig : sigs) {
            if (sig == null) continue;
            try {
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                byte[] digest = md.digest(sig.toByteArray());
                StringBuilder sb = new StringBuilder(digest.length * 2);
                for (byte b : digest) {
                    sb.append(String.format(Locale.US, "%02X", b & 0xFF));
                }
                out.add(sb.toString());
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    private String getApkSigningSha1() {
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            Signature[] sigs = getApkSignaturesCompat(pm, ctx.getPackageName());
            if (sigs != null && sigs.length > 0 && sigs[0] != null) {
                MessageDigest md = MessageDigest.getInstance("SHA-1");
                byte[] digest = md.digest(sigs[0].toByteArray());
                StringBuilder sb = new StringBuilder(digest.length * 3);
                for (int i = 0; i < digest.length; i++) {
                    if (i > 0) sb.append(':');
                    sb.append(String.format(Locale.US, "%02X", digest[i] & 0xFF));
                }
                return sb.toString();
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private GoogleSignInClient buildGoogleClient(String webClientId, String loginHint) {
        // Do NOT pass webClientId to requestIdToken(...) here: an unlinked or external Web Client ID
        // causes Play Services to fail immediately with ApiException 10 (DEVELOPER_ERROR) + RESULT_CANCELED.
        // Drive API access on Android only requires requestEmail() + DRIVE_SCOPE +GoogleAuthUtil.getToken().
        GoogleSignInOptions.Builder builder = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
            .requestEmail()
            .requestScopes(new Scope(DRIVE_SCOPE));
        if (loginHint != null && !loginHint.trim().isEmpty()) {
            builder.setAccountName(loginHint.trim());
        }
        return GoogleSignIn.getClient(getContext(), builder.build());
    }

    @PluginMethod
    public void googleSignIn(PluginCall call) {
        final String webClientId = call.getString("webClientId", "");
        final boolean forceAccountSelect = Boolean.TRUE.equals(call.getBoolean("forceAccountSelect", false));
        final String loginHint = forceAccountSelect ? null : call.getString("loginHint", null);

        final GoogleSignInClient client = buildGoogleClient(webClientId, loginHint);
        if (forceAccountSelect) {
            client.signOut().addOnCompleteListener(task -> {
                startActivityForResult(call, client.getSignInIntent(), "handleGoogleSignInResult");
            });
        } else {
            startActivityForResult(call, client.getSignInIntent(), "handleGoogleSignInResult");
        }
    }

    @ActivityCallback
    private void handleGoogleSignInResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Task<GoogleSignInAccount> task = GoogleSignIn.getSignedInAccountFromIntent(result.getData());
        try {
            final GoogleSignInAccount account = task.getResult(ApiException.class);
            if (account == null || account.getAccount() == null) {
                JSObject cancelled = new JSObject();
                cancelled.put("cancelled", true);
                call.resolve(cancelled);
                return;
            }
            fetchDriveTokenForAccount(call, account, true);
        } catch (ApiException e) {
            int code = e.getStatusCode();
            // IMPORTANT: Check configuration errors (10 = DEVELOPER_ERROR, 12500 = SIGN_IN_FAILED)
            // BEFORE checking Activity.RESULT_CANCELED, because Play Services returns RESULT_CANCELED
            // alongside status code 10 / 12500!
            if (code == 10) {
                String sha1 = getApkSigningSha1();
                String sha1Hint = sha1 != null ? (" SHA-1 této APK: " + sha1) : "";
                call.reject(
                    "Přihlášení přes Google v APK selhalo (chyba 10 – chybí otisk SHA-1 ve Firebase). " +
                    "Přidejte otisk SHA-1 do Firebase Console (Nastavení projektu → Android aplikace com.selectra.app)." +
                    sha1Hint
                );
                return;
            }
            if (code == 12500) {
                String sha1 = getApkSigningSha1();
                String sha1Hint = sha1 != null ? (" SHA-1 této APK: " + sha1) : "";
                call.reject(
                    "Přihlášení přes Google selhalo (chyba 12500 – zkontrolujte v Google Cloud Console obrazovku souhlasu OAuth " +
                    "a případně přidejte svůj e-mail mezi testovací uživatele, pokud je OAuth v režimu Testing)." +
                    sha1Hint
                );
                return;
            }
            if (code == 12501 || code == 12502 || (code == 8 && result.getResultCode() == Activity.RESULT_CANCELED)) {
                JSObject cancelled = new JSObject();
                cancelled.put("cancelled", true);
                call.resolve(cancelled);
                return;
            }
            call.reject("Přihlášení přes Google se nezdařilo (kód " + code + ").", e);
        }
    }

    private void fetchDriveTokenForAccount(
        final PluginCall call,
        final GoogleSignInAccount account,
        final boolean allowInteractiveConsent
    ) {
        ioExecutor.execute(() -> {
            try {
                String token = GoogleAuthUtil.getToken(
                    getContext(),
                    account.getAccount(),
                    "oauth2:" + DRIVE_SCOPE
                );
                JSObject ret = new JSObject();
                ret.put("idToken", account.getIdToken() != null ? account.getIdToken() : "");
                ret.put("accessToken", token);
                ret.put("email", account.getEmail());
                call.resolve(ret);
            } catch (UserRecoverableAuthException recoverable) {
                Intent consentIntent = recoverable.getIntent();
                if (allowInteractiveConsent && consentIntent != null) {
                    pendingConsentAccount = account;
                    runOnUiThreadSafe(call, () -> {
                        startActivityForResult(call, consentIntent, "handleDriveConsentResult");
                    });
                } else {
                    JSObject unavailable = new JSObject();
                    unavailable.put("available", false);
                    call.resolve(unavailable);
                }
            } catch (Exception e) {
                call.reject("Nepodařilo se získat přístupový token pro Google Drive: " + e.getMessage(), e);
            }
        });
    }

    @ActivityCallback
    private void handleDriveConsentResult(PluginCall call, ActivityResult result) {
        final GoogleSignInAccount account = pendingConsentAccount;
        pendingConsentAccount = null;
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || account == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }
        fetchDriveTokenForAccount(call, account, false);
    }

    @PluginMethod
    public void silentRefreshDriveToken(PluginCall call) {
        final String webClientId = call.getString("webClientId", "");
        final String invalidateToken = call.getString("invalidateToken", null);

        ioExecutor.execute(() -> {
            try {
                if (invalidateToken != null && !invalidateToken.isEmpty()) {
                    try {
                        GoogleAuthUtil.clearToken(getContext(), invalidateToken);
                    } catch (Exception ignored) {
                    }
                }

                GoogleSignInClient client = buildGoogleClient(webClientId, null);
                GoogleSignInAccount account = null;
                try {
                    account = Tasks.await(client.silentSignIn());
                } catch (Exception ignored) {
                    account = GoogleSignIn.getLastSignedInAccount(getContext());
                }

                if (account == null || account.getAccount() == null) {
                    JSObject ret = new JSObject();
                    ret.put("available", false);
                    call.resolve(ret);
                    return;
                }

                String token = GoogleAuthUtil.getToken(
                    getContext(),
                    account.getAccount(),
                    "oauth2:" + DRIVE_SCOPE
                );
                JSObject ret = new JSObject();
                ret.put("available", true);
                ret.put("idToken", account.getIdToken() != null ? account.getIdToken() : "");
                ret.put("accessToken", token);
                ret.put("email", account.getEmail());
                call.resolve(ret);
            } catch (Exception ignored) {
                JSObject ret = new JSObject();
                ret.put("available", false);
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void googleSignOut(PluginCall call) {
        SelectraBackgroundService.clearRuntimeTokens();
        GoogleSignInClient client = buildGoogleClient("", null);
        client.signOut().addOnCompleteListener(task -> call.resolve());
    }

    @PluginMethod
    public void getAppBuildInfo(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            PackageInfo pInfo = getPackageInfoCompat(pm, ctx.getPackageName(), 0);
            long vCode = getVersionCodeCompat(pInfo);
            boolean canInstall = true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                canInstall = pm.canRequestPackageInstalls();
            }
            String sha1 = getApkSigningSha1();
            JSObject ret = new JSObject();
            ret.put("versionName", pInfo.versionName != null ? pInfo.versionName : "");
            ret.put("versionCode", vCode);
            ret.put("packageName", ctx.getPackageName());
            ret.put("canInstallPackages", canInstall);
            ret.put("hasPendingApk", pendingUpdateApkFile != null && pendingUpdateApkFile.exists());
            ret.put("sha1Fingerprint", sha1 != null ? sha1 : JSObject.NULL);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Nepodařilo se načíst informace o verzi aplikace: " + e.getMessage(), e);
        }
    }

    private void launchApkInstaller(File apkFile) {
        Context ctx = getContext();
        Uri contentUri = FileProvider.getUriForFile(
            ctx,
            ctx.getPackageName() + ".fileprovider",
            apkFile
        );
        Intent installIntent = new Intent(Intent.ACTION_VIEW);
        installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
        installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(installIntent);
    }

    private void openUnknownSourcesSettings() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Context ctx = getContext();
            Intent settingsIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + ctx.getPackageName())
            );
            settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(settingsIntent);
        }
    }

    @PluginMethod
    public void downloadAndInstallApk(PluginCall call) {
        final String apkUrl = call.getString("apkUrl", "");
        final String githubToken = call.getString("githubToken", null);
        if (apkUrl == null || apkUrl.trim().isEmpty()) {
            call.reject("Chybí adresa instalačního balíčku APK.");
            return;
        }

        networkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                File updatesDir = new File(getContext().getCacheDir(), "updates");
                if (!updatesDir.exists()) {
                    updatesDir.mkdirs();
                }
                File[] existing = updatesDir.listFiles();
                if (existing != null) {
                    for (File f : existing) {
                        f.delete();
                    }
                }

                File tempFile = new File(updatesDir, "Selectra-download.apk.part");
                File finalApkFile = new File(updatesDir, "Selectra-update.apk");

                String currentUrlStr = apkUrl.trim();
                int redirects = 0;
                while (true) {
                    if (!SelectraHelpers.isAllowedApkUpdateUrl(currentUrlStr)) {
                        throw new Exception("Odkaz na aktualizaci nepochází z důvěryhodného HTTPS zdroje GitHub.");
                    }
                    URL urlObj = URI.create(currentUrlStr).toURL();
                    conn = (HttpURLConnection) urlObj.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(20000);
                    conn.setReadTimeout(60000);
                    conn.setRequestProperty("User-Agent", "Selectra-Android-Updater");

                    String host = urlObj.getHost() != null ? urlObj.getHost().toLowerCase(Locale.ROOT) : "";
                    if (githubToken != null
                        && !githubToken.trim().isEmpty()
                        && "https".equalsIgnoreCase(urlObj.getProtocol())
                        && SelectraHelpers.isGitHubTokenHost(host)) {
                        conn.setRequestProperty("Authorization", "Bearer " + githubToken.trim());
                        if (host.equals("api.github.com")) {
                            conn.setRequestProperty("Accept", "application/octet-stream");
                        }
                    }

                    int status = conn.getResponseCode();
                    if (status == HttpURLConnection.HTTP_MOVED_TEMP
                        || status == HttpURLConnection.HTTP_MOVED_PERM
                        || status == HttpURLConnection.HTTP_SEE_OTHER
                        || status == 307
                        || status == 308) {
                        String location = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (location == null || location.isEmpty() || redirects >= 6) {
                            throw new Exception("Neplatné přesměrování při stahování APK.");
                        }
                        currentUrlStr = urlObj.toURI().resolve(location).toURL().toString();
                        redirects++;
                        continue;
                    }

                    if (status < 200 || status >= 300) {
                        conn.disconnect();
                        throw new Exception("Server vrátil chybu HTTP " + status + " při stahování APK.");
                    }
                    break;
                }

                long totalBytes = conn.getContentLengthLong();
                long downloaded = 0L;
                long lastNotifyMs = 0L;

                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(tempFile)) {
                    byte[] buffer = new byte[32768];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        downloaded += read;
                        long now = System.currentTimeMillis();
                        if (now - lastNotifyMs >= 120L) {
                            lastNotifyMs = now;
                            int pct = totalBytes > 0
                                ? (int) Math.min(99L, (downloaded * 100L) / totalBytes)
                                : 50;
                            JSObject prog = new JSObject();
                            prog.put("downloadedBytes", downloaded);
                            prog.put("totalBytes", totalBytes > 0 ? totalBytes : downloaded);
                            prog.put("percent", pct);
                            notifyListeners("apkDownloadProgress", prog);
                        }
                    }
                    out.flush();
                } finally {
                    conn.disconnect();
                }

                if (tempFile.length() < 65536L) {
                    tempFile.delete();
                    call.reject("Stažený soubor je neúplný nebo poškozený.");
                    return;
                }

                byte[] magic = new byte[2];
                try (FileInputStream checkIn = new FileInputStream(tempFile)) {
                    if (checkIn.read(magic) != 2 || magic[0] != 0x50 || magic[1] != 0x4B) {
                        tempFile.delete();
                        call.reject("Stažený soubor není platný balíček Android APK.");
                        return;
                    }
                }

                // Verify APK package identity and signing certificate match before offering installation
                PackageManager pm = getContext().getPackageManager();
                String expectedPkg = getContext().getPackageName();
                PackageInfo archiveInfo = pm.getPackageArchiveInfo(tempFile.getAbsolutePath(), 0);
                if (archiveInfo == null || !expectedPkg.equals(archiveInfo.packageName)) {
                    tempFile.delete();
                    call.reject("Stažený balíček APK neodpovídá aplikaci Selectra.");
                    return;
                }
                Set<String> installedCerts = computeSigningSha256Set(getApkSignaturesCompat(pm, expectedPkg));
                Set<String> archiveCerts = computeSigningSha256Set(getArchiveSignaturesCompat(pm, tempFile.getAbsolutePath()));
                if (!installedCerts.isEmpty()) {
                    boolean matches = false;
                    for (String cert : archiveCerts) {
                        if (installedCerts.contains(cert)) {
                            matches = true;
                            break;
                        }
                    }
                    if (!matches) {
                        tempFile.delete();
                        call.reject("Podpis staženého APK balíčku neodpovídá nainstalované aplikaci.");
                        return;
                    }
                }

                if (!tempFile.renameTo(finalApkFile)) {
                    finalApkFile = tempFile;
                }

                pendingUpdateApkFile = finalApkFile;
                JSObject doneProg = new JSObject();
                doneProg.put("downloadedBytes", downloaded);
                doneProg.put("totalBytes", downloaded);
                doneProg.put("percent", 100);
                notifyListeners("apkDownloadProgress", doneProg);

                final File readyApk = finalApkFile;
                runOnUiThreadSafe(call, () -> {
                    try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                            && !getContext().getPackageManager().canRequestPackageInstalls()) {
                            openUnknownSourcesSettings();
                            JSObject ret = new JSObject();
                            ret.put("status", "needs_install_permission");
                            call.resolve(ret);
                            return;
                        }
                        launchApkInstaller(readyApk);
                        JSObject ret = new JSObject();
                        ret.put("status", "installer_launched");
                        call.resolve(ret);
                    } catch (Exception uiErr) {
                        call.reject("Nepodařilo se spustit instalaci aktualizace: " + uiErr.getMessage(), uiErr);
                    }
                });
            } catch (Exception e) {
                call.reject("Chyba při stahování aktualizace: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void installPendingApk(PluginCall call) {
        final File readyApk = pendingUpdateApkFile;
        if (readyApk == null || !readyApk.exists()) {
            call.reject("Žádný stažený balíček aktualizace není připraven v mezipaměti.");
            return;
        }
        runOnUiThreadSafe(call, () -> {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    && !getContext().getPackageManager().canRequestPackageInstalls()) {
                    openUnknownSourcesSettings();
                    JSObject ret = new JSObject();
                    ret.put("status", "needs_install_permission");
                    call.resolve(ret);
                    return;
                }
                launchApkInstaller(readyApk);
                JSObject ret = new JSObject();
                ret.put("status", "installer_launched");
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se otevřít instalátor APK: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        final String url = call.getString("url", "");
        if (url == null || url.trim().isEmpty()) {
            call.reject("Chybí URL adresa.");
            return;
        }
        String trimmed = url.trim();
        if (!SelectraHelpers.isAllowedExternalHttpUrl(trimmed)) {
            call.reject("Nepodporovaný typ odkazu (povoleno pouze http/https).");
            return;
        }
        try {
            Intent viewIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(trimmed));
            viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(viewIntent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Nepodařilo se otevřít odkaz v prohlížeči: " + e.getMessage(), e);
        }
    }

    private static final String[] EXIF_TAGS_TO_COPY = new String[] {
        ExifInterface.TAG_MAKE,
        ExifInterface.TAG_MODEL,
        ExifInterface.TAG_LENS_MAKE,
        ExifInterface.TAG_LENS_MODEL,
        ExifInterface.TAG_LENS_SPECIFICATION,
        ExifInterface.TAG_SOFTWARE,
        ExifInterface.TAG_ARTIST,
        ExifInterface.TAG_COPYRIGHT,
        ExifInterface.TAG_DATETIME,
        ExifInterface.TAG_DATETIME_ORIGINAL,
        ExifInterface.TAG_DATETIME_DIGITIZED,
        ExifInterface.TAG_SUBSEC_TIME,
        ExifInterface.TAG_SUBSEC_TIME_ORIGINAL,
        ExifInterface.TAG_SUBSEC_TIME_DIGITIZED,
        ExifInterface.TAG_OFFSET_TIME,
        ExifInterface.TAG_OFFSET_TIME_ORIGINAL,
        ExifInterface.TAG_OFFSET_TIME_DIGITIZED,
        ExifInterface.TAG_EXPOSURE_TIME,
        ExifInterface.TAG_F_NUMBER,
        ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY,
        ExifInterface.TAG_ISO_SPEED,
        ExifInterface.TAG_FOCAL_LENGTH,
        ExifInterface.TAG_FOCAL_LENGTH_IN_35MM_FILM,
        ExifInterface.TAG_EXPOSURE_BIAS_VALUE,
        ExifInterface.TAG_EXPOSURE_PROGRAM,
        ExifInterface.TAG_EXPOSURE_MODE,
        ExifInterface.TAG_METERING_MODE,
        ExifInterface.TAG_WHITE_BALANCE,
        ExifInterface.TAG_FLASH,
        ExifInterface.TAG_COLOR_SPACE,
        ExifInterface.TAG_ORIENTATION,
        ExifInterface.TAG_GPS_LATITUDE,
        ExifInterface.TAG_GPS_LATITUDE_REF,
        ExifInterface.TAG_GPS_LONGITUDE,
        ExifInterface.TAG_GPS_LONGITUDE_REF,
        ExifInterface.TAG_GPS_ALTITUDE,
        ExifInterface.TAG_GPS_ALTITUDE_REF,
        ExifInterface.TAG_GPS_TIMESTAMP,
        ExifInterface.TAG_GPS_DATESTAMP,
        ExifInterface.TAG_GPS_PROCESSING_METHOD
    };

    private static final List<String> KNOWN_PHOTO_EDITORS = Arrays.asList(
        "com.adobe.lrmobile",
        "com.niksoftware.snapseed",
        "com.adobe.psmobile",
        "com.adobe.photoshop.express",
        "com.captureone.android",
        "com.vsco.cam",
        "com.polarr.photoeditor",
        "com.picsart.studio",
        "com.google.android.apps.photos",
        "com.sec.android.mimage.photoretouching",
        "com.miui.mediaeditor",
        "com.oneplus.gallery",
        "com.coloros.gallery3d",
        "com.canva.editor"
    );

    private static String sanitizeSharedFileName(String rawName, String fallbackExt) {
        String clean = rawName != null ? rawName.trim() : "";
        clean = clean.replaceAll("[<>:\"/\\\\|?*\\x00-\\x1F]", "_");
        if (clean.isEmpty()) {
            clean = "Selectra_photo." + (fallbackExt != null ? fallbackExt : "jpg");
        }
        if (clean.length() > 160) {
            clean = clean.substring(clean.length() - 160);
        }
        return clean;
    }

    private static String replaceExtensionWithJpg(String fileName) {
        String safe = sanitizeSharedFileName(fileName, "jpg");
        int dot = safe.lastIndexOf('.');
        String stem = dot > 0 ? safe.substring(0, dot) : safe;
        return stem + ".jpg";
    }

    private static String guessShareMimeType(String fileName, String explicitMime) {
        if (explicitMime != null && !explicitMime.trim().isEmpty()) {
            return explicitMime.trim();
        }
        String ext = getExtensionLower(fileName);
        if ("jpg".equals(ext) || "jpeg".equals(ext)) return "image/jpeg";
        if ("png".equals(ext)) return "image/png";
        if ("webp".equals(ext)) return "image/webp";
        if ("heic".equals(ext) || "heif".equals(ext)) return "image/heic";
        if ("dng".equals(ext)) return "image/x-adobe-dng";
        if ("cr2".equals(ext)) return "image/x-canon-cr2";
        if ("cr3".equals(ext)) return "image/x-canon-cr3";
        if ("nef".equals(ext) || "nrw".equals(ext)) return "image/x-nikon-nef";
        if ("arw".equals(ext) || "sr2".equals(ext) || "srf".equals(ext)) return "image/x-sony-arw";
        if ("raf".equals(ext)) return "image/x-fuji-raf";
        if ("orf".equals(ext)) return "image/x-olympus-orf";
        if ("rw2".equals(ext)) return "image/x-panasonic-rw2";
        if ("pef".equals(ext)) return "image/x-pentax-pef";
        return guessMimeTypeForFileName(fileName);
    }

    private static boolean isRawFileName(String fileName) {
        String ext = getExtensionLower(fileName);
        return "cr3".equals(ext) || "cr2".equals(ext) || "crw".equals(ext)
            || "nef".equals(ext) || "nrw".equals(ext)
            || "arw".equals(ext) || "sr2".equals(ext) || "srf".equals(ext)
            || "dng".equals(ext) || "raf".equals(ext) || "orf".equals(ext)
            || "rw2".equals(ext) || "pef".equals(ext) || "raw".equals(ext)
            || "rwl".equals(ext) || "iiq".equals(ext) || "3fr".equals(ext);
    }

    private File getSharedPhotosCacheDir() {
        synchronized (SHARE_CACHE_LOCK) {
            File dir = new File(getContext().getCacheDir(), "shared_photos");
            if (!dir.exists()) {
                dir.mkdirs();
            }
            // Prune older completed temp files so cache never grows unbounded (never delete active .part files)
            File[] files = dir.listFiles();
            if (files != null && files.length > 14) {
                List<File> completed = new ArrayList<>(files.length);
                long now = System.currentTimeMillis();
                for (File f : files) {
                    if (f == null || !f.isFile()) continue;
                    String name = f.getName();
                    if (name != null && name.endsWith(".part")) {
                        if (now - f.lastModified() > STALE_TMP_AGE_MS) {
                            f.delete();
                        }
                        continue;
                    }
                    completed.add(f);
                }
                if (completed.size() > 14) {
                    Collections.sort(completed, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
                    for (int i = 10; i < completed.size(); i++) {
                        completed.get(i).delete();
                    }
                }
            }
            return dir;
        }
    }

    private interface ShareProgressCallback {
        void onProgress(double fraction);
    }

    private void emitSharePhotoProgress(double progress) {
        double clamped = Math.max(0.0, Math.min(1.0, progress));
        JSObject payload = new JSObject();
        payload.put("progress", clamped);
        notifyListeners("sharePhotoProgress", payload);
    }

    private File preparePhotoFileInShareCache(
        String uriStr,
        String driveFileId,
        String accessToken,
        String desiredFileName
    ) throws Exception {
        return preparePhotoFileInShareCache(uriStr, driveFileId, accessToken, desiredFileName, null);
    }

    private File preparePhotoFileInShareCache(
        String uriStr,
        String driveFileId,
        String accessToken,
        String desiredFileName,
        ShareProgressCallback progressCallback
    ) throws Exception {
        File cacheDir = getSharedPhotosCacheDir();
        String safeName = sanitizeSharedFileName(desiredFileName, "jpg");
        String sourceKey = (driveFileId != null && !driveFileId.trim().isEmpty())
            ? driveFileId.trim()
            : (uriStr != null ? uriStr.trim() : desiredFileName);
        String keyHash = Integer.toUnsignedString((sourceKey != null ? sourceKey : safeName).hashCode(), 36);
        File outFile = new File(cacheDir, keyHash + "_" + safeName);
        File tmpFile = new File(cacheDir, keyHash + "_" + safeName + "." + TEMP_FILE_SEQ.incrementAndGet() + ".part");

        try {
            if (uriStr != null && !uriStr.trim().isEmpty()) {
                if (isFileSchemeUri(uriStr)) {
                    File src = resolveFileFromUri(uriStr);
                    if (src == null || !src.exists() || !src.isFile()) {
                        throw new Exception("Zdrojový soubor nebyl nalezen v úložišti.");
                    }
                    long totalBytes = Math.max(0L, src.length());
                    long copied = 0L;
                    long lastEmitMs = 0L;
                    try (FileInputStream in = new FileInputStream(src);
                         FileOutputStream out = new FileOutputStream(tmpFile)) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                            copied += n;
                            if (progressCallback != null && totalBytes > 0L) {
                                long now = System.currentTimeMillis();
                                if (now - lastEmitMs >= 50L || copied >= totalBytes) {
                                    lastEmitMs = now;
                                    progressCallback.onProgress(Math.min(1.0, (double) copied / (double) totalBytes));
                                }
                            }
                        }
                        out.flush();
                    }
                } else {
                    Uri srcUri = Uri.parse(uriStr);
                    long totalBytes = -1L;
                    try (android.content.res.AssetFileDescriptor afd =
                             getContext().getContentResolver().openAssetFileDescriptor(srcUri, "r")) {
                        if (afd != null && afd.getLength() > 0L) {
                            totalBytes = afd.getLength();
                        }
                    } catch (Exception ignored) {
                        // Content provider may not expose length
                    }
                    long copied = 0L;
                    long lastEmitMs = 0L;
                    try (InputStream in = getContext().getContentResolver().openInputStream(srcUri);
                         FileOutputStream out = new FileOutputStream(tmpFile)) {
                        if (in == null) {
                            throw new Exception("Nepodařilo se otevřít vybraný soubor.");
                        }
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                            copied += n;
                            if (progressCallback != null) {
                                long now = System.currentTimeMillis();
                                if (now - lastEmitMs >= 50L) {
                                    lastEmitMs = now;
                                    if (totalBytes > 0L) {
                                        progressCallback.onProgress(Math.min(1.0, (double) copied / (double) totalBytes));
                                    } else {
                                        double approx = 1.0 - Math.exp(-(double) copied / (18.0 * 1024.0 * 1024.0));
                                        progressCallback.onProgress(Math.min(0.95, approx));
                                    }
                                }
                            }
                        }
                        out.flush();
                    }
                }
            } else if (driveFileId != null && !driveFileId.trim().isEmpty()) {
                if (accessToken == null || accessToken.trim().isEmpty()) {
                    throw new Exception("Chybí přístupový token pro Google Disk.");
                }
                String urlStr = "https://www.googleapis.com/drive/v3/files/"
                    + URLEncoder.encode(driveFileId.trim(), "UTF-8")
                    + "?alt=media&supportsAllDrives=true";
                HttpURLConnection conn = (HttpURLConnection) URI.create(urlStr).toURL().openConnection();
                try {
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(20000);
                    conn.setReadTimeout(90000);
                    conn.setRequestProperty("Authorization", "Bearer " + accessToken.trim());
                    int status = conn.getResponseCode();
                    if (status < 200 || status >= 300) {
                        throw new Exception("Chyba stahování z Google Disku (HTTP " + status + ").");
                    }
                    long totalBytes = conn.getContentLengthLong();
                    long downloaded = 0L;
                    long lastEmitMs = 0L;
                    try (InputStream in = conn.getInputStream();
                         FileOutputStream out = new FileOutputStream(tmpFile)) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                            downloaded += n;
                            if (progressCallback != null) {
                                long now = System.currentTimeMillis();
                                if (now - lastEmitMs >= 50L || (totalBytes > 0L && downloaded >= totalBytes)) {
                                    lastEmitMs = now;
                                    if (totalBytes > 0L) {
                                        progressCallback.onProgress(Math.min(1.0, (double) downloaded / (double) totalBytes));
                                    } else {
                                        double approx = 1.0 - Math.exp(-(double) downloaded / (18.0 * 1024.0 * 1024.0));
                                        progressCallback.onProgress(Math.min(0.95, approx));
                                    }
                                }
                            }
                        }
                        out.flush();
                    }
                } finally {
                    conn.disconnect();
                }
            } else {
                throw new Exception("Chybí zdroj fotografie (lokální URI nebo Google Disk ID).");
            }

            if (outFile.exists()) {
                outFile.delete();
            }
            if (!tmpFile.renameTo(outFile)) {
                outFile = tmpFile;
            }
            if (progressCallback != null) {
                progressCallback.onProgress(1.0);
            }
            return outFile;
        } catch (Exception e) {
            if (tmpFile.exists()) {
                tmpFile.delete();
            }
            throw e;
        }
    }

    private static String normalizeExifDateTimeString(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty()) return null;
        if (s.matches("^\\d{4}:\\d{2}:\\d{2} \\d{2}:\\d{2}:\\d{2}$")) {
            return s;
        }
        // Convert ISO 8601 like 2026-11-25T11:55:58.000Z -> 2026:11:25 11:55:58
        if (s.length() >= 19 && s.charAt(4) == '-' && s.charAt(7) == '-' && (s.charAt(10) == 'T' || s.charAt(10) == ' ')) {
            return s.substring(0, 4) + ":" + s.substring(5, 7) + ":" + s.substring(8, 10) + " " + s.substring(11, 19);
        }
        return null;
    }

    private File convertRawFileToJpgWithExif(
        File rawFile,
        String originalFileName,
        JSObject exifHints
    ) throws Exception {
        File cacheDir = getSharedPhotosCacheDir();
        String outJpgName = replaceExtensionWithJpg(originalFileName);
        File outFile = new File(cacheDir, outJpgName);
        File tmpFile = new File(cacheDir, outJpgName + "." + System.currentTimeMillis() + ".part");

        try {
            long fileSize = rawFile.length();
            int maxHead = (int) Math.min(16L * 1024L * 1024L, Math.max(0L, fileSize));
            byte[] headBytes = null;
            byte[] tailBytes = null;

            try (FileInputStream fis = new FileInputStream(rawFile);
                 FileChannel channel = fis.getChannel()) {
                ByteBuffer bb = ByteBuffer.allocate(maxHead);
                int total = 0;
                while (total < maxHead) {
                    int r = channel.read(bb);
                    if (r <= 0) break;
                    total += r;
                }
                headBytes = total == maxHead ? bb.array() : Arrays.copyOf(bb.array(), total);

                if (fileSize > total + 65536L) {
                    int tailRead = (int) Math.min(2L * 1024L * 1024L, fileSize - total);
                    ByteBuffer tailBb = ByteBuffer.allocate(tailRead);
                    channel.position(fileSize - tailRead);
                    int tTotal = 0;
                    while (tTotal < tailRead) {
                        int r = channel.read(tailBb);
                        if (r <= 0) break;
                        tTotal += r;
                    }
                    tailBytes = tTotal == tailRead ? tailBb.array() : Arrays.copyOf(tailBb.array(), tTotal);
                }
            }

            int rawOrientation = headBytes != null && headBytes.length >= 64
                ? detectRawContainerOrientation(headBytes, headBytes.length)
                : 1;

            byte[] sourceBuf = headBytes;
            int[] range = headBytes != null && headBytes.length >= 64
                ? findBestEmbeddedJpegRange(headBytes, headBytes.length)
                : null;
            if (range == null && tailBytes != null && tailBytes.length > 8192) {
                range = findBestEmbeddedJpegRange(tailBytes, tailBytes.length);
                if (range != null) {
                    sourceBuf = tailBytes;
                }
            }

            if (range != null && sourceBuf != null) {
                try (FileOutputStream fos = new FileOutputStream(tmpFile)) {
                    fos.write(sourceBuf, range[0], range[1]);
                    fos.flush();
                }
            } else {
                Bitmap decoded = BitmapFactory.decodeFile(rawFile.getAbsolutePath());
                if (decoded == null) {
                    throw new Exception("Nepodařilo se převést RAW fotografii na JPG.");
                }
                try (FileOutputStream fos = new FileOutputStream(tmpFile)) {
                    decoded.compress(Bitmap.CompressFormat.JPEG, 94, fos);
                    fos.flush();
                } finally {
                    decoded.recycle();
                }
            }

            // Copy all EXIF metadata from source RAW + JS EXIF hints fallback (important for Canon CR3)
            try {
                ExifInterface outExif = new ExifInterface(tmpFile.getAbsolutePath());
                try {
                    ExifInterface srcExif = new ExifInterface(rawFile.getAbsolutePath());
                    for (String tag : EXIF_TAGS_TO_COPY) {
                        String val = srcExif.getAttribute(tag);
                        if (val != null && !val.trim().isEmpty()) {
                            outExif.setAttribute(tag, val);
                        }
                    }
                } catch (Exception ignored) {
                    // Some RAW containers (e.g., CR3) may not be directly supported by ExifInterface
                }

                if (exifHints != null) {
                    String make = exifHints.getString("cameraMake", null);
                    if (make != null && !make.trim().isEmpty() && outExif.getAttribute(ExifInterface.TAG_MAKE) == null) {
                        outExif.setAttribute(ExifInterface.TAG_MAKE, make.trim());
                    }
                    String model = exifHints.getString("cameraModel", null);
                    if (model != null && !model.trim().isEmpty() && outExif.getAttribute(ExifInterface.TAG_MODEL) == null) {
                        outExif.setAttribute(ExifInterface.TAG_MODEL, model.trim());
                    }
                    String lens = exifHints.getString("lensModel", null);
                    if (lens != null && !lens.trim().isEmpty() && outExif.getAttribute(ExifInterface.TAG_LENS_MODEL) == null) {
                        outExif.setAttribute(ExifInterface.TAG_LENS_MODEL, lens.trim());
                    }
                    String dto = normalizeExifDateTimeString(exifHints.getString("dateTimeOriginal", null));
                    if (dto != null) {
                        if (outExif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL) == null) {
                            outExif.setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, dto);
                        }
                        if (outExif.getAttribute(ExifInterface.TAG_DATETIME) == null) {
                            outExif.setAttribute(ExifInterface.TAG_DATETIME, dto);
                        }
                    }
                    if (exifHints.has("iso") && !exifHints.isNull("iso")
                        && outExif.getAttribute(ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY) == null) {
                        int iso = exifHints.optInt("iso", 0);
                        if (iso > 0) {
                            outExif.setAttribute(ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY, String.valueOf(iso));
                        }
                    }
                    if (exifHints.has("fNumber") && !exifHints.isNull("fNumber")
                        && outExif.getAttribute(ExifInterface.TAG_F_NUMBER) == null) {
                        double fNum = exifHints.optDouble("fNumber", 0.0);
                        if (fNum > 0.0) {
                            outExif.setAttribute(ExifInterface.TAG_F_NUMBER, String.format(Locale.US, "%.2f", fNum));
                        }
                    }
                    if (exifHints.has("exposureTime") && !exifHints.isNull("exposureTime")
                        && outExif.getAttribute(ExifInterface.TAG_EXPOSURE_TIME) == null) {
                        double exp = exifHints.optDouble("exposureTime", 0.0);
                        if (exp > 0.0) {
                            outExif.setAttribute(ExifInterface.TAG_EXPOSURE_TIME, String.format(Locale.US, "%.6f", exp));
                        }
                    }
                    if (exifHints.has("focalLength") && !exifHints.isNull("focalLength")
                        && outExif.getAttribute(ExifInterface.TAG_FOCAL_LENGTH) == null) {
                        double fl = exifHints.optDouble("focalLength", 0.0);
                        if (fl > 0.0) {
                            long num = Math.round(fl * 100.0);
                            outExif.setAttribute(ExifInterface.TAG_FOCAL_LENGTH, num + "/100");
                        }
                    }
                    int hintOri = exifHints.optInt("orientation", 0);
                    if (rawOrientation <= 1 && hintOri >= 1 && hintOri <= 8) {
                        rawOrientation = hintOri;
                    }
                }

                int existingOri = outExif.getAttributeInt(
                    ExifInterface.TAG_ORIENTATION,
                    ExifInterface.ORIENTATION_UNDEFINED
                );
                if (existingOri <= 1 && rawOrientation > 1 && rawOrientation <= 8) {
                    outExif.setAttribute(ExifInterface.TAG_ORIENTATION, String.valueOf(rawOrientation));
                }
                outExif.saveAttributes();
            } catch (Exception ignored) {
                // Keep converted JPEG even if EXIF write partially failed
            }

            if (outFile.exists()) {
                outFile.delete();
            }
            if (!tmpFile.renameTo(outFile)) {
                outFile = tmpFile;
            }
            return outFile;
        } catch (Exception e) {
            if (tmpFile.exists()) {
                tmpFile.delete();
            }
            throw e;
        }
    }

    private String drawableToPngDataUrl(Drawable drawable) {
        if (drawable == null) return null;
        Bitmap orig = null;
        Bitmap bmp = null;
        try {
            int size = 64;
            if (drawable instanceof BitmapDrawable && ((BitmapDrawable) drawable).getBitmap() != null) {
                orig = ((BitmapDrawable) drawable).getBitmap();
                bmp = Bitmap.createScaledBitmap(orig, size, size, true);
            } else {
                bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(bmp);
                drawable.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
                drawable.draw(canvas);
            }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.PNG, 90, bos);
            String b64 = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
            return "data:image/png;base64," + b64;
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (bmp != null && bmp != orig && !bmp.isRecycled()) {
                bmp.recycle();
            }
        }
    }

    @PluginMethod
    public void sharePhoto(PluginCall call) {
        final String uriStr = call.getString("uri", null);
        final String driveFileId = call.getString("driveFileId", null);
        final String accessToken = call.getString("accessToken", null);
        final String fileName = call.getString("fileName", "photo.jpg");
        final String explicitMime = call.getString("mimeType", null);
        final boolean convertRawToJpg = Boolean.TRUE.equals(call.getBoolean("convertRawToJpg", false));
        final JSObject exifHints = call.getObject("exifHints", null);
        final String chooserTitle = call.getString("chooserTitle", "Sdílet fotografii");

        networkExecutor.execute(() -> {
            File rawTempFile = null;
            try {
                emitSharePhotoProgress(0.06);
                final double prepEnd = convertRawToJpg ? 0.68 : 0.94;
                File preparedFile = preparePhotoFileInShareCache(
                    uriStr,
                    driveFileId,
                    accessToken,
                    fileName,
                    fraction -> emitSharePhotoProgress(0.06 + (prepEnd - 0.06) * fraction)
                );
                File shareFile = preparedFile;
                String finalName = preparedFile.getName();
                String finalMime;

                if (convertRawToJpg) {
                    emitSharePhotoProgress(0.72);
                    rawTempFile = preparedFile;
                    shareFile = convertRawFileToJpgWithExif(preparedFile, fileName, exifHints);
                    emitSharePhotoProgress(0.95);
                    finalName = shareFile.getName();
                    finalMime = "image/jpeg";
                    // Clean up the temporary RAW copy once JPG is generated
                    if (!rawTempFile.getAbsolutePath().equals(shareFile.getAbsolutePath())) {
                        rawTempFile.delete();
                    }
                } else {
                    finalMime = guessShareMimeType(finalName, explicitMime);
                }

                emitSharePhotoProgress(1.0);
                final File readyFile = shareFile;
                final String readyName = finalName;
                final String readyMime = finalMime;

                runOnUiThreadSafe(call, () -> {
                    try {
                        Context ctx = getContext();
                        Uri contentUri = FileProvider.getUriForFile(
                            ctx,
                            ctx.getPackageName() + ".fileprovider",
                            readyFile
                        );
                        Intent sendIntent = new Intent(Intent.ACTION_SEND);
                        sendIntent.setType(readyMime);
                        sendIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                        sendIntent.putExtra(Intent.EXTRA_SUBJECT, readyName);
                        sendIntent.setClipData(ClipData.newRawUri(readyName, contentUri));
                        sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

                        Intent chooser = Intent.createChooser(sendIntent, chooserTitle);
                        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        getActivity().startActivity(chooser);

                        JSObject ret = new JSObject();
                        ret.put("shared", true);
                        ret.put("fileName", readyName);
                        ret.put("mimeType", readyMime);
                        call.resolve(ret);
                    } catch (Exception uiErr) {
                        call.reject("Nepodařilo se otevřít sdílení: " + uiErr.getMessage(), uiErr);
                    }
                });
            } catch (Exception e) {
                if (rawTempFile != null && rawTempFile.exists()) {
                    rawTempFile.delete();
                }
                call.reject("Nepodařilo se připravit fotografii ke sdílení: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void listPhotoEditorApps(PluginCall call) {
        ioExecutor.execute(() -> {
            try {
                Context ctx = getContext();
                PackageManager pm = ctx.getPackageManager();
                String selfPkg = ctx.getPackageName();

                class Candidate {
                    String packageName;
                    String label;
                    boolean supportsEdit;
                    boolean isKnownEditor;
                    int knownRank;
                    Drawable icon;
                }

                Map<String, Candidate> byPkg = new LinkedHashMap<>();

                Intent editIntent = new Intent(Intent.ACTION_EDIT);
                editIntent.setType("image/*");
                List<ResolveInfo> editInfos = queryIntentActivitiesCompat(pm, editIntent, PackageManager.MATCH_DEFAULT_ONLY);
                for (ResolveInfo ri : editInfos) {
                    if (ri.activityInfo == null || ri.activityInfo.packageName == null) continue;
                    String pkg = ri.activityInfo.packageName;
                    if (pkg.equals(selfPkg)) continue;
                    Candidate c = byPkg.get(pkg);
                    if (c == null) {
                        c = new Candidate();
                        c.packageName = pkg;
                        CharSequence appLabel = pm.getApplicationLabel(ri.activityInfo.applicationInfo);
                        c.label = appLabel != null ? appLabel.toString() : pkg;
                        c.icon = ri.activityInfo.applicationInfo.loadIcon(pm);
                        c.knownRank = KNOWN_PHOTO_EDITORS.indexOf(pkg);
                        c.isKnownEditor = c.knownRank >= 0;
                        byPkg.put(pkg, c);
                    }
                    c.supportsEdit = true;
                }

                Intent sendImgIntent = new Intent(Intent.ACTION_SEND);
                sendImgIntent.setType("image/*");
                List<ResolveInfo> sendInfos = queryIntentActivitiesCompat(pm, sendImgIntent, PackageManager.MATCH_DEFAULT_ONLY);
                for (ResolveInfo ri : sendInfos) {
                    if (ri.activityInfo == null || ri.activityInfo.packageName == null) continue;
                    String pkg = ri.activityInfo.packageName;
                    if (pkg.equals(selfPkg) || byPkg.containsKey(pkg)) continue;
                    Candidate c = new Candidate();
                    c.packageName = pkg;
                    CharSequence appLabel = pm.getApplicationLabel(ri.activityInfo.applicationInfo);
                    c.label = appLabel != null ? appLabel.toString() : pkg;
                    c.icon = ri.activityInfo.applicationInfo.loadIcon(pm);
                    c.knownRank = KNOWN_PHOTO_EDITORS.indexOf(pkg);
                    c.isKnownEditor = c.knownRank >= 0;
                    c.supportsEdit = false;
                    byPkg.put(pkg, c);
                }

                Intent sendAnyIntent = new Intent(Intent.ACTION_SEND);
                sendAnyIntent.setType("*/*");
                List<ResolveInfo> sendAnyInfos = queryIntentActivitiesCompat(pm, sendAnyIntent, PackageManager.MATCH_DEFAULT_ONLY);
                for (ResolveInfo ri : sendAnyInfos) {
                    if (ri.activityInfo == null || ri.activityInfo.packageName == null) continue;
                    String pkg = ri.activityInfo.packageName;
                    if (pkg.equals(selfPkg) || byPkg.containsKey(pkg)) continue;
                    int knownRank = KNOWN_PHOTO_EDITORS.indexOf(pkg);
                    if (knownRank < 0) continue;
                    Candidate c = new Candidate();
                    c.packageName = pkg;
                    CharSequence appLabel = pm.getApplicationLabel(ri.activityInfo.applicationInfo);
                    c.label = appLabel != null ? appLabel.toString() : pkg;
                    c.icon = ri.activityInfo.applicationInfo.loadIcon(pm);
                    c.knownRank = knownRank;
                    c.isKnownEditor = true;
                    c.supportsEdit = false;
                    byPkg.put(pkg, c);
                }

                List<Candidate> sorted = new ArrayList<>(byPkg.values());
                Collections.sort(sorted, (a, b) -> {
                    if (a.isKnownEditor != b.isKnownEditor) {
                        return a.isKnownEditor ? -1 : 1;
                    }
                    if (a.isKnownEditor && b.isKnownEditor) {
                        return Integer.compare(a.knownRank, b.knownRank);
                    }
                    if (a.supportsEdit != b.supportsEdit) {
                        return a.supportsEdit ? -1 : 1;
                    }
                    return a.label.compareToIgnoreCase(b.label);
                });

                JSArray appsArr = new JSArray();
                for (Candidate c : sorted) {
                    JSObject item = new JSObject();
                    item.put("packageName", c.packageName);
                    item.put("label", c.label);
                    item.put("supportsEdit", c.supportsEdit);
                    item.put("isKnownEditor", c.isKnownEditor);
                    String iconUrl = drawableToPngDataUrl(c.icon);
                    item.put("iconDataUrl", iconUrl != null ? iconUrl : JSObject.NULL);
                    appsArr.put(item);
                }

                JSObject ret = new JSObject();
                ret.put("apps", appsArr);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se načíst seznam editorů fotek: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void openPhotoInEditor(PluginCall call) {
        final String packageName = call.getString("packageName", "");
        final String uriStr = call.getString("uri", null);
        final String driveFileId = call.getString("driveFileId", null);
        final String accessToken = call.getString("accessToken", null);
        final String fileName = call.getString("fileName", "photo.jpg");
        final String explicitMime = call.getString("mimeType", null);

        if (packageName == null || packageName.trim().isEmpty()) {
            call.reject("EDITOR_NOT_SELECTED");
            return;
        }
        final String targetPkg = packageName.trim();

        networkExecutor.execute(() -> {
            try {
                Context ctx = getContext();
                PackageManager pm = ctx.getPackageManager();
                try {
                    pm.getApplicationInfo(targetPkg, 0);
                } catch (PackageManager.NameNotFoundException notFound) {
                    call.reject("EDITOR_NOT_INSTALLED");
                    return;
                }

                emitSharePhotoProgress(0.06);
                File readyFile = preparePhotoFileInShareCache(
                    uriStr,
                    driveFileId,
                    accessToken,
                    fileName,
                    fraction -> emitSharePhotoProgress(0.06 + (0.94 - 0.06) * fraction)
                );
                emitSharePhotoProgress(1.0);
                final boolean isRaw = isRawFileName(readyFile.getName());
                final String exactMime = guessShareMimeType(readyFile.getName(), explicitMime);

                runOnUiThreadSafe(call, () -> {
                    try {
                        Uri contentUri = FileProvider.getUriForFile(
                            ctx,
                            ctx.getPackageName() + ".fileprovider",
                            readyFile
                        );

                        Intent chosenIntent = null;
                        boolean preferSend = isRaw || "com.adobe.lrmobile".equals(targetPkg);

                        if (!preferSend) {
                            Intent editExact = new Intent(Intent.ACTION_EDIT);
                            editExact.setPackage(targetPkg);
                            editExact.setDataAndType(contentUri, exactMime);
                            editExact.setClipData(ClipData.newRawUri(readyFile.getName(), contentUri));
                            editExact.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                            if (editExact.resolveActivity(pm) != null) {
                                chosenIntent = editExact;
                            } else {
                                Intent editWildcard = new Intent(Intent.ACTION_EDIT);
                                editWildcard.setPackage(targetPkg);
                                editWildcard.setDataAndType(contentUri, "image/*");
                                editWildcard.setClipData(ClipData.newRawUri(readyFile.getName(), contentUri));
                                editWildcard.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                                if (editWildcard.resolveActivity(pm) != null) {
                                    chosenIntent = editWildcard;
                                }
                            }
                        }

                        if (chosenIntent == null) {
                            Intent sendExact = new Intent(Intent.ACTION_SEND);
                            sendExact.setPackage(targetPkg);
                            sendExact.setType(exactMime);
                            sendExact.putExtra(Intent.EXTRA_STREAM, contentUri);
                            sendExact.setClipData(ClipData.newRawUri(readyFile.getName(), contentUri));
                            sendExact.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            if (sendExact.resolveActivity(pm) != null) {
                                chosenIntent = sendExact;
                            } else {
                                Intent sendImg = new Intent(Intent.ACTION_SEND);
                                sendImg.setPackage(targetPkg);
                                sendImg.setType("image/*");
                                sendImg.putExtra(Intent.EXTRA_STREAM, contentUri);
                                sendImg.setClipData(ClipData.newRawUri(readyFile.getName(), contentUri));
                                sendImg.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                                if (sendImg.resolveActivity(pm) != null) {
                                    chosenIntent = sendImg;
                                } else {
                                    Intent sendAny = new Intent(Intent.ACTION_SEND);
                                    sendAny.setPackage(targetPkg);
                                    sendAny.setType("*/*");
                                    sendAny.putExtra(Intent.EXTRA_STREAM, contentUri);
                                    sendAny.setClipData(ClipData.newRawUri(readyFile.getName(), contentUri));
                                    sendAny.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                                    if (sendAny.resolveActivity(pm) != null) {
                                        chosenIntent = sendAny;
                                    }
                                }
                            }
                        }

                        // Final fallback: try ACTION_EDIT even for RAW if app didn't match ACTION_SEND
                        if (chosenIntent == null) {
                            Intent editFallback = new Intent(Intent.ACTION_EDIT);
                            editFallback.setPackage(targetPkg);
                            editFallback.setDataAndType(contentUri, "image/*");
                            editFallback.setClipData(ClipData.newRawUri(readyFile.getName(), contentUri));
                            editFallback.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                            if (editFallback.resolveActivity(pm) != null) {
                                chosenIntent = editFallback;
                            }
                        }

                        if (chosenIntent == null) {
                            call.reject("EDITOR_CANNOT_OPEN_FILE");
                            return;
                        }

                        getActivity().startActivity(chosenIntent);
                        JSObject ret = new JSObject();
                        ret.put("launched", true);
                        ret.put("packageName", targetPkg);
                        call.resolve(ret);
                    } catch (Exception uiErr) {
                        call.reject("Nepodařilo se otevřít fotografii v editoru: " + uiErr.getMessage(), uiErr);
                    }
                });
            } catch (Exception e) {
                call.reject("Nepodařilo se připravit fotografii pro editor: " + e.getMessage(), e);
            }
        });
    }

    // =========================================================================
    // Google Photos Library API (Incremental OAuth + Direct Native Upload)
    // =========================================================================

    private GoogleSignInClient buildGooglePhotosClient(String loginHint) {
        GoogleSignInOptions.Builder builder = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
            .requestEmail()
            .requestScopes(new Scope(PHOTOS_APPEND_SCOPE), new Scope(PHOTOS_APPCREATED_SCOPE));
        if (loginHint != null && !loginHint.trim().isEmpty()) {
            builder.setAccountName(loginHint.trim());
        }
        return GoogleSignIn.getClient(getContext(), builder.build());
    }

    private static String readStreamAsUtf8(InputStream in) {
        if (in == null) return "";
        try (InputStream stream = in; ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = stream.read(buf)) != -1) {
                bos.write(buf, 0, n);
            }
            return new String(bos.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return "";
        }
    }

    @PluginMethod
    public void requestGooglePhotosAuth(PluginCall call) {
        final boolean interactive = !Boolean.FALSE.equals(call.getBoolean("interactive", true));
        final boolean forceAccountSelect = Boolean.TRUE.equals(call.getBoolean("forceAccountSelect", false));
        final String loginHint = forceAccountSelect ? null : call.getString("loginHint", null);
        final String invalidateToken = call.getString("invalidateToken", null);

        ioExecutor.execute(() -> {
            try {
                if (invalidateToken != null && !invalidateToken.trim().isEmpty()) {
                    try {
                        GoogleAuthUtil.clearToken(getContext(), invalidateToken.trim());
                    } catch (Exception ignored) {
                    }
                }

                if (!forceAccountSelect) {
                    GoogleSignInAccount account = GoogleSignIn.getLastSignedInAccount(getContext());
                    if (account == null || account.getAccount() == null) {
                        try {
                            GoogleSignInClient silentClient = buildGooglePhotosClient(loginHint);
                            account = Tasks.await(silentClient.silentSignIn());
                        } catch (Exception ignored) {
                            account = null;
                        }
                    }

                    if (account != null && account.getAccount() != null) {
                        fetchPhotosTokenForAccount(call, account, interactive);
                        return;
                    }
                }

                if (!interactive) {
                    JSObject unavailable = new JSObject();
                    unavailable.put("available", false);
                    call.resolve(unavailable);
                    return;
                }

                final GoogleSignInClient client = buildGooglePhotosClient(loginHint);
                runOnUiThreadSafe(call, () -> {
                    if (forceAccountSelect) {
                        client.signOut().addOnCompleteListener(task ->
                            startActivityForResult(call, client.getSignInIntent(), "handlePhotosSignInResult")
                        );
                    } else {
                        startActivityForResult(call, client.getSignInIntent(), "handlePhotosSignInResult");
                    }
                });
            } catch (Exception e) {
                call.reject("Nepodařilo se připravit přihlášení do Google Fotek: " + e.getMessage(), e);
            }
        });
    }

    @ActivityCallback
    private void handlePhotosSignInResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Task<GoogleSignInAccount> task = GoogleSignIn.getSignedInAccountFromIntent(result.getData());
        try {
            final GoogleSignInAccount account = task.getResult(ApiException.class);
            if (account == null || account.getAccount() == null) {
                JSObject cancelled = new JSObject();
                cancelled.put("cancelled", true);
                call.resolve(cancelled);
                return;
            }
            fetchPhotosTokenForAccount(call, account, true);
        } catch (ApiException e) {
            int code = e.getStatusCode();
            if (code == 10) {
                String sha1 = getApkSigningSha1();
                String sha1Hint = sha1 != null ? (" SHA-1 této APK: " + sha1) : "";
                call.reject(
                    "Přihlášení pro Google Fotky selhalo (chyba 10 – chybí otisk SHA-1 v Google Cloud / Firebase)." +
                    sha1Hint
                );
                return;
            }
            if (code == 12500) {
                call.reject(
                    "Přihlášení pro Google Fotky selhalo (chyba 12500 – zkontrolujte v Google Cloud Console zapnuté Photos Library API, " +
                    "oprávnění photoslibrary.appendonly a testovací uživatele na obrazovce souhlasu OAuth)."
                );
                return;
            }
            if (code == 12501 || code == 12502 || (code == 8 && result.getResultCode() == Activity.RESULT_CANCELED)) {
                JSObject cancelled = new JSObject();
                cancelled.put("cancelled", true);
                call.resolve(cancelled);
                return;
            }
            call.reject("Přihlášení pro Google Fotky se nezdařilo (kód " + code + ").", e);
        }
    }

    private void fetchPhotosTokenForAccount(
        final PluginCall call,
        final GoogleSignInAccount account,
        final boolean allowInteractiveConsent
    ) {
        ioExecutor.execute(() -> {
            try {
                String token = GoogleAuthUtil.getToken(
                    getContext(),
                    account.getAccount(),
                    PHOTOS_OAUTH_SCOPE
                );
                JSObject ret = new JSObject();
                ret.put("available", true);
                ret.put("accessToken", token);
                ret.put("email", account.getEmail());
                call.resolve(ret);
            } catch (UserRecoverableAuthException recoverable) {
                Intent consentIntent = recoverable.getIntent();
                if (allowInteractiveConsent && consentIntent != null) {
                    pendingPhotosConsentAccount = account;
                    runOnUiThreadSafe(call, () ->
                        startActivityForResult(call, consentIntent, "handlePhotosConsentResult")
                    );
                } else {
                    JSObject unavailable = new JSObject();
                    unavailable.put("available", false);
                    unavailable.put("email", account.getEmail());
                    call.resolve(unavailable);
                }
            } catch (Exception e) {
                call.reject("Nepodařilo se získat oprávnění pro Google Fotky: " + e.getMessage(), e);
            }
        });
    }

    @ActivityCallback
    private void handlePhotosConsentResult(PluginCall call, ActivityResult result) {
        final GoogleSignInAccount account = pendingPhotosConsentAccount;
        pendingPhotosConsentAccount = null;
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || account == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }
        fetchPhotosTokenForAccount(call, account, false);
    }

    @PluginMethod
    public void googlePhotosApiRequest(PluginCall call) {
        final String method = call.getString("method", "GET");
        final String path = call.getString("path", "");
        final String accessToken = call.getString("accessToken", "");
        final String body = call.getString("body", null);

        if (accessToken == null || accessToken.trim().isEmpty()) {
            call.reject("Chybí přístupový token pro Google Fotky.");
            return;
        }
        if (path == null || !path.startsWith("/v1/")) {
            call.reject("Neplatná cesta Google Photos API.");
            return;
        }

        networkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = URI.create("https://photoslibrary.googleapis.com" + path).toURL();
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                String cleanMethod = "POST".equalsIgnoreCase(method) ? "POST" : "GET";
                conn.setRequestMethod(cleanMethod);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(45000);
                conn.setRequestProperty("Authorization", "Bearer " + accessToken.trim());
                conn.setRequestProperty("Accept", "application/json");

                if ("POST".equals(cleanMethod)) {
                    conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                    byte[] payload = (body != null ? body : "{}").getBytes(StandardCharsets.UTF_8);
                    conn.setFixedLengthStreamingMode(payload.length);
                    try (OutputStream out = conn.getOutputStream()) {
                        out.write(payload);
                        out.flush();
                    }
                }

                int status = conn.getResponseCode();
                InputStream stream = (status >= 200 && status < 300)
                    ? conn.getInputStream()
                    : conn.getErrorStream();
                String respBody = readStreamAsUtf8(stream);

                JSObject ret = new JSObject();
                ret.put("status", status);
                ret.put("ok", status >= 200 && status < 300);
                ret.put("body", respBody);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Chyba komunikace s Google Fotkami: " + e.getMessage(), e);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @PluginMethod
    public void uploadPhotoToGooglePhotos(PluginCall call) {
        final String photosAccessToken = call.getString("photosAccessToken", "");
        final String uriStr = call.getString("uri", null);
        final String driveFileId = call.getString("driveFileId", null);
        final String driveAccessToken = call.getString("driveAccessToken", null);
        final String fileName = call.getString("fileName", "photo.jpg");
        final String explicitMime = call.getString("mimeType", null);
        final boolean convertRawToJpg = Boolean.TRUE.equals(call.getBoolean("convertRawToJpg", true));
        final JSObject exifHints = call.getObject("exifHints", null);

        if (photosAccessToken == null || photosAccessToken.trim().isEmpty()) {
            call.reject("Chybí přístupový token pro Google Fotky.");
            return;
        }

        networkExecutor.execute(() -> {
            File tempPreparedFile = null;
            File tempConvertedFile = null;
            HttpURLConnection conn = null;
            try {
                final boolean isRaw = isRawFileName(fileName);
                final boolean shouldConvertRaw = convertRawToJpg && isRaw;
                File fileToUpload;
                String finalName = fileName != null && !fileName.trim().isEmpty() ? fileName.trim() : "photo.jpg";
                String finalMime;

                if (!shouldConvertRaw && uriStr != null && isFileSchemeUri(uriStr)) {
                    File directSrc = resolveFileFromUri(uriStr);
                    if (directSrc == null || !directSrc.exists() || !directSrc.isFile()) {
                        throw new Exception("Zdrojový soubor nebyl nalezen v úložišti.");
                    }
                    fileToUpload = directSrc;
                    finalMime = guessShareMimeType(finalName, explicitMime);
                } else {
                    tempPreparedFile = preparePhotoFileInShareCache(
                        uriStr,
                        driveFileId,
                        driveAccessToken,
                        finalName,
                        null
                    );
                    if (shouldConvertRaw) {
                        tempConvertedFile = convertRawFileToJpgWithExif(tempPreparedFile, finalName, exifHints);
                        fileToUpload = tempConvertedFile;
                        finalName = replaceExtensionWithJpg(finalName);
                        finalMime = "image/jpeg";
                    } else {
                        fileToUpload = tempPreparedFile;
                        finalMime = guessShareMimeType(finalName, explicitMime);
                    }
                }

                long fileSize = fileToUpload.length();
                if (fileSize <= 0L) {
                    throw new Exception("Soubor je prázdný a nelze ho nahrát.");
                }

                URL uploadUrl = URI.create("https://photoslibrary.googleapis.com/v1/uploads").toURL();
                conn = (HttpURLConnection) uploadUrl.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setConnectTimeout(25000);
                conn.setReadTimeout(120000);
                conn.setRequestProperty("Authorization", "Bearer " + photosAccessToken.trim());
                conn.setRequestProperty("Content-type", "application/octet-stream");
                conn.setRequestProperty("X-Goog-Upload-Content-Type", finalMime);
                conn.setRequestProperty("X-Goog-Upload-Protocol", "raw");
                conn.setFixedLengthStreamingMode(fileSize);

                try (FileInputStream in = new FileInputStream(fileToUpload);
                     OutputStream out = conn.getOutputStream()) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                    }
                    out.flush();
                }

                int status = conn.getResponseCode();
                InputStream respStream = (status >= 200 && status < 300)
                    ? conn.getInputStream()
                    : conn.getErrorStream();
                String respBody = readStreamAsUtf8(respStream).trim();

                if (status < 200 || status >= 300 || respBody.isEmpty()) {
                    call.reject("GOOGLE_PHOTOS_HTTP_" + status + ":" + respBody);
                    return;
                }

                JSObject ret = new JSObject();
                ret.put("uploadToken", respBody);
                ret.put("fileName", finalName);
                ret.put("mimeType", finalMime);
                ret.put("sizeBytes", fileSize);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Nahrávání do Google Fotek se nezdařilo.", e);
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
                if (tempConvertedFile != null && tempConvertedFile.exists()) {
                    tempConvertedFile.delete();
                }
                if (tempPreparedFile != null && tempPreparedFile.exists()) {
                    tempPreparedFile.delete();
                }
            }
        });
    }

    // -------------------------------------------------------------------------
    // Native Android Background Foreground Service bridge & shared static helpers
    // -------------------------------------------------------------------------

    static boolean isFileSchemeUriStatic(String uriStr) {
        return isFileSchemeUri(uriStr);
    }

    static File resolveFileFromUriStatic(String uriStr) {
        return resolveFileFromUri(uriStr);
    }

    static boolean isRawFileNameStatic(String fileName) {
        return isRawFileName(fileName);
    }

    static String guessShareMimeTypeStatic(String fileName, String explicitMime) {
        return guessShareMimeType(fileName, explicitMime);
    }

    static String replaceExtensionWithJpgStatic(String fileName) {
        return replaceExtensionWithJpg(fileName);
    }

    static String getPersistedFsPathStatic(Context ctx, String folderId) {
        if (ctx == null || folderId == null || folderId.isEmpty()) return null;
        try {
            if (folderId.startsWith("shared-")) {
                SharedPreferences sharedPrefs = ctx.getSharedPreferences(PREFS_SHARED, Context.MODE_PRIVATE);
                String raw = sharedPrefs.getString(folderId, null);
                if (raw == null) return null;
                JSONObject obj = new JSONObject(raw);
                if (!obj.optBoolean("allResolvedToStorage", false)) return null;
                String path = obj.optString("folderPath", "");
                return path.isEmpty() ? null : path;
            }
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_FS, Context.MODE_PRIVATE);
            String raw = prefs.getString(folderId, null);
            if (raw == null) return null;
            JSONObject obj = new JSONObject(raw);
            String path = obj.optString("path", "");
            return path.isEmpty() ? null : path;
        } catch (Exception e) {
            return null;
        }
    }

    static Uri resolveTreeUriStatic(Context ctx, String folderId, String sampleUri) {
        if (ctx != null && folderId != null && !folderId.isEmpty()) {
            try {
                SharedPreferences prefs = ctx.getSharedPreferences(PREFS_SAF, Context.MODE_PRIVATE);
                String raw = prefs.getString(folderId, null);
                if (raw != null) {
                    JSONObject obj = new JSONObject(raw);
                    String uriStr = obj.optString("treeUri", "");
                    if (!uriStr.isEmpty()) {
                        return Uri.parse(uriStr);
                    }
                }
            } catch (Exception ignored) {
            }
        }
        if (sampleUri != null && !sampleUri.isEmpty()) {
            try {
                Uri first = Uri.parse(sampleUri);
                String treeDocId = DocumentsContract.getTreeDocumentId(first);
                if (treeDocId != null && first.getAuthority() != null) {
                    return DocumentsContract.buildTreeDocumentUri(first.getAuthority(), treeDocId);
                }
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    static String getPersistedSafDocIdStatic(Context ctx, String folderId, Uri treeUri) {
        if (ctx != null && folderId != null && !folderId.isEmpty()) {
            try {
                SharedPreferences prefs = ctx.getSharedPreferences(PREFS_SAF, Context.MODE_PRIVATE);
                String raw = prefs.getString(folderId, null);
                if (raw != null) {
                    JSONObject obj = new JSONObject(raw);
                    String stored = obj.optString("docId", "");
                    if (!stored.isEmpty()) return stored;
                }
            } catch (Exception ignored) {
            }
        }
        return DocumentsContract.getTreeDocumentId(treeUri);
    }

    static String findOrCreateSubfolderDocIdStatic(
        ContentResolver resolver,
        Uri treeUri,
        String parentDocId,
        String subfolderName
    ) throws Exception {
        String baseDocId = (parentDocId != null && !parentDocId.isEmpty())
            ? parentDocId
            : DocumentsContract.getTreeDocumentId(treeUri);
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, baseDocId);
        String[] proj = new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE
        };
        try (Cursor c = resolver.query(childrenUri, proj, null, null, null)) {
            if (c != null) {
                while (c.moveToNext()) {
                    String docId = c.isNull(0) ? "" : c.getString(0);
                    String name = c.isNull(1) ? "" : c.getString(1);
                    String mime = c.isNull(2) ? "" : c.getString(2);
                    if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)
                        && name != null
                        && name.trim().equalsIgnoreCase(subfolderName.trim())) {
                        return docId;
                    }
                }
            }
        } catch (Exception ignored) {
        }

        Uri baseDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, baseDocId);
        Uri createdUri = DocumentsContract.createDocument(
            resolver,
            baseDocUri,
            DocumentsContract.Document.MIME_TYPE_DIR,
            subfolderName
        );
        if (createdUri == null) {
            throw new IllegalStateException("Android nepovolil vytvořit podsložku " + subfolderName);
        }
        return DocumentsContract.getDocumentId(createdUri);
    }

    static Set<String> readChildFileNamesLowerStatic(ContentResolver resolver, Uri treeUri, String dirDocId) {
        Set<String> names = new HashSet<>();
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, dirDocId);
        String[] proj = new String[] {
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE
        };
        try (Cursor c = resolver.query(childrenUri, proj, null, null, null)) {
            if (c == null) return names;
            while (c.moveToNext()) {
                String name = c.isNull(0) ? "" : c.getString(0);
                String mime = c.isNull(1) ? "" : c.getString(1);
                if (!DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)
                    && name != null
                    && !name.trim().isEmpty()) {
                    names.add(name.trim().toLowerCase(Locale.ROOT));
                }
            }
        } catch (Exception ignored) {
        }
        return names;
    }

    static String[] queryNameAndMimeStatic(ContentResolver resolver, Uri fileUri) {
        String name = "photo.jpg";
        String mime = "application/octet-stream";
        String[] proj = new String[] {
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE
        };
        try (Cursor c = resolver.query(fileUri, proj, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                if (!c.isNull(0) && c.getString(0) != null) name = c.getString(0);
                if (!c.isNull(1) && c.getString(1) != null) mime = c.getString(1);
            }
        } catch (Exception ignored) {
        }
        return new String[] { name, mime };
    }

    static File convertRawFileToJpgWithExifStatic(
        Context ctx,
        File rawFile,
        String originalFileName,
        JSONObject exifHints
    ) throws Exception {
        File cacheDir = new File(ctx.getCacheDir(), "bg_raw_jpg_tmp");
        if (!cacheDir.exists()) cacheDir.mkdirs();
        String outJpgName = replaceExtensionWithJpg(originalFileName);
        String safeName = outJpgName.replaceAll("[^A-Za-z0-9._-]", "_");
        File outFile = new File(cacheDir, System.currentTimeMillis() + "_" + safeName);
        File tmpFile = new File(cacheDir, System.currentTimeMillis() + "_" + safeName + ".part");

        try {
            long fileSize = rawFile.length();
            int maxHead = (int) Math.min(16L * 1024L * 1024L, Math.max(0L, fileSize));
            byte[] headBytes = null;
            byte[] tailBytes = null;

            try (FileInputStream fis = new FileInputStream(rawFile);
                 FileChannel channel = fis.getChannel()) {
                ByteBuffer bb = ByteBuffer.allocate(maxHead);
                int total = 0;
                while (total < maxHead) {
                    int r = channel.read(bb);
                    if (r <= 0) break;
                    total += r;
                }
                headBytes = total == maxHead ? bb.array() : Arrays.copyOf(bb.array(), total);

                if (fileSize > total + 65536L) {
                    int tailRead = (int) Math.min(2L * 1024L * 1024L, fileSize - total);
                    ByteBuffer tailBb = ByteBuffer.allocate(tailRead);
                    channel.position(fileSize - tailRead);
                    int tTotal = 0;
                    while (tTotal < tailRead) {
                        int r = channel.read(tailBb);
                        if (r <= 0) break;
                        tTotal += r;
                    }
                    tailBytes = tTotal == tailRead ? tailBb.array() : Arrays.copyOf(tailBb.array(), tTotal);
                }
            }

            int rawOrientation = headBytes != null && headBytes.length >= 64
                ? detectRawContainerOrientation(headBytes, headBytes.length)
                : 1;

            byte[] sourceBuf = headBytes;
            int[] range = headBytes != null && headBytes.length >= 64
                ? findBestEmbeddedJpegRange(headBytes, headBytes.length)
                : null;
            if (range == null && tailBytes != null && tailBytes.length > 8192) {
                range = findBestEmbeddedJpegRange(tailBytes, tailBytes.length);
                if (range != null) sourceBuf = tailBytes;
            }

            if (range != null && sourceBuf != null) {
                try (FileOutputStream fos = new FileOutputStream(tmpFile)) {
                    fos.write(sourceBuf, range[0], range[1]);
                    fos.flush();
                }
            } else {
                Bitmap decoded = BitmapFactory.decodeFile(rawFile.getAbsolutePath());
                if (decoded == null) {
                    throw new Exception("Nepodařilo se převést RAW fotografii na JPG.");
                }
                try (FileOutputStream fos = new FileOutputStream(tmpFile)) {
                    decoded.compress(Bitmap.CompressFormat.JPEG, 94, fos);
                    fos.flush();
                } finally {
                    decoded.recycle();
                }
            }

            try {
                ExifInterface outExif = new ExifInterface(tmpFile.getAbsolutePath());
                try {
                    ExifInterface srcExif = new ExifInterface(rawFile.getAbsolutePath());
                    for (String tag : EXIF_TAGS_TO_COPY) {
                        String val = srcExif.getAttribute(tag);
                        if (val != null && !val.trim().isEmpty()) {
                            outExif.setAttribute(tag, val);
                        }
                    }
                } catch (Exception ignored) {
                }

                if (exifHints != null) {
                    String make = exifHints.optString("cameraMake", "");
                    if (!make.trim().isEmpty() && outExif.getAttribute(ExifInterface.TAG_MAKE) == null) {
                        outExif.setAttribute(ExifInterface.TAG_MAKE, make.trim());
                    }
                    String model = exifHints.optString("cameraModel", "");
                    if (!model.trim().isEmpty() && outExif.getAttribute(ExifInterface.TAG_MODEL) == null) {
                        outExif.setAttribute(ExifInterface.TAG_MODEL, model.trim());
                    }
                    String lens = exifHints.optString("lensModel", "");
                    if (!lens.trim().isEmpty() && outExif.getAttribute(ExifInterface.TAG_LENS_MODEL) == null) {
                        outExif.setAttribute(ExifInterface.TAG_LENS_MODEL, lens.trim());
                    }
                    String dto = normalizeExifDateTimeString(exifHints.optString("dateTimeOriginal", ""));
                    if (dto != null) {
                        if (outExif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL) == null) {
                            outExif.setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, dto);
                        }
                        if (outExif.getAttribute(ExifInterface.TAG_DATETIME) == null) {
                            outExif.setAttribute(ExifInterface.TAG_DATETIME, dto);
                        }
                    }
                    int iso = exifHints.optInt("iso", 0);
                    if (iso > 0 && outExif.getAttribute(ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY) == null) {
                        outExif.setAttribute(ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY, String.valueOf(iso));
                    }
                    double fNum = exifHints.optDouble("fNumber", 0.0);
                    if (fNum > 0.0 && outExif.getAttribute(ExifInterface.TAG_F_NUMBER) == null) {
                        outExif.setAttribute(ExifInterface.TAG_F_NUMBER, String.format(Locale.US, "%.2f", fNum));
                    }
                    double exp = exifHints.optDouble("exposureTime", 0.0);
                    if (exp > 0.0 && outExif.getAttribute(ExifInterface.TAG_EXPOSURE_TIME) == null) {
                        outExif.setAttribute(ExifInterface.TAG_EXPOSURE_TIME, String.format(Locale.US, "%.6f", exp));
                    }
                    double fl = exifHints.optDouble("focalLength", 0.0);
                    if (fl > 0.0 && outExif.getAttribute(ExifInterface.TAG_FOCAL_LENGTH) == null) {
                        long num = Math.round(fl * 100.0);
                        outExif.setAttribute(ExifInterface.TAG_FOCAL_LENGTH, num + "/100");
                    }
                    int hintOri = exifHints.optInt("orientation", 0);
                    if (rawOrientation <= 1 && hintOri >= 1 && hintOri <= 8) {
                        rawOrientation = hintOri;
                    }
                }

                int existingOri = outExif.getAttributeInt(
                    ExifInterface.TAG_ORIENTATION,
                    ExifInterface.ORIENTATION_UNDEFINED
                );
                if (existingOri <= 1 && rawOrientation > 1 && rawOrientation <= 8) {
                    outExif.setAttribute(ExifInterface.TAG_ORIENTATION, String.valueOf(rawOrientation));
                }
                outExif.saveAttributes();
            } catch (Exception ignored) {
            }

            if (outFile.exists()) outFile.delete();
            if (!tmpFile.renameTo(outFile)) outFile = tmpFile;
            return outFile;
        } catch (Exception e) {
            if (tmpFile.exists()) tmpFile.delete();
            throw e;
        }
    }

    @PluginMethod
    public void ensureNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        boolean granted = ContextCompat.checkSelfPermission(
            getContext(),
            "android.permission.POST_NOTIFICATIONS"
        ) == PackageManager.PERMISSION_GRANTED;
        if (granted) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("notifications", call, "handleNotificationPermissionResult");
    }

    @PermissionCallback
    private void handleNotificationPermissionResult(PluginCall call) {
        boolean granted = Build.VERSION.SDK_INT < 33
            || ContextCompat.checkSelfPermission(
                getContext(),
                "android.permission.POST_NOTIFICATIONS"
            ) == PackageManager.PERMISSION_GRANTED;
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void enqueueBackgroundJob(PluginCall call) {
        final JSObject jobObj = call.getObject("job");
        if (jobObj == null) {
            call.reject("Chybí definice úlohy na pozadí.");
            return;
        }
        bgControlExecutor.execute(() -> {
            try {
                JSONObject spec = new JSONObject(jobObj.toString());
                JSONObject created = SelectraBackgroundService.enqueueJob(getContext(), spec);
                JSObject ret = new JSObject();
                ret.put("job", new JSObject(created.toString()));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se spustit úlohu na pozadí: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void getBackgroundJobs(PluginCall call) {
        bgControlExecutor.execute(() -> {
            try {
                JSONArray jobs = SelectraBackgroundService.getPublicJobsSnapshot(getContext());
                JSObject ret = new JSObject();
                ret.put("jobs", toJsArray(jobs));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se načíst seznam procesů: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void cancelBackgroundJob(PluginCall call) {
        final String jobId = call.getString("jobId", "");
        if (jobId == null || jobId.trim().isEmpty()) {
            call.reject("Chybí ID úlohy.");
            return;
        }
        bgControlExecutor.execute(() -> {
            boolean ok = SelectraBackgroundService.cancelJob(getContext(), jobId.trim());
            JSObject ret = new JSObject();
            ret.put("cancelled", ok);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void retryBackgroundJob(PluginCall call) {
        final String jobId = call.getString("jobId", "");
        final String driveToken = call.getString("driveAccessToken", null);
        final String photosToken = call.getString("photosAccessToken", null);
        if (jobId == null || jobId.trim().isEmpty()) {
            call.reject("Chybí ID úlohy.");
            return;
        }
        bgControlExecutor.execute(() -> {
            boolean ok = SelectraBackgroundService.retryJob(getContext(), jobId.trim(), driveToken, photosToken);
            JSObject ret = new JSObject();
            ret.put("retried", ok);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void clearCompletedBackgroundJobs(PluginCall call) {
        bgControlExecutor.execute(() -> {
            try {
                JSONArray remaining = SelectraBackgroundService.clearCompletedJobs(getContext());
                JSObject ret = new JSObject();
                ret.put("jobs", toJsArray(remaining));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Nepodařilo se vymazat dokončené procesy: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void consumePendingOpenTab(PluginCall call) {
        String tab = pendingOpenTab;
        pendingOpenTab = null;
        JSObject ret = new JSObject();
        ret.put("tab", tab != null ? tab : JSObject.NULL);
        call.resolve(ret);
    }

    // =========================================================================
    // Incoming Android Share Intent (ACTION_SEND / ACTION_SEND_MULTIPLE -> Selectra)
    // =========================================================================

    private static boolean hasAllFilesPermissionStatic(Context context) {
        if (context == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager();
        }
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.READ_EXTERNAL_STORAGE
        ) == PackageManager.PERMISSION_GRANTED;
    }

    @SuppressWarnings("deprecation")
    private static Uri getParcelableUriExtraCompat(Intent intent, String key) {
        if (intent == null) return null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(key, Uri.class);
        }
        return intent.getParcelableExtra(key);
    }

    @SuppressWarnings("deprecation")
    private static ArrayList<Uri> getParcelableUriListExtraCompat(Intent intent, String key) {
        if (intent == null) return null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableArrayListExtra(key, Uri.class);
        }
        return intent.getParcelableArrayListExtra(key);
    }

    private static List<Uri> extractSharedUrisFromIntent(Intent intent) {
        LinkedHashMap<String, Uri> unique = new LinkedHashMap<>();
        if (intent == null) return new ArrayList<>();
        String action = intent.getAction();

        if (Intent.ACTION_SEND.equals(action)) {
            Uri single = getParcelableUriExtraCompat(intent, Intent.EXTRA_STREAM);
            if (single != null) {
                unique.put(single.toString(), single);
            }
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = getParcelableUriListExtraCompat(intent, Intent.EXTRA_STREAM);
            if (list != null) {
                for (Uri u : list) {
                    if (u != null) {
                        unique.put(u.toString(), u);
                    }
                }
            }
        }

        ClipData clip = intent.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                ClipData.Item item = clip.getItemAt(i);
                if (item != null && item.getUri() != null) {
                    Uri u = item.getUri();
                    unique.put(u.toString(), u);
                }
            }
        }

        return new ArrayList<>(unique.values());
    }

    private static final class SharedUriMeta {
        String displayName = "";
        String mimeType = "";
        long sizeBytes = 0L;
        String dataPath = "";
        String relativePath = "";
        long dateTakenMs = 0L;
        long dateModifiedSec = 0L;
    }

    private static SharedUriMeta querySharedUriMeta(ContentResolver resolver, Uri uri) {
        SharedUriMeta meta = new SharedUriMeta();
        if (resolver == null || uri == null) return meta;

        try {
            String t = resolver.getType(uri);
            if (t != null) meta.mimeType = t.trim();
        } catch (Exception ignored) {
        }

        boolean populated = false;
        String[] fullProj = new String[] {
            OpenableColumns.DISPLAY_NAME,
            OpenableColumns.SIZE,
            MediaStore.MediaColumns.MIME_TYPE,
            MediaStore.MediaColumns.DATA,
            MediaStore.MediaColumns.RELATIVE_PATH,
            MediaStore.Images.Media.DATE_TAKEN,
            MediaStore.MediaColumns.DATE_MODIFIED
        };
        try (Cursor c = resolver.query(uri, fullProj, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                populated = true;
                int idxName = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int idxSize = c.getColumnIndex(OpenableColumns.SIZE);
                int idxMime = c.getColumnIndex(MediaStore.MediaColumns.MIME_TYPE);
                int idxData = c.getColumnIndex(MediaStore.MediaColumns.DATA);
                int idxRel = c.getColumnIndex(MediaStore.MediaColumns.RELATIVE_PATH);
                int idxTaken = c.getColumnIndex(MediaStore.Images.Media.DATE_TAKEN);
                int idxMod = c.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED);

                if (idxName >= 0 && !c.isNull(idxName)) meta.displayName = c.getString(idxName);
                if (idxSize >= 0 && !c.isNull(idxSize)) meta.sizeBytes = c.getLong(idxSize);
                if (idxMime >= 0 && !c.isNull(idxMime) && meta.mimeType.isEmpty()) meta.mimeType = c.getString(idxMime);
                if (idxData >= 0 && !c.isNull(idxData)) meta.dataPath = c.getString(idxData);
                if (idxRel >= 0 && !c.isNull(idxRel)) meta.relativePath = c.getString(idxRel);
                if (idxTaken >= 0 && !c.isNull(idxTaken)) meta.dateTakenMs = c.getLong(idxTaken);
                if (idxMod >= 0 && !c.isNull(idxMod)) meta.dateModifiedSec = c.getLong(idxMod);
            }
        } catch (Exception ignored) {
        }

        if (!populated) {
            String[] basicProj = new String[] {
                OpenableColumns.DISPLAY_NAME,
                OpenableColumns.SIZE
            };
            try (Cursor c = resolver.query(uri, basicProj, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    int idxName = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int idxSize = c.getColumnIndex(OpenableColumns.SIZE);
                    if (idxName >= 0 && !c.isNull(idxName)) meta.displayName = c.getString(idxName);
                    if (idxSize >= 0 && !c.isNull(idxSize)) meta.sizeBytes = c.getLong(idxSize);
                }
            } catch (Exception ignored) {
            }
        }

        if (meta.displayName == null) meta.displayName = "";
        if (meta.mimeType == null) meta.mimeType = "";
        if (meta.dataPath == null) meta.dataPath = "";
        if (meta.relativePath == null) meta.relativePath = "";
        return meta;
    }

    private static boolean isReadableRealStorageFile(Context context, File candidate) {
        if (candidate == null || !candidate.exists() || !candidate.isFile() || !candidate.canRead()) {
            return false;
        }
        try {
            String canon = candidate.getCanonicalPath();
            File cacheDir = context.getCacheDir();
            if (cacheDir != null) {
                String cacheCanon = cacheDir.getCanonicalPath();
                if (canon.startsWith(cacheCanon + File.separator) || canon.equals(cacheCanon)) {
                    return false;
                }
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static File queryMediaStoreFileByUri(Context context, ContentResolver resolver, Uri mediaUri, SharedUriMeta outMeta) {
        if (mediaUri == null) return null;
        String[] proj = new String[] {
            MediaStore.MediaColumns.DATA,
            MediaStore.MediaColumns.RELATIVE_PATH,
            MediaStore.MediaColumns.DISPLAY_NAME,
            MediaStore.MediaColumns.SIZE,
            MediaStore.MediaColumns.MIME_TYPE,
            MediaStore.Images.Media.DATE_TAKEN,
            MediaStore.MediaColumns.DATE_MODIFIED
        };
        try (Cursor c = resolver.query(mediaUri, proj, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idxData = c.getColumnIndex(MediaStore.MediaColumns.DATA);
                int idxRel = c.getColumnIndex(MediaStore.MediaColumns.RELATIVE_PATH);
                int idxName = c.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME);
                int idxTaken = c.getColumnIndex(MediaStore.Images.Media.DATE_TAKEN);
                int idxMod = c.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED);
                int idxMime = c.getColumnIndex(MediaStore.MediaColumns.MIME_TYPE);

                if (outMeta != null) {
                    if (idxTaken >= 0 && !c.isNull(idxTaken) && outMeta.dateTakenMs <= 0) {
                        outMeta.dateTakenMs = c.getLong(idxTaken);
                    }
                    if (idxMod >= 0 && !c.isNull(idxMod) && outMeta.dateModifiedSec <= 0) {
                        outMeta.dateModifiedSec = c.getLong(idxMod);
                    }
                    if (idxMime >= 0 && !c.isNull(idxMime) && outMeta.mimeType.isEmpty()) {
                        outMeta.mimeType = c.getString(idxMime);
                    }
                    if (idxName >= 0 && !c.isNull(idxName) && outMeta.displayName.isEmpty()) {
                        outMeta.displayName = c.getString(idxName);
                    }
                }

                if (idxData >= 0 && !c.isNull(idxData)) {
                    String dp = c.getString(idxData);
                    if (dp != null && !dp.isEmpty()) {
                        File f = new File(dp);
                        if (isReadableRealStorageFile(context, f)) return f;
                    }
                }
                if (idxRel >= 0 && !c.isNull(idxRel) && idxName >= 0 && !c.isNull(idxName)) {
                    String rp = c.getString(idxRel);
                    String dn = c.getString(idxName);
                    if (rp != null && dn != null && !dn.isEmpty()) {
                        File f = new File(new File(Environment.getExternalStorageDirectory(), rp), dn);
                        if (isReadableRealStorageFile(context, f)) return f;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private static File tryResolveRealFileForSharedUri(
        Context context,
        ContentResolver resolver,
        Uri uri,
        SharedUriMeta meta,
        boolean hasAllFiles
    ) {
        if (uri == null) return null;
        String uriStr = uri.toString();

        // 1. Direct file:// URI
        if ("file".equalsIgnoreCase(uri.getScheme())) {
            File f = resolveFileFromUri(uriStr);
            if (isReadableRealStorageFile(context, f)) return f;
        }

        if (!hasAllFiles) {
            return null;
        }

        // 2. MediaStore _data column directly on the shared URI
        if (!meta.dataPath.isEmpty()) {
            File f = new File(meta.dataPath);
            if (isReadableRealStorageFile(context, f)) return f;
        }

        // 3. MediaStore relative_path + display_name
        if (!meta.relativePath.isEmpty() && !meta.displayName.isEmpty()) {
            File f = new File(new File(Environment.getExternalStorageDirectory(), meta.relativePath), meta.displayName);
            if (isReadableRealStorageFile(context, f)) return f;
        }

        // 4. DocumentsProvider URIs (externalstorage & media documents)
        try {
            if (DocumentsContract.isDocumentUri(context, uri)) {
                String authority = uri.getAuthority();
                String docId = DocumentsContract.getDocumentId(uri);
                if ("com.android.externalstorage.documents".equals(authority) && docId != null) {
                    int colon = docId.indexOf(':');
                    if (colon > 0) {
                        String vol = docId.substring(0, colon);
                        String rel = docId.substring(colon + 1);
                        File base = "primary".equalsIgnoreCase(vol)
                            ? Environment.getExternalStorageDirectory()
                            : new File("/storage", vol);
                        File f = new File(base, rel);
                        if (isReadableRealStorageFile(context, f)) return f;
                    }
                } else if ("com.android.providers.media.documents".equals(authority) && docId != null) {
                    int colon = docId.indexOf(':');
                    if (colon > 0) {
                        String type = docId.substring(0, colon);
                        String idStr = docId.substring(colon + 1);
                        if ("image".equalsIgnoreCase(type) || "document".equalsIgnoreCase(type)) {
                            Uri mediaUri = Uri.withAppendedPath(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, idStr);
                            File f = queryMediaStoreFileByUri(context, resolver, mediaUri, meta);
                            if (f != null) return f;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        }

        // 5. Embedded content://media/... URI inside Google Photos or Gallery provider URIs
        try {
            String decoded = Uri.decode(uriStr);
            if (decoded == null) decoded = uriStr;
            int mediaIdx = decoded.indexOf("content://media/");
            if (mediaIdx > 0) {
                int endIdx = decoded.indexOf("/ORIGINAL", mediaIdx);
                if (endIdx < 0) endIdx = decoded.indexOf("/ACTUAL", mediaIdx);
                if (endIdx < 0) endIdx = decoded.indexOf('?', mediaIdx);
                String embedded = endIdx > mediaIdx ? decoded.substring(mediaIdx, endIdx) : decoded.substring(mediaIdx);
                File f = queryMediaStoreFileByUri(context, resolver, Uri.parse(embedded), meta);
                if (f != null) return f;
            }

            // 6. Embedded /storage/... path inside OEM FileProvider URIs (Samsung / Xiaomi / Files)
            int storageIdx = decoded.indexOf("/storage/");
            if (storageIdx >= 0) {
                String tail = decoded.substring(storageIdx);
                int qIdx = tail.indexOf('?');
                if (qIdx > 0) tail = tail.substring(0, qIdx);
                File f = new File(tail);
                if (isReadableRealStorageFile(context, f)) return f;
            }
        } catch (Exception ignored) {
        }

        // 7. Exact unique MediaStore lookup by DISPLAY_NAME + SIZE (resolves opaque OEM FileProviders)
        if (!meta.displayName.isEmpty() && meta.sizeBytes > 0L) {
            String[] proj = new String[] {
                MediaStore.MediaColumns.DATA,
                MediaStore.MediaColumns.RELATIVE_PATH,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.Images.Media.DATE_TAKEN,
                MediaStore.MediaColumns.DATE_MODIFIED
            };
            String sel = MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.SIZE + "=?";
            String[] args = new String[] { meta.displayName, String.valueOf(meta.sizeBytes) };
            try (Cursor c = resolver.query(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, proj, sel, args, null)) {
                if (c != null && c.getCount() == 1 && c.moveToFirst()) {
                    int idxData = c.getColumnIndex(MediaStore.MediaColumns.DATA);
                    int idxRel = c.getColumnIndex(MediaStore.MediaColumns.RELATIVE_PATH);
                    int idxTaken = c.getColumnIndex(MediaStore.Images.Media.DATE_TAKEN);
                    int idxMod = c.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED);
                    if (idxTaken >= 0 && !c.isNull(idxTaken) && meta.dateTakenMs <= 0) {
                        meta.dateTakenMs = c.getLong(idxTaken);
                    }
                    if (idxMod >= 0 && !c.isNull(idxMod) && meta.dateModifiedSec <= 0) {
                        meta.dateModifiedSec = c.getLong(idxMod);
                    }
                    if (idxData >= 0 && !c.isNull(idxData)) {
                        String dp = c.getString(idxData);
                        if (dp != null && !dp.isEmpty()) {
                            File f = new File(dp);
                            if (isReadableRealStorageFile(context, f)) return f;
                        }
                    }
                    if (idxRel >= 0 && !c.isNull(idxRel)) {
                        String rp = c.getString(idxRel);
                        if (rp != null && !rp.isEmpty()) {
                            File f = new File(new File(Environment.getExternalStorageDirectory(), rp), meta.displayName);
                            if (isReadableRealStorageFile(context, f)) return f;
                        }
                    }
                }
            } catch (Exception ignored) {
            }
        }

        return null;
    }

    private static String inferExtensionFromMime(String mimeType) {
        if (mimeType == null || mimeType.trim().isEmpty()) return "jpg";
        String lower = mimeType.trim().toLowerCase(Locale.ROOT);
        if (lower.contains("jpeg") || lower.contains("jpg")) return "jpg";
        if (lower.contains("png")) return "png";
        if (lower.contains("webp")) return "webp";
        if (lower.contains("heic")) return "heic";
        if (lower.contains("heif")) return "heif";
        if (lower.contains("avif")) return "avif";
        if (lower.contains("dng")) return "dng";
        if (lower.contains("cr3")) return "cr3";
        if (lower.contains("cr2")) return "cr2";
        if (lower.contains("nef")) return "nef";
        if (lower.contains("arw")) return "arw";
        if (lower.contains("tiff") || lower.contains("tif")) return "tif";
        if (lower.contains("gif")) return "gif";
        if (lower.contains("bmp")) return "bmp";
        String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(lower);
        if (ext != null && !ext.trim().isEmpty()) return ext.trim().toLowerCase(Locale.ROOT);
        return "jpg";
    }

    private static String sanitizeSharedFileName(String rawName, String mimeType, int index) {
        String base = rawName != null ? rawName.trim() : "";
        int slash = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
        if (slash >= 0 && slash + 1 < base.length()) {
            base = base.substring(slash + 1);
        }
        base = base.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1F]", "_").trim();
        if (base.isEmpty() || base.startsWith(".")) {
            base = "shared_photo_" + (index + 1);
        }
        String ext = getExtensionLower(base);
        if (ext.isEmpty() || !SUPPORTED_EXTS.contains(ext)) {
            String inferred = inferExtensionFromMime(mimeType);
            base = base + "." + inferred;
        }
        return base;
    }

    private static void deleteRecursiveQuietly(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursiveQuietly(child);
                }
            }
        }
        try {
            target.delete();
        } catch (Exception ignored) {
        }
    }

    private static void persistSharedSession(Context context, JSONObject session) {
        try {
            String folderId = session.optString("folderId", "");
            if (folderId.isEmpty()) return;
            SharedPreferences prefs = context.getSharedPreferences(PREFS_SHARED, Context.MODE_PRIVATE);
            prefs.edit().putString(folderId, session.toString()).apply();

            // Prune oldest shared sessions beyond MAX_PERSISTED_SHARED_SESSIONS
            Map<String, ?> all = prefs.getAll();
            List<JSONObject> entries = new ArrayList<>();
            for (Map.Entry<String, ?> e : all.entrySet()) {
                if (!(e.getValue() instanceof String)) continue;
                try {
                    entries.add(new JSONObject((String) e.getValue()));
                } catch (Exception ignored) {
                }
            }
            Collections.sort(entries, (a, b) -> Long.compare(
                b.optLong("updatedAtMs", 0L),
                a.optLong("updatedAtMs", 0L)
            ));
            Set<String> keepIds = new HashSet<>();
            SharedPreferences.Editor ed = prefs.edit();
            for (int i = 0; i < entries.size(); i++) {
                String id = entries.get(i).optString("folderId", "");
                if (i < MAX_PERSISTED_SHARED_SESSIONS) {
                    keepIds.add(id);
                } else if (!id.isEmpty()) {
                    ed.remove(id);
                }
            }
            ed.apply();

            // Clean up any stale staged cache directories not in keepIds
            File cacheRoot = new File(context.getCacheDir(), SHARED_CACHE_ROOT_DIR);
            File[] dirs = cacheRoot.listFiles();
            if (dirs != null) {
                for (File d : dirs) {
                    if (d != null && d.isDirectory() && !keepIds.contains(d.getName())) {
                        deleteRecursiveQuietly(d);
                    }
                }
            }
        } catch (Exception ignored) {
        }
    }

    private static void forgetPersistedSharedSession(Context context, String folderId) {
        if (context == null || folderId == null || folderId.isEmpty()) return;
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_SHARED, Context.MODE_PRIVATE);
            prefs.edit().remove(folderId).apply();
        } catch (Exception ignored) {
        }
        try {
            File stageDir = SelectraHelpers.resolveSafeChild(
                new File(context.getCacheDir(), SHARED_CACHE_ROOT_DIR),
                folderId
            );
            if (stageDir != null) {
                deleteRecursiveQuietly(stageDir);
            }
        } catch (Exception ignored) {
        }
    }

    private static JSONObject reopenPersistedSharedSession(Context context, String folderId) {
        if (context == null || folderId == null || folderId.isEmpty()) return null;
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_SHARED, Context.MODE_PRIVATE);
            String raw = prefs.getString(folderId, null);
            if (raw == null || raw.isEmpty()) return null;
            JSONObject stored = new JSONObject(raw);
            JSONArray storedFiles = stored.optJSONArray("files");
            if (storedFiles == null || storedFiles.length() == 0) return null;

            JSONArray liveFiles = new JSONArray();
            for (int i = 0; i < storedFiles.length(); i++) {
                JSONObject item = storedFiles.optJSONObject(i);
                if (item == null) continue;
                String uriStr = item.optString("uri", "");
                File f = resolveFileFromUri(uriStr);
                if (f == null || !f.exists() || !f.isFile() || !f.canRead()) {
                    continue;
                }
                JSONObject fresh = new JSONObject(item.toString());
                fresh.put("sizeBytes", f.length());
                if (fresh.optLong("lastModifiedMs", 0L) <= 0L) {
                    fresh.put("lastModifiedMs", f.lastModified());
                }
                liveFiles.put(fresh);
            }
            if (liveFiles.length() == 0) return null;
            stored.put("files", liveFiles);
            stored.put("updatedAtMs", System.currentTimeMillis());
            prefs.edit().putString(folderId, stored.toString()).apply();
            return stored;
        } catch (Exception e) {
            return null;
        }
    }

    public static boolean handleIncomingShareIntent(Context context, Intent intent, Bridge bridge) {
        if (context == null || intent == null) return false;
        final List<Uri> sharedUris = extractSharedUrisFromIntent(intent);
        if (sharedUris.isEmpty()) return false;

        final Context appCtx = context.getApplicationContext();
        final ContentResolver resolver = context.getContentResolver();
        final long mySeq = SHARE_SESSION_SEQ.incrementAndGet();

        if (bridge != null) {
            try {
                bridge.triggerWindowJSEvent("selectraSharedMediaLoading");
            } catch (Exception ignored) {
            }
        }

        Future<?> future = SHARE_INGEST_EXECUTOR.submit(() -> {
            try {
                boolean hasAllFiles = hasAllFilesPermissionStatic(appCtx);
                String sessionId = "shared-" + Long.toString(System.currentTimeMillis(), 36) + "-" + Long.toString(mySeq, 36);
                File stageDir = new File(new File(appCtx.getCacheDir(), SHARED_CACHE_ROOT_DIR), sessionId);

                JSONArray filesArr = new JSONArray();
                boolean allResolvedToStorage = true;
                boolean hasStagedCopies = false;
                String commonParentPath = null;
                String commonParentName = null;
                boolean hasSingleCommonParent = true;
                Set<String> usedStageNamesLower = new HashSet<>();
                byte[] copyBuf = new byte[65536];
                long totalStagedBytes = 0L;
                int maxCount = Math.min(sharedUris.size(), MAX_SHARED_URIS);

                for (int i = 0; i < maxCount; i++) {
                    Uri uri = sharedUris.get(i);
                    if (uri == null) continue;
                    try {
                        SharedUriMeta meta = querySharedUriMeta(resolver, uri);
                        File realFile = tryResolveRealFileForSharedUri(appCtx, resolver, uri, meta, hasAllFiles);

                        if (realFile != null) {
                            String name = realFile.getName();
                            String mime = !meta.mimeType.isEmpty() ? meta.mimeType : guessMimeTypeForFileName(name);
                            if (!isSupportedPhotoEntry(name, mime)) {
                                continue;
                            }
                            String canonicalFilePath;
                            try {
                                canonicalFilePath = realFile.getCanonicalPath();
                            } catch (Exception e) {
                                canonicalFilePath = realFile.getAbsolutePath();
                            }
                            File parent = realFile.getParentFile();
                            if (parent != null) {
                                String parentCanon;
                                try {
                                    parentCanon = parent.getCanonicalPath();
                                } catch (Exception e) {
                                    parentCanon = parent.getAbsolutePath();
                                }
                                if (commonParentPath == null) {
                                    commonParentPath = parentCanon;
                                    commonParentName = parent.getName();
                                } else if (!commonParentPath.equals(parentCanon)) {
                                    hasSingleCommonParent = false;
                                }
                            } else {
                                hasSingleCommonParent = false;
                            }

                            long tsMs = meta.dateTakenMs > 0L
                                ? meta.dateTakenMs
                                : (realFile.lastModified() > 0L ? realFile.lastModified() : System.currentTimeMillis());

                            JSONObject item = new JSONObject();
                            item.put("id", "shared:" + sessionId + ":" + Integer.toUnsignedString(canonicalFilePath.hashCode(), 36) + ":" + i);
                            item.put("uri", Uri.fromFile(realFile).toString());
                            item.put("name", name);
                            item.put("relativePath", name);
                            item.put("mimeType", mime);
                            item.put("sizeBytes", realFile.length());
                            item.put("lastModifiedMs", tsMs);
                            filesArr.put(item);
                            continue;
                        }

                        // Fallback: stage content:// stream into dedicated app cache session directory
                        if (totalStagedBytes >= MAX_SHARED_STAGE_BYTES) {
                            Log.w(TAG, "Incoming share staging byte limit reached, skipping remaining copies.");
                            continue;
                        }
                        String mime = meta.mimeType;
                        if (mime.toLowerCase(Locale.ROOT).startsWith("video/")) {
                            continue;
                        }
                        String safeName = sanitizeSharedFileName(meta.displayName, mime, i);
                        if (mime.isEmpty()) {
                            mime = guessMimeTypeForFileName(safeName);
                        }
                        if (!isSupportedPhotoEntry(safeName, mime)) {
                            continue;
                        }

                        if (!stageDir.exists()) {
                            stageDir.mkdirs();
                        }
                        String finalName = safeName;
                        if (usedStageNamesLower.contains(finalName.toLowerCase(Locale.ROOT))) {
                            int dot = safeName.lastIndexOf('.');
                            String stem = dot > 0 ? safeName.substring(0, dot) : safeName;
                            String ext = dot > 0 ? safeName.substring(dot) : "";
                            int suffix = 2;
                            while (usedStageNamesLower.contains((stem + "_" + suffix + ext).toLowerCase(Locale.ROOT)) && suffix < 1000) {
                                suffix++;
                            }
                            finalName = stem + "_" + suffix + ext;
                        }
                        usedStageNamesLower.add(finalName.toLowerCase(Locale.ROOT));

                        File stagedFile = new File(stageDir, finalName);
                        boolean copied = false;
                        long copiedBytes = 0L;
                        try (InputStream in = resolver.openInputStream(uri);
                             OutputStream out = new FileOutputStream(stagedFile)) {
                            if (in == null) continue;
                            int read;
                            while ((read = in.read(copyBuf)) != -1) {
                                if (totalStagedBytes + copiedBytes + read > MAX_SHARED_STAGE_BYTES) {
                                    copiedBytes = -1L;
                                    break;
                                }
                                out.write(copyBuf, 0, read);
                                copiedBytes += read;
                            }
                            if (copiedBytes > 0L) {
                                out.flush();
                                copied = stagedFile.length() > 0L;
                                totalStagedBytes += copiedBytes;
                            }
                        } catch (Exception copyEx) {
                            copied = false;
                        }

                        if (!copied) {
                            if (stagedFile.exists()) stagedFile.delete();
                            continue;
                        }

                        long tsMs = meta.dateTakenMs > 0L
                            ? meta.dateTakenMs
                            : (meta.dateModifiedSec > 0L ? meta.dateModifiedSec * 1000L : System.currentTimeMillis());
                        try {
                            stagedFile.setLastModified(tsMs);
                        } catch (Exception ignored) {
                        }

                        allResolvedToStorage = false;
                        hasStagedCopies = true;
                        hasSingleCommonParent = false;

                        JSONObject item = new JSONObject();
                        item.put("id", "shared:" + sessionId + ":s" + i + ":" + Integer.toUnsignedString(finalName.hashCode(), 36));
                        item.put("uri", Uri.fromFile(stagedFile).toString());
                        item.put("name", finalName);
                        item.put("relativePath", finalName);
                        item.put("mimeType", mime);
                        item.put("sizeBytes", stagedFile.length());
                        item.put("lastModifiedMs", tsMs);
                        filesArr.put(item);
                    } catch (Exception ignored) {
                    }
                }

                if (filesArr.length() == 0) {
                    deleteRecursiveQuietly(stageDir);
                    if (bridge != null) {
                        try {
                            bridge.triggerWindowJSEvent("selectraSharedMediaEmpty");
                        } catch (Exception ignored) {
                        }
                    }
                    return;
                }

                JSONObject sessionObj = new JSONObject();
                sessionObj.put("folderId", sessionId);
                String folderName = (allResolvedToStorage && hasSingleCommonParent && commonParentName != null && !commonParentName.trim().isEmpty())
                    ? ("Sdílené · " + commonParentName.trim())
                    : ("Sdílené fotky (" + filesArr.length() + ")");
                sessionObj.put("folderName", folderName);
                if (allResolvedToStorage && hasSingleCommonParent && commonParentName != null && !commonParentName.trim().isEmpty()) {
                    sessionObj.put("sourceFolderName", commonParentName.trim());
                }
                if (allResolvedToStorage && hasSingleCommonParent && commonParentPath != null && !commonParentPath.isEmpty()) {
                    sessionObj.put("folderPath", commonParentPath);
                }
                sessionObj.put("isSharedSession", true);
                sessionObj.put("allResolvedToStorage", allResolvedToStorage);
                sessionObj.put("hasStagedCopies", hasStagedCopies);
                sessionObj.put("sharedCount", filesArr.length());
                sessionObj.put("updatedAtMs", System.currentTimeMillis());
                sessionObj.put("files", filesArr);

                persistSharedSession(appCtx, sessionObj);

                synchronized (SHARED_SESSION_LOCK) {
                    if (SHARE_SESSION_SEQ.get() == mySeq) {
                        pendingSharedSessionJson = sessionObj;
                    }
                }

                if (bridge != null) {
                    try {
                        bridge.triggerWindowJSEvent("selectraSharedMedia");
                    } catch (Exception ignored) {
                    }
                }
            } catch (Exception ignored) {
                if (bridge != null) {
                    try {
                        bridge.triggerWindowJSEvent("selectraSharedMediaEmpty");
                    } catch (Exception ignored2) {
                    }
                }
            }
        });

        synchronized (SHARED_SESSION_LOCK) {
            pendingSharedIngestFuture = future;
        }
        return true;
    }

    @PluginMethod
    public void consumePendingSharedSession(PluginCall call) {
        ioExecutor.execute(() -> {
            Future<?> inFlight;
            synchronized (SHARED_SESSION_LOCK) {
                inFlight = pendingSharedIngestFuture;
            }
            if (inFlight != null && !inFlight.isDone()) {
                try {
                    inFlight.get(20, TimeUnit.SECONDS);
                } catch (Exception ignored) {
                }
            }
            JSONObject session;
            synchronized (SHARED_SESSION_LOCK) {
                session = pendingSharedSessionJson;
                pendingSharedSessionJson = null;
            }
            JSObject ret = new JSObject();
            if (session != null) {
                try {
                    ret.put("session", new JSObject(session.toString()));
                } catch (Exception e) {
                    ret.put("session", JSObject.NULL);
                }
            } else {
                ret.put("session", JSObject.NULL);
            }
            call.resolve(ret);
        });
    }
}
