package com.selectra.app;

import android.accounts.Account;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.provider.DocumentsContract;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import com.google.android.gms.auth.GoogleAuthUtil;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * True native Android Foreground Service (foregroundServiceType="dataSync") that executes
 * Selectra background jobs (Google Photos upload with RAW->JPG EXIF conversion, Local/SAF
 * delete/trash/copy/move, Google Drive delete/trash/copy/move) even when the app is
 * minimized or swiped away. Includes persistent JSON queue, automatic Wi-Fi + mobile data
 * network recovery, exponential backoff retry, silent Google OAuth token refresh, live
 * ongoing progress notifications, and completion/error notifications with Retry/Cancel actions.
 */
public class SelectraBackgroundService extends Service {

    private static final String TAG = "SelectraBgService";

    public static final String ACTION_START_QUEUE = "com.selectra.app.action.START_BG_QUEUE";
    public static final String ACTION_CANCEL_JOB = "com.selectra.app.action.CANCEL_BG_JOB";
    public static final String ACTION_RETRY_JOB = "com.selectra.app.action.RETRY_BG_JOB";
    public static final String EXTRA_JOB_ID = "selectra_job_id";
    public static final String EXTRA_OPEN_TAB = "selectra_open_tab";
    public static final String TAB_MENU_PROCESSES = "menu_processes";

    private static final String CHANNEL_PROGRESS_ID = "selectra_bg_progress";
    private static final String CHANNEL_RESULT_ID = "selectra_bg_results";
    private static final int NOTIFICATION_ID_PROGRESS = 42001;
    private static final int NOTIFICATION_ID_RESULT_BASE = 43000;

    private static final String JOBS_FILE_NAME = "selectra_bg_jobs_v1.json";
    private static final int MAX_HISTORY_JOBS = 25;
    private static final int MAX_RETRY_ATTEMPTS = 5;
    private static final long[] RETRY_BACKOFF_MS = new long[] { 2000L, 5000L, 12000L, 30000L, 60000L };

    private static final String DRIVE_OAUTH_SCOPE = "oauth2:https://www.googleapis.com/auth/drive";
    private static final String PHOTOS_OAUTH_SCOPE =
        "oauth2:https://www.googleapis.com/auth/photoslibrary.appendonly https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata";

    private static final int MAX_CONCURRENT_JOBS = 1;
    private static final Object STORE_LOCK = new Object();
    private static JSONArray cachedJobs = null;
    private static final Set<String> CANCELLED_JOB_IDS = ConcurrentHashMap.newKeySet();
    private static final Set<String> RUNNING_JOB_IDS = ConcurrentHashMap.newKeySet();
    private static final ConcurrentHashMap<String, String> RUNTIME_TOKENS = new ConcurrentHashMap<>();
    private static final AtomicLong TEMP_FILE_SEQ = new AtomicLong(0L);

    public interface StateListener {
        void onJobsUpdated(JSONArray jobsSnapshot, @Nullable JSONObject meta);
    }

    private static volatile StateListener stateListener = null;
    private static volatile SelectraBackgroundService activeInstance = null;

    private final ExecutorService workerExecutor = Executors.newFixedThreadPool(MAX_CONCURRENT_JOBS);
    private final AtomicInteger activeWorkerCount = new AtomicInteger(0);
    private final Object queueDrainLock = new Object();
    private final Object wakeLockSync = new Object();
    private final AtomicLong lastNotificationUpdateMs = new AtomicLong(0L);
    private volatile boolean serviceDestroyed = false;
    private volatile int latestStartId = -1;
    private PowerManager.WakeLock wakeLock = null;

    public static void setStateListener(@Nullable StateListener listener) {
        stateListener = listener;
    }

    public static void clearRuntimeTokens() {
        RUNTIME_TOKENS.clear();
    }

    private static String tokenRuntimeKey(@Nullable String accountEmail, String cacheKey) {
        if (accountEmail != null) {
            String trimmed = accountEmail.trim().toLowerCase(Locale.ROOT);
            if (!trimmed.isEmpty() && !"null".equals(trimmed) && !"undefined".equals(trimmed)) {
                return trimmed + ":" + cacheKey;
            }
        }
        return cacheKey;
    }

    private static String optCleanString(@Nullable JSONObject obj, String key, String fallback) {
        if (obj == null || !obj.has(key) || obj.isNull(key)) {
            return fallback;
        }
        String v = obj.optString(key, fallback);
        if (v == null) return fallback;
        String trimmed = v.trim();
        if (trimmed.isEmpty() || "null".equalsIgnoreCase(trimmed) || "undefined".equalsIgnoreCase(trimmed)) {
            return fallback;
        }
        return v;
    }

    private static boolean isValidLocalUri(@Nullable String uriStr) {
        if (uriStr == null) return false;
        String trimmed = uriStr.trim();
        if (trimmed.isEmpty() || "null".equalsIgnoreCase(trimmed)) return false;
        return trimmed.startsWith("file://")
            || trimmed.startsWith("/")
            || trimmed.startsWith("content://");
    }

    private static boolean isRedirectStatus(int status) {
        return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
    }

    private static boolean isAuthRedirectLocation(@Nullable String location) {
        if (location == null || location.trim().isEmpty()) return true;
        String lower = location.toLowerCase(Locale.ROOT);
        return lower.contains("accounts.google.")
            || lower.contains("servicelogin")
            || lower.contains("/signin")
            || lower.contains("oauth2/auth");
    }

    private static boolean isTrustedGoogleHost(@Nullable String urlStr) {
        if (urlStr == null) return false;
        try {
            URL u = URI.create(urlStr).toURL();
            if (!"https".equalsIgnoreCase(u.getProtocol())) return false;
            String host = u.getHost() != null ? u.getHost().toLowerCase(Locale.ROOT) : "";
            return host.endsWith(".googleapis.com")
                || host.endsWith(".google.com")
                || host.endsWith(".googleusercontent.com");
        } catch (Exception e) {
            return false;
        }
    }

    public static void cacheRuntimeTokens(@Nullable String driveToken, @Nullable String photosToken) {
        cacheRuntimeTokens(null, driveToken, photosToken);
    }

    public static void cacheRuntimeTokens(@Nullable String accountEmail, @Nullable String driveToken, @Nullable String photosToken) {
        if (driveToken != null) {
            String t = driveToken.trim();
            if (!t.isEmpty() && !"null".equalsIgnoreCase(t) && !"undefined".equalsIgnoreCase(t)) {
                RUNTIME_TOKENS.put(tokenRuntimeKey(accountEmail, "drive"), t);
                RUNTIME_TOKENS.put("drive", t);
            }
        }
        if (photosToken != null) {
            String t = photosToken.trim();
            if (!t.isEmpty() && !"null".equalsIgnoreCase(t) && !"undefined".equalsIgnoreCase(t)) {
                RUNTIME_TOKENS.put(tokenRuntimeKey(accountEmail, "photos"), t);
                RUNTIME_TOKENS.put("photos", t);
            }
        }
    }

    public static void startQueueService(Context context) {
        if (context == null) return;
        Context appCtx = context.getApplicationContext();
        Intent intent = new Intent(appCtx, SelectraBackgroundService.class);
        intent.setAction(ACTION_START_QUEUE);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                appCtx.startForegroundService(intent);
            } else {
                appCtx.startService(intent);
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to start foreground service: " + e.getMessage(), e);
        }
    }

    public static JSONObject enqueueJob(Context context, JSONObject jobSpec) throws Exception {
        Context appCtx = context.getApplicationContext();
        String jobId = optCleanString(jobSpec, "id", "");
        if (jobId.isEmpty()) {
            jobId = "bg-" + System.currentTimeMillis() + "-" + Integer.toHexString((int) (Math.random() * 0xFFFF));
            jobSpec.put("id", jobId);
        }

        // Cache transient tokens in memory only, never persist them to disk
        String driveToken = optCleanString(jobSpec, "driveAccessToken", "");
        String photosToken = optCleanString(jobSpec, "photosAccessToken", "");
        cacheRuntimeTokens(driveToken, photosToken);
        jobSpec.remove("driveAccessToken");
        jobSpec.remove("photosAccessToken");

        JSONArray items = jobSpec.optJSONArray("items");
        int total = items != null ? items.length() : 0;
        if (items != null) {
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item != null && optCleanString(item, "status", "").isEmpty()) {
                    item.put("status", "pending");
                }
            }
        }

        jobSpec.put("status", "queued");
        jobSpec.put("statusDetail", "");
        jobSpec.put("done", 0);
        jobSpec.put("total", total);
        jobSpec.put("succeededCount", 0);
        jobSpec.put("failedCount", 0);
        if (!jobSpec.has("skippedCount")) {
            jobSpec.put("skippedCount", 0);
        }
        jobSpec.put("createdAtMs", System.currentTimeMillis());
        jobSpec.put("completedAtMs", 0L);
        jobSpec.put("summaryMessage", "");
        jobSpec.put("processedIds", new JSONArray());

        CANCELLED_JOB_IDS.remove(jobId);

        JSONArray snapshot;
        synchronized (STORE_LOCK) {
            JSONArray jobs = readJobsLocked(appCtx);
            jobs.put(jobSpec);
            trimHistoryLocked(jobs);
            writeJobsLocked(appCtx, jobs);
            snapshot = buildPublicJobsSnapshot(jobs);
        }

        notifyStateListener(snapshot, null);
        startQueueService(appCtx);
        SelectraBackgroundService runningSvc = activeInstance;
        if (runningSvc != null && !runningSvc.serviceDestroyed) {
            runningSvc.refreshAggregateNotification(null, 0, true);
            runningSvc.scheduleQueueDrain();
        }
        return buildPublicJobView(jobSpec);
    }

    public static JSONArray getPublicJobsSnapshot(Context context) {
        Context appCtx = context.getApplicationContext();
        synchronized (STORE_LOCK) {
            JSONArray jobs = readJobsLocked(appCtx);
            return buildPublicJobsSnapshot(jobs);
        }
    }

    public static boolean cancelJob(Context context, String jobId) {
        if (jobId == null || jobId.trim().isEmpty()) return false;
        Context appCtx = context.getApplicationContext();
        CANCELLED_JOB_IDS.add(jobId);
        boolean found = false;
        JSONArray snapshot;
        synchronized (STORE_LOCK) {
            JSONArray jobs = readJobsLocked(appCtx);
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject job = jobs.optJSONObject(i);
                if (job != null && jobId.equals(job.optString("id", ""))) {
                    found = true;
                    String st = job.optString("status", "");
                    if (!isTerminalStatus(st)) {
                        try {
                            boolean isEn = "en".equalsIgnoreCase(job.optString("lang", "cs"));
                            job.put("status", "cancelled");
                            job.put("statusDetail", "");
                            job.put("completedAtMs", System.currentTimeMillis());
                            job.put("summaryMessage", isEn ? "Cancelled by user." : "Zrušeno uživatelem.");
                        } catch (Exception ignored) {
                        }
                    }
                    break;
                }
            }
            writeJobsLocked(appCtx, jobs);
            snapshot = buildPublicJobsSnapshot(jobs);
        }
        notifyStateListener(snapshot, null);
        SelectraBackgroundService runningSvc = activeInstance;
        if (runningSvc != null && !runningSvc.serviceDestroyed) {
            runningSvc.refreshAggregateNotification(null, 0, true);
        }
        return found;
    }

    public static boolean retryJob(Context context, String jobId, @Nullable String driveToken, @Nullable String photosToken) {
        if (jobId == null || jobId.trim().isEmpty()) return false;
        Context appCtx = context.getApplicationContext();
        cacheRuntimeTokens(driveToken, photosToken);
        CANCELLED_JOB_IDS.remove(jobId);

        boolean requeued = false;
        JSONArray snapshot;
        synchronized (STORE_LOCK) {
            JSONArray jobs = readJobsLocked(appCtx);
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject job = jobs.optJSONObject(i);
                if (job != null && jobId.equals(job.optString("id", ""))) {
                    JSONArray items = job.optJSONArray("items");
                    int resetCount = 0;
                    int alreadyDone = 0;
                    if (items != null) {
                        for (int j = 0; j < items.length(); j++) {
                            JSONObject item = items.optJSONObject(j);
                            if (item == null) continue;
                            String itemSt = item.optString("status", "pending");
                            if ("done".equals(itemSt) || "skipped".equals(itemSt)) {
                                alreadyDone++;
                            } else {
                                try {
                                    item.put("status", "pending");
                                    item.put("error", "");
                                    resetCount++;
                                } catch (Exception ignored) {
                                }
                            }
                        }
                    }
                    if (resetCount > 0) {
                        try {
                            job.put("status", "queued");
                            job.put("statusDetail", "");
                            job.put("done", alreadyDone);
                            job.put("failedCount", 0);
                            job.put("completedAtMs", 0L);
                            job.put("summaryMessage", "");
                            requeued = true;
                        } catch (Exception ignored) {
                        }
                    }
                    break;
                }
            }
            writeJobsLocked(appCtx, jobs);
            snapshot = buildPublicJobsSnapshot(jobs);
        }

        if (requeued) {
            try {
                NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(resultNotificationId(jobId));
                }
            } catch (Exception ignored) {
            }
            notifyStateListener(snapshot, null);
            startQueueService(appCtx);
            SelectraBackgroundService runningSvc = activeInstance;
            if (runningSvc != null && !runningSvc.serviceDestroyed) {
                runningSvc.refreshAggregateNotification(null, 0, true);
                runningSvc.scheduleQueueDrain();
            }
        }
        return requeued;
    }

    public static JSONArray clearCompletedJobs(Context context) {
        Context appCtx = context.getApplicationContext();
        JSONArray snapshot;
        synchronized (STORE_LOCK) {
            JSONArray jobs = readJobsLocked(appCtx);
            JSONArray kept = new JSONArray();
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject job = jobs.optJSONObject(i);
                if (job == null) continue;
                String st = job.optString("status", "");
                if (!isTerminalStatus(st)) {
                    kept.put(job);
                }
            }
            writeJobsLocked(appCtx, kept);
            snapshot = buildPublicJobsSnapshot(kept);
        }
        notifyStateListener(snapshot, null);
        return snapshot;
    }

    public static void resumePendingJobsIfAny(Context context) {
        Context appCtx = context.getApplicationContext();
        boolean hasPending = false;
        synchronized (STORE_LOCK) {
            JSONArray jobs = readJobsLocked(appCtx);
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject job = jobs.optJSONObject(i);
                if (job != null && !isTerminalStatus(job.optString("status", ""))) {
                    hasPending = true;
                    break;
                }
            }
        }
        if (hasPending) {
            startQueueService(appCtx);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        serviceDestroyed = false;
        ensureNotificationChannels();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        activeInstance = this;
        serviceDestroyed = false;
        latestStartId = startId;
        ensureNotificationChannels();

        // Always enter foreground immediately on Android 8+ before any early stopSelf return
        Notification activeNotif = buildAggregateOngoingNotification(null, 0);
        startForegroundCompat(activeNotif);

        String action = intent != null ? intent.getAction() : ACTION_START_QUEUE;
        if (ACTION_CANCEL_JOB.equals(action)) {
            String jobId = intent != null ? intent.getStringExtra(EXTRA_JOB_ID) : null;
            if (jobId != null && !jobId.isEmpty()) {
                cancelJob(this, jobId);
            }
            if (!hasPendingJobs() && activeWorkerCount.get() == 0) {
                stopForegroundCompat();
                stopSelf(startId);
                return START_NOT_STICKY;
            }
        } else if (ACTION_RETRY_JOB.equals(action)) {
            String jobId = intent != null ? intent.getStringExtra(EXTRA_JOB_ID) : null;
            if (jobId != null && !jobId.isEmpty()) {
                retryJob(this, jobId, null, null);
            }
        }

        // Refresh notification after potential cancel/retry state change
        refreshAggregateNotification(null, 0, true);
        scheduleQueueDrain();
        return START_STICKY;
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        Log.w(TAG, "Foreground service timeout reached (fgsType=" + fgsType + "), stopping gracefully.");
        serviceDestroyed = true;
        releaseWakeLock();
        stopForegroundCompat();
        stopSelf(startId);
    }

    @Override
    public void onDestroy() {
        serviceDestroyed = true;
        if (activeInstance == this) {
            activeInstance = null;
        }
        RUNNING_JOB_IDS.clear();
        releaseWakeLock();
        workerExecutor.shutdownNow();
        super.onDestroy();
    }

    private void startForegroundCompat(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID_PROGRESS,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                );
            } else {
                startForeground(NOTIFICATION_ID_PROGRESS, notification);
            }
        } catch (Exception e) {
            Log.e(TAG, "startForeground failed: " + e.getMessage(), e);
        }
    }

    private void stopForegroundCompat() {
        try {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {
        }
    }

    private void acquireWakeLock() {
        synchronized (wakeLockSync) {
            if (serviceDestroyed) return;
            try {
                if (wakeLock == null) {
                    PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                    if (pm != null) {
                        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Selectra:BackgroundWorker");
                        wakeLock.setReferenceCounted(false);
                    }
                }
                if (wakeLock != null) {
                    // Acquire/refresh for up to 45 minutes per job / heartbeat
                    wakeLock.acquire(45L * 60L * 1000L);
                }
            } catch (Exception ignored) {
            }
        }
    }

    private void releaseWakeLock() {
        synchronized (wakeLockSync) {
            try {
                if (wakeLock != null && wakeLock.isHeld()) {
                    wakeLock.release();
                }
            } catch (Exception ignored) {
            }
        }
    }

    private boolean hasPendingJobs() {
        synchronized (STORE_LOCK) {
            return hasPendingJobsLocked(false);
        }
    }

    private boolean hasPendingJobsLocked(boolean unclaimedOnly) {
        JSONArray jobs = readJobsLocked(this);
        for (int i = 0; i < jobs.length(); i++) {
            JSONObject job = jobs.optJSONObject(i);
            if (job == null) continue;
            String st = job.optString("status", "");
            String id = job.optString("id", "");
            if (isTerminalStatus(st) || isJobCancelled(id)) continue;
            if (unclaimedOnly && RUNNING_JOB_IDS.contains(id)) continue;
            return true;
        }
        return false;
    }

    private void scheduleQueueDrain() {
        synchronized (queueDrainLock) {
            if (serviceDestroyed) return;

            while (!serviceDestroyed && activeWorkerCount.get() < MAX_CONCURRENT_JOBS) {
                final JSONObject claimedJob = pickAndClaimNextPendingJob();
                if (claimedJob == null) {
                    break;
                }
                final String claimedId = optCleanString(claimedJob, "id", "");
                activeWorkerCount.incrementAndGet();
                try {
                    workerExecutor.execute(() -> {
                        acquireWakeLock();
                        try {
                            processJob(claimedJob);
                        } catch (Throwable t) {
                            Log.e(TAG, "Unexpected error processing job " + claimedId + ": " + t.getMessage(), t);
                            failJobUnexpectedly(claimedId, t.getMessage());
                        } finally {
                            if (!claimedId.isEmpty()) {
                                RUNNING_JOB_IDS.remove(claimedId);
                            }
                            int remaining = activeWorkerCount.decrementAndGet();
                            if (!serviceDestroyed) {
                                scheduleQueueDrain();
                                boolean shouldStop = false;
                                int stopId = latestStartId;
                                synchronized (STORE_LOCK) {
                                    if (activeWorkerCount.get() == 0
                                        && RUNNING_JOB_IDS.isEmpty()
                                        && !hasPendingJobsLocked(false)) {
                                        shouldStop = true;
                                    }
                                }
                                if (shouldStop) {
                                    releaseWakeLock();
                                    stopForegroundCompat();
                                    if (stopId >= 0) {
                                        stopSelf(stopId);
                                    } else {
                                        stopSelf();
                                    }
                                } else if (remaining > 0 || activeWorkerCount.get() > 0) {
                                    refreshAggregateNotification(null, 0, true);
                                }
                            } else if (remaining <= 0) {
                                releaseWakeLock();
                            }
                        }
                    });
                } catch (Exception submitErr) {
                    if (!claimedId.isEmpty()) {
                        RUNNING_JOB_IDS.remove(claimedId);
                    }
                    activeWorkerCount.decrementAndGet();
                    Log.e(TAG, "Failed to submit job " + claimedId + " to executor: " + submitErr.getMessage(), submitErr);
                    break;
                }
            }
        }

        // If nothing is running and nothing is queued, cleanly stop the foreground service
        if (!serviceDestroyed && activeWorkerCount.get() == 0) {
            boolean shouldStop = false;
            int stopId = latestStartId;
            synchronized (STORE_LOCK) {
                if (activeWorkerCount.get() == 0
                    && RUNNING_JOB_IDS.isEmpty()
                    && !hasPendingJobsLocked(false)) {
                    shouldStop = true;
                }
            }
            if (shouldStop) {
                releaseWakeLock();
                stopForegroundCompat();
                if (stopId >= 0) {
                    stopSelf(stopId);
                } else {
                    stopSelf();
                }
            }
        }
    }

    @Nullable
    private JSONObject pickAndClaimNextPendingJob() {
        synchronized (STORE_LOCK) {
            JSONArray jobs = readJobsLocked(this);
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject job = jobs.optJSONObject(i);
                if (job == null) continue;
                String st = job.optString("status", "");
                String id = job.optString("id", "");
                if (id.isEmpty() || isTerminalStatus(st)) continue;
                if (isJobCancelled(id)) continue;
                if (RUNNING_JOB_IDS.contains(id)) continue;
                RUNNING_JOB_IDS.add(id);
                try {
                    return new JSONObject(job.toString());
                } catch (Exception ignored) {
                    RUNNING_JOB_IDS.remove(id);
                }
            }
        }
        return null;
    }

    private void processJob(JSONObject job) {
        final String jobId = job.optString("id", "");
        final String kind = job.optString("kind", "");
        final String sourceKind = job.optString("sourceKind", "local");
        final boolean isEn = "en".equalsIgnoreCase(job.optString("lang", "cs"));

        if (isJobCancelled(jobId)) {
            finalizeCancelledJob(job);
            return;
        }

        updateJobStatus(job, "running", "", true, null);

        if ("google-photos".equals(kind)) {
            runGooglePhotosJob(job, isEn);
        } else if ("delete-trash".equals(kind) || "delete-permanent".equals(kind)) {
            if ("drive".equals(sourceKind)) {
                runDriveDeleteJob(job, "delete-permanent".equals(kind), isEn);
            } else {
                runLocalDeleteJob(job, "delete-permanent".equals(kind), isEn);
            }
        } else if ("export-copy".equals(kind) || "export-move".equals(kind)) {
            if ("drive".equals(sourceKind)) {
                runDriveTransferJob(job, "export-move".equals(kind), isEn);
            } else {
                runLocalTransferJob(job, "export-move".equals(kind), isEn);
            }
        } else {
            failJobUnexpectedly(jobId, isEn ? "Unsupported background task kind." : "Nepodporovaný typ úlohy.");
        }
    }

    private void runLocalDeleteJob(JSONObject job, boolean permanent, boolean isEn) {
        final String jobId = job.optString("id", "");
        final String folderId = job.optString("folderId", "");
        JSONArray items = job.optJSONArray("items");
        if (items == null) items = new JSONArray();

        if (!permanent) {
            // Move to _Vyrazene subfolder
            runLocalTransferInternal(job, folderId, "_Vyrazene", true, false, isEn, true);
            return;
        }

        List<String> deletedPaths = new ArrayList<>();
        ContentResolver resolver = getContentResolver();
        List<String> chunkProcessedIds = new ArrayList<>();

        for (int i = 0; i < items.length(); i++) {
            if (isJobCancelled(jobId)) {
                finalizeCancelledJob(job);
                return;
            }
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String itemSt = item.optString("status", "pending");
            if ("done".equals(itemSt) || "skipped".equals(itemSt)) continue;

            String uriStr = optCleanString(item, "uri", "");
            String photoId = optCleanString(item, "id", "");
            try {
                if (!isValidLocalUri(uriStr)) {
                    throw new Exception(isEn ? "Missing local file URI." : "Chybí Android URI souboru.");
                }
                if (SelectraNativePlugin.isFileSchemeUriStatic(uriStr)) {
                    File f = SelectraNativePlugin.resolveFileFromUriStatic(uriStr);
                    if (f != null && (!f.exists() || f.delete())) {
                        deletedPaths.add(f.getAbsolutePath());
                        item.put("status", "done");
                        item.put("error", "");
                        chunkProcessedIds.add(photoId);
                    } else {
                        throw new Exception(isEn ? "Android denied deleting this file." : "Systém Android nepovolil smazání souboru.");
                    }
                } else {
                    Uri uri = Uri.parse(uriStr);
                    boolean deleted = DocumentsContract.deleteDocument(resolver, uri);
                    if (deleted) {
                        item.put("status", "done");
                        item.put("error", "");
                        chunkProcessedIds.add(photoId);
                    } else {
                        throw new Exception(isEn ? "Android denied deleting this file." : "Systém Android nepovolil smazání souboru.");
                    }
                }
            } catch (Exception e) {
                try {
                    item.put("status", "failed");
                    item.put("error", e.getMessage() != null ? e.getMessage() : (isEn ? "Delete failed" : "Chyba mazání"));
                } catch (Exception ignored) {
                }
            }

            if (chunkProcessedIds.size() >= 10 || i == items.length() - 1) {
                recordProcessedIds(job, chunkProcessedIds);
                persistAndBroadcastJob(job, chunkProcessedIds, true);
                chunkProcessedIds.clear();
            } else {
                recalculateJobCounts(job);
                maybeUpdateOngoingNotification(job, false);
            }
        }

        if (!deletedPaths.isEmpty()) {
            try {
                MediaScannerConnection.scanFile(this, deletedPaths.toArray(new String[0]), null, null);
            } catch (Exception ignored) {
            }
        }

        finalizeJob(job, isEn);
    }

    private void runLocalTransferJob(JSONObject job, boolean move, boolean isEn) {
        String targetFolderId = job.optString("targetFolderId", "");
        if (targetFolderId.isEmpty()) {
            targetFolderId = job.optString("folderId", "");
        }
        String subfolderName = job.optString("subfolderName", "Liked");
        boolean skipDupes = job.optBoolean("skipDuplicates", "liked".equalsIgnoreCase(subfolderName.trim()));
        runLocalTransferInternal(job, targetFolderId, subfolderName, move, skipDupes, isEn, false);
    }

    private void runLocalTransferInternal(
        JSONObject job,
        String targetFolderId,
        String subfolderName,
        boolean deleteSourceAfter,
        boolean skipDuplicates,
        boolean isEn,
        boolean isTrashMove
    ) {
        final String jobId = job.optString("id", "");
        JSONArray items = job.optJSONArray("items");
        if (items == null) items = new JSONArray();

        String firstUri = "";
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            String candidate = optCleanString(it, "uri", "");
            if (isValidLocalUri(candidate)) {
                firstUri = candidate;
                break;
            }
        }

        String fsPath = SelectraNativePlugin.getPersistedFsPathStatic(this, targetFolderId);
        Uri explicitTargetSafTree = SelectraNativePlugin.resolveTreeUriStatic(this, targetFolderId, "");
        boolean useDirectFs = (fsPath != null && !fsPath.isEmpty())
            || (explicitTargetSafTree == null && SelectraNativePlugin.isFileSchemeUriStatic(firstUri));

        if (useDirectFs) {
            File baseDir = (fsPath != null && !fsPath.isEmpty()) ? new File(fsPath) : null;
            if (baseDir == null || !baseDir.isDirectory()) {
                File firstFile = SelectraNativePlugin.resolveFileFromUriStatic(firstUri);
                if (firstFile != null) {
                    baseDir = firstFile.getParentFile();
                }
            }
            if (baseDir == null || !baseDir.exists()) {
                markAllPendingFailed(job, isEn ? "Target folder was not found on device." : "Cílová složka v úložišti nebyla nalezena.");
                finalizeJob(job, isEn);
                return;
            }

            File targetSubDir;
            if (".".equals(subfolderName) || subfolderName.trim().isEmpty()) {
                targetSubDir = baseDir;
            } else {
                targetSubDir = SelectraHelpers.resolveSafeChild(baseDir, subfolderName.trim());
                if (targetSubDir == null) {
                    markAllPendingFailed(job, isEn ? "Invalid subfolder name." : "Neplatný název podsložky.");
                    finalizeJob(job, isEn);
                    return;
                }
            }
            if (!targetSubDir.exists() && !targetSubDir.mkdirs()) {
                markAllPendingFailed(job, isEn ? "Could not create subfolder " + subfolderName : "Nelze vytvořit podsložku " + subfolderName);
                finalizeJob(job, isEn);
                return;
            }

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
            List<String> changedPaths = new ArrayList<>();
            List<String> chunkProcessedIds = new ArrayList<>();

            for (int i = 0; i < items.length(); i++) {
                if (isJobCancelled(jobId)) {
                    finalizeCancelledJob(job);
                    return;
                }
                if (i % 10 == 0) {
                    acquireWakeLock();
                }
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                String itemSt = item.optString("status", "pending");
                if ("done".equals(itemSt) || "skipped".equals(itemSt)) continue;

                String uriStr = optCleanString(item, "uri", "");
                String photoId = optCleanString(item, "id", "");
                try {
                    File srcFile = SelectraNativePlugin.resolveFileFromUriStatic(uriStr);
                    if (srcFile == null || !srcFile.exists() || !srcFile.isFile()) {
                        throw new Exception(isEn ? "Source file was not found." : "Zdrojový soubor nebyl nalezen.");
                    }
                    String fileName = srcFile.getName();
                    String lowerKey = fileName.trim().toLowerCase(Locale.ROOT);
                    if (skipDuplicates && existingLower.contains(lowerKey)) {
                        item.put("status", "skipped");
                        item.put("error", "");
                    } else {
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

                        boolean movedAtomically = deleteSourceAfter && srcFile.renameTo(destFile);
                        if (!movedAtomically) {
                            File tempDest = new File(targetSubDir, destFile.getName() + "." + TEMP_FILE_SEQ.incrementAndGet() + ".selectra_tmp");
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
                                throw new Exception(isEn ? "Failed to save target file." : "Nepodařilo se uložit cílový soubor.");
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
                        item.put("status", "done");
                        item.put("error", "");
                        if (deleteSourceAfter || isTrashMove) {
                            chunkProcessedIds.add(photoId);
                        }
                    }
                } catch (Exception e) {
                    try {
                        item.put("status", "failed");
                        item.put("error", e.getMessage() != null ? e.getMessage() : (isEn ? "Write error" : "Chyba zápisu"));
                    } catch (Exception ignored) {
                    }
                }

                if (chunkProcessedIds.size() >= 10 || (i % 10 == 9) || i == items.length() - 1) {
                    recordProcessedIds(job, chunkProcessedIds);
                    persistAndBroadcastJob(job, chunkProcessedIds, true);
                    chunkProcessedIds.clear();
                } else {
                    recalculateJobCounts(job);
                    maybeUpdateOngoingNotification(job, false);
                }
            }

            if (!changedPaths.isEmpty()) {
                try {
                    MediaScannerConnection.scanFile(this, changedPaths.toArray(new String[0]), null, null);
                } catch (Exception ignored) {
                }
            }
            finalizeJob(job, isEn);
            return;
        }

        // SAF DocumentTree transfer
        ContentResolver resolver = getContentResolver();
        Uri treeUri = SelectraNativePlugin.resolveTreeUriStatic(this, targetFolderId, firstUri);
        if (treeUri == null) {
            markAllPendingFailed(job, isEn ? "Missing write permission for selected folder." : "Chybí oprávnění pro zápis do vybrané složky.");
            finalizeJob(job, isEn);
            return;
        }

        String baseDocId = SelectraNativePlugin.getPersistedSafDocIdStatic(this, targetFolderId, treeUri);
        String targetSubDocId;
        try {
            if (".".equals(subfolderName) || subfolderName.trim().isEmpty()) {
                targetSubDocId = baseDocId;
            } else {
                targetSubDocId = SelectraNativePlugin.findOrCreateSubfolderDocIdStatic(resolver, treeUri, baseDocId, subfolderName.trim());
            }
        } catch (Exception e) {
            markAllPendingFailed(job, (isEn ? "Could not create subfolder: " : "Nelze vytvořit podsložku: ") + e.getMessage());
            finalizeJob(job, isEn);
            return;
        }

        Uri targetSubUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, targetSubDocId);
        Uri baseDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, baseDocId);
        Set<String> existingLower = skipDuplicates
            ? SelectraNativePlugin.readChildFileNamesLowerStatic(resolver, treeUri, targetSubDocId)
            : new HashSet<>();

        byte[] copyBuf = new byte[65536];
        List<String> chunkProcessedIds = new ArrayList<>();
        List<String> deletedLocalPaths = new ArrayList<>();

        for (int i = 0; i < items.length(); i++) {
            if (isJobCancelled(jobId)) {
                finalizeCancelledJob(job);
                return;
            }
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String itemSt = item.optString("status", "pending");
            if ("done".equals(itemSt) || "skipped".equals(itemSt)) continue;

            String uriStr = optCleanString(item, "uri", "");
            String photoId = optCleanString(item, "id", "");
            try {
                boolean srcIsFile = SelectraNativePlugin.isFileSchemeUriStatic(uriStr);
                File srcFile = srcIsFile ? SelectraNativePlugin.resolveFileFromUriStatic(uriStr) : null;
                Uri srcUri = srcIsFile ? null : Uri.parse(uriStr);

                String fileName;
                String mimeType;
                if (srcIsFile) {
                    if (srcFile == null || !srcFile.exists() || !srcFile.isFile()) {
                        throw new Exception(isEn ? "Source file was not found." : "Zdrojový soubor nebyl nalezen.");
                    }
                    fileName = srcFile.getName();
                    mimeType = SelectraNativePlugin.guessMimeTypeForFileName(fileName);
                } else {
                    String[] meta = SelectraNativePlugin.queryNameAndMimeStatic(resolver, srcUri);
                    fileName = meta[0];
                    mimeType = meta[1];
                }
                String lowerKey = fileName.trim().toLowerCase(Locale.ROOT);

                if (skipDuplicates && existingLower.contains(lowerKey)) {
                    item.put("status", "skipped");
                    item.put("error", "");
                } else {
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
                            Uri movedUri = DocumentsContract.moveDocument(resolver, srcUri, parentUri, targetSubUri);
                            if (movedUri != null) movedAtomically = true;
                        } catch (Exception ignored) {
                            movedAtomically = false;
                        }
                    }

                    if (!movedAtomically) {
                        Uri destUri = DocumentsContract.createDocument(resolver, targetSubUri, mimeType, fileName);
                        if (destUri == null) {
                            throw new Exception(isEn ? "Failed to create target file." : "Nepodařilo se vytvořit cílový soubor.");
                        }
                        boolean copyOk = false;
                        try (InputStream in = srcIsFile ? new FileInputStream(srcFile) : resolver.openInputStream(srcUri);
                             OutputStream out = resolver.openOutputStream(destUri, "w")) {
                            if (in == null || out == null) {
                                throw new Exception(isEn ? "Cannot open file stream." : "Nelze otevřít datový proud souboru.");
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
                            if (srcIsFile) {
                                if (srcFile.delete()) {
                                    deletedLocalPaths.add(srcFile.getAbsolutePath());
                                }
                            } else {
                                DocumentsContract.deleteDocument(resolver, srcUri);
                            }
                        }
                    }

                    existingLower.add(lowerKey);
                    item.put("status", "done");
                    item.put("error", "");
                    if (deleteSourceAfter || isTrashMove) {
                        chunkProcessedIds.add(photoId);
                    }
                }
            } catch (Exception e) {
                try {
                    item.put("status", "failed");
                    item.put("error", e.getMessage() != null ? e.getMessage() : (isEn ? "Write error" : "Chyba zápisu"));
                } catch (Exception ignored) {
                }
            }

            if (chunkProcessedIds.size() >= 8 || (i % 8 == 7) || i == items.length() - 1) {
                recordProcessedIds(job, chunkProcessedIds);
                persistAndBroadcastJob(job, chunkProcessedIds, true);
                chunkProcessedIds.clear();
            } else {
                recalculateJobCounts(job);
                maybeUpdateOngoingNotification(job, false);
            }
        }

        if (!deletedLocalPaths.isEmpty()) {
            try {
                MediaScannerConnection.scanFile(this, deletedLocalPaths.toArray(new String[0]), null, null);
            } catch (Exception ignored) {
            }
        }
        finalizeJob(job, isEn);
    }

    private void runDriveDeleteJob(JSONObject job, boolean permanent, boolean isEn) {
        final String jobId = optCleanString(job, "id", "");
        final String accountEmail = optCleanString(job, "accountEmail", "");
        JSONArray items = job.optJSONArray("items");
        if (items == null) items = new JSONArray();

        String token = ensureFreshToken(DRIVE_OAUTH_SCOPE, "drive", accountEmail, null);
        if (token == null || token.isEmpty()) {
            markAllPendingFailed(job, isEn ? "Google Drive session expired. Please sign in again." : "Relace Google Disku vypršela. Přihlaste se znovu.");
            finalizeJob(job, isEn);
            return;
        }

        List<String> chunkProcessedIds = new ArrayList<>();
        for (int i = 0; i < items.length(); i++) {
            if (isJobCancelled(jobId)) {
                finalizeCancelledJob(job);
                return;
            }
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String itemSt = optCleanString(item, "status", "pending");
            if ("done".equals(itemSt) || "skipped".equals(itemSt)) continue;

            String photoId = optCleanString(item, "id", "");
            String fileId = optCleanString(item, "driveFileId", photoId);

            try {
                final String currentFileId = fileId;
                String updatedToken = executeWithNetworkAndRetry(job, isEn, DRIVE_OAUTH_SCOPE, "drive", accountEmail, token, (tok) -> {
                    String encoded = URLEncoder.encode(currentFileId, "UTF-8");
                    if (permanent) {
                        HttpResult res = httpJsonRequest(
                            "DELETE",
                            "https://www.googleapis.com/drive/v3/files/" + encoded + "?supportsAllDrives=true",
                            tok,
                            null,
                            20000,
                            45000
                        );
                        if (res.status == 404) return null; // Already deleted
                        if (!res.ok) throw new HttpStatusException(res.status, res.body);
                    } else {
                        HttpResult res = httpJsonRequest(
                            "PATCH",
                            "https://www.googleapis.com/drive/v3/files/" + encoded + "?supportsAllDrives=true",
                            tok,
                            "{\"trashed\":true}",
                            20000,
                            45000
                        );
                        if (res.status == 404) return null;
                        if (!res.ok) throw new HttpStatusException(res.status, res.body);
                    }
                    return null;
                });
                if (updatedToken != null) token = updatedToken;

                item.put("status", "done");
                item.put("error", "");
                chunkProcessedIds.add(photoId);
            } catch (CancelledException ce) {
                finalizeCancelledJob(job);
                return;
            } catch (Exception e) {
                try {
                    item.put("status", "failed");
                    item.put("error", cleanErrorMessage(e, isEn ? "Delete error" : "Chyba mazání"));
                } catch (Exception ignored) {
                }
            }

            if (chunkProcessedIds.size() >= 6 || i == items.length() - 1) {
                recordProcessedIds(job, chunkProcessedIds);
                persistAndBroadcastJob(job, chunkProcessedIds, true);
                chunkProcessedIds.clear();
            } else {
                recalculateJobCounts(job);
                maybeUpdateOngoingNotification(job, false);
            }
        }

        finalizeJob(job, isEn);
    }

    private void runDriveTransferJob(JSONObject job, boolean move, boolean isEn) {
        final String jobId = optCleanString(job, "id", "");
        final String accountEmail = optCleanString(job, "accountEmail", "");
        final String sourceFolderId = optCleanString(job, "folderId", "");
        JSONArray items = job.optJSONArray("items");
        if (items == null) items = new JSONArray();

        String token = ensureFreshToken(DRIVE_OAUTH_SCOPE, "drive", accountEmail, null);
        if (token == null || token.isEmpty()) {
            markAllPendingFailed(job, isEn ? "Google Drive session expired." : "Relace Google Disku vypršela.");
            finalizeJob(job, isEn);
            return;
        }

        String targetDriveFolderId = optCleanString(job, "driveTargetFolderId", "");
        if (targetDriveFolderId.isEmpty()) {
            final String parentId = optCleanString(job, "driveBaseParentId", sourceFolderId);
            final String subName = optCleanString(job, "driveSubfolderName", optCleanString(job, "subfolderName", "Liked"));
            final boolean useSub = job.optBoolean("driveUseSubfolder", true);
            if (!useSub && !parentId.isEmpty()) {
                targetDriveFolderId = parentId;
            } else {
                try {
                    final String[] resolvedHolder = new String[1];
                    String updatedToken = executeWithNetworkAndRetry(job, isEn, DRIVE_OAUTH_SCOPE, "drive", accountEmail, token, (tok) -> {
                        resolvedHolder[0] = findOrCreateDriveSubfolder(tok, parentId, subName);
                        return null;
                    });
                    if (updatedToken != null) token = updatedToken;
                    targetDriveFolderId = resolvedHolder[0] != null ? resolvedHolder[0] : "";
                    job.put("driveTargetFolderId", targetDriveFolderId);
                    persistAndBroadcastJob(job, null, false);
                } catch (CancelledException ce) {
                    finalizeCancelledJob(job);
                    return;
                } catch (Exception e) {
                    markAllPendingFailed(job, cleanErrorMessage(e, isEn ? "Failed to prepare target Drive folder." : "Nepodařilo se připravit cílovou složku na Disku."));
                    finalizeJob(job, isEn);
                    return;
                }
            }
        }

        if (targetDriveFolderId.isEmpty()) {
            markAllPendingFailed(job, isEn ? "Missing target Google Drive folder." : "Chybí cílová složka na Google Disku.");
            finalizeJob(job, isEn);
            return;
        }

        final String finalTargetId = targetDriveFolderId;
        List<String> chunkProcessedIds = new ArrayList<>();

        for (int i = 0; i < items.length(); i++) {
            if (isJobCancelled(jobId)) {
                finalizeCancelledJob(job);
                return;
            }
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String itemSt = optCleanString(item, "status", "pending");
            if ("done".equals(itemSt) || "skipped".equals(itemSt)) continue;

            final String photoId = optCleanString(item, "id", "");
            final String fileId = optCleanString(item, "driveFileId", photoId);
            final String fileName = optCleanString(item, "name", "photo.jpg");
            final String srcParent = optCleanString(item, "sourceParentId", sourceFolderId);

            try {
                String updatedToken = executeWithNetworkAndRetry(job, isEn, DRIVE_OAUTH_SCOPE, "drive", accountEmail, token, (tok) -> {
                    String encodedId = URLEncoder.encode(fileId, "UTF-8");
                    if (move) {
                        StringBuilder url = new StringBuilder("https://www.googleapis.com/drive/v3/files/")
                            .append(encodedId)
                            .append("?supportsAllDrives=true&addParents=")
                            .append(URLEncoder.encode(finalTargetId, "UTF-8"));
                        if (srcParent != null && !srcParent.isEmpty() && !srcParent.equals(finalTargetId)) {
                            url.append("&removeParents=").append(URLEncoder.encode(srcParent, "UTF-8"));
                        }
                        HttpResult res = httpJsonRequest("PATCH", url.toString(), tok, "{}", 20000, 45000);
                        if (!res.ok) throw new HttpStatusException(res.status, res.body);
                    } else {
                        JSONObject body = new JSONObject();
                        body.put("name", fileName);
                        JSONArray parents = new JSONArray();
                        parents.put(finalTargetId);
                        body.put("parents", parents);
                        HttpResult res = httpJsonRequest(
                            "POST",
                            "https://www.googleapis.com/drive/v3/files/" + encodedId + "/copy?supportsAllDrives=true",
                            tok,
                            body.toString(),
                            20000,
                            60000
                        );
                        if (!res.ok) throw new HttpStatusException(res.status, res.body);
                    }
                    return null;
                });
                if (updatedToken != null) token = updatedToken;

                item.put("status", "done");
                item.put("error", "");
                if (move) {
                    chunkProcessedIds.add(photoId);
                }
            } catch (CancelledException ce) {
                finalizeCancelledJob(job);
                return;
            } catch (Exception e) {
                try {
                    item.put("status", "failed");
                    item.put("error", cleanErrorMessage(e, isEn ? "Transfer error" : "Chyba přenosu"));
                } catch (Exception ignored) {
                }
            }

            if (chunkProcessedIds.size() >= 6 || (i % 6 == 5) || i == items.length() - 1) {
                recordProcessedIds(job, chunkProcessedIds);
                persistAndBroadcastJob(job, chunkProcessedIds, true);
                chunkProcessedIds.clear();
            } else {
                recalculateJobCounts(job);
                maybeUpdateOngoingNotification(job, false);
            }
        }

        finalizeJob(job, isEn);
    }

    private void runGooglePhotosJob(JSONObject job, boolean isEn) {
        final String jobId = optCleanString(job, "id", "");
        final String accountEmail = optCleanString(job, "accountEmail", "");
        final String targetMode = optCleanString(job, "photosTargetMode", "new-album");
        final String newAlbumTitle = optCleanString(job, "newAlbumTitle", "Selectra");
        final String existingAlbumId = optCleanString(job, "existingAlbumId", "");
        final boolean convertRawToJpg = job.optBoolean("convertRawToJpg", true);
        JSONArray items = job.optJSONArray("items");
        if (items == null) items = new JSONArray();

        String photosToken = ensureFreshToken(PHOTOS_OAUTH_SCOPE, "photos", accountEmail, null);
        if (photosToken == null || photosToken.isEmpty()) {
            markAllPendingFailed(job, isEn ? "Google Photos authorization expired. Reconnect in Selectra." : "Přihlášení do Google Fotek vypršelo. Připojte se znovu v aplikaci.");
            finalizeJob(job, isEn);
            return;
        }

        // Resolve or create album once (persisted on job as resolvedAlbumId so retries don't duplicate albums)
        String targetAlbumId = optCleanString(job, "resolvedAlbumId", "");
        if (targetAlbumId.isEmpty()) {
            if ("existing-album".equals(targetMode)) {
                targetAlbumId = existingAlbumId;
            } else if ("new-album".equals(targetMode)) {
                try {
                    final String[] createdId = new String[1];
                    String updatedToken = executeWithNetworkAndRetry(job, isEn, PHOTOS_OAUTH_SCOPE, "photos", accountEmail, photosToken, (tok) -> {
                        JSONObject payload = new JSONObject();
                        JSONObject albumObj = new JSONObject();
                        albumObj.put("title", newAlbumTitle.trim().isEmpty() ? "Selectra" : newAlbumTitle.trim());
                        payload.put("album", albumObj);
                        HttpResult res = httpJsonRequest(
                            "POST",
                            "https://photoslibrary.googleapis.com/v1/albums",
                            tok,
                            payload.toString(),
                            20000,
                            45000
                        );
                        if (!res.ok) throw new HttpStatusException(res.status, res.body);
                        JSONObject parsed = new JSONObject(res.body);
                        createdId[0] = optCleanString(parsed, "id", "");
                        return null;
                    });
                    if (updatedToken != null) photosToken = updatedToken;
                    targetAlbumId = createdId[0] != null ? createdId[0] : "";
                    if (!targetAlbumId.isEmpty()) {
                        job.put("resolvedAlbumId", targetAlbumId);
                        persistAndBroadcastJob(job, null, false);
                    }
                } catch (CancelledException ce) {
                    finalizeCancelledJob(job);
                    return;
                } catch (Exception e) {
                    markAllPendingFailed(job, cleanErrorMessage(e, isEn ? "Failed to create Google Photos album." : "Nepodařilo se vytvořit album v Google Fotkách."));
                    finalizeJob(job, isEn);
                    return;
                }
            }
        }

        String driveToken = RUNTIME_TOKENS.get("drive");
        if (driveToken != null && ("null".equalsIgnoreCase(driveToken.trim()) || driveToken.trim().isEmpty())) {
            RUNTIME_TOKENS.remove("drive");
            driveToken = null;
        }
        List<PendingPhotoCommit> pendingCommits = new ArrayList<>();
        boolean fatalApiDisabled = false;
        String fatalApiMsg = null;

        for (int i = 0; i < items.length(); i++) {
            if (isJobCancelled(jobId)) {
                finalizeCancelledJob(job);
                return;
            }
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String itemSt = optCleanString(item, "status", "pending");
            if ("done".equals(itemSt) || "skipped".equals(itemSt)) continue;

            if (fatalApiDisabled) {
                try {
                    item.put("status", "failed");
                    item.put("error", fatalApiMsg != null ? fatalApiMsg : "Google Photos API error");
                } catch (Exception ignored) {
                }
                continue;
            }

            final String uriStr = optCleanString(item, "uri", "");
            final boolean hasLocalUri = isValidLocalUri(uriStr);
            final String driveFileId = optCleanString(item, "driveFileId", "");
            final String fileName = optCleanString(item, "name", "photo.jpg");
            final String explicitMime = optCleanString(item, "mimeType", "");
            final JSONObject exifHints = item.optJSONObject("exifHints");

            if (!hasLocalUri && !driveFileId.isEmpty() && (driveToken == null || driveToken.isEmpty())) {
                driveToken = ensureFreshToken(DRIVE_OAUTH_SCOPE, "drive", accountEmail, null);
            }

            File preparedFile = null;
            File convertedFile = null;
            try {
                boolean isRaw = SelectraNativePlugin.isRawFileNameStatic(fileName);
                boolean shouldConvertRaw = convertRawToJpg && isRaw;
                File uploadFile;
                String finalName = fileName.trim().isEmpty() ? "photo.jpg" : fileName.trim();
                String finalMime;

                if (!shouldConvertRaw && hasLocalUri && SelectraNativePlugin.isFileSchemeUriStatic(uriStr)) {
                    File directSrc = SelectraNativePlugin.resolveFileFromUriStatic(uriStr);
                    if (directSrc == null || !directSrc.exists() || !directSrc.isFile()) {
                        throw new NonRetryableException(isEn ? "Source file was not found in storage." : "Zdrojový soubor nebyl nalezen v úložišti.");
                    }
                    uploadFile = directSrc;
                    finalMime = SelectraNativePlugin.guessShareMimeTypeStatic(finalName, explicitMime);
                } else {
                    if (hasLocalUri) {
                        preparedFile = copyUriToTempFile(uriStr, finalName);
                    } else if (!driveFileId.isEmpty()) {
                        final File[] dlHolder = new File[1];
                        final String downloadFileName = finalName;
                        String updatedDriveTok = executeWithNetworkAndRetry(job, isEn, DRIVE_OAUTH_SCOPE, "drive", accountEmail, driveToken, (tok) -> {
                            dlHolder[0] = downloadDriveFileToTemp(driveFileId, tok, downloadFileName);
                            return null;
                        });
                        if (updatedDriveTok != null) driveToken = updatedDriveTok;
                        preparedFile = dlHolder[0];
                    } else {
                        throw new NonRetryableException(isEn ? "Missing photo source." : "Chybí zdroj fotografie.");
                    }

                    if (shouldConvertRaw) {
                        convertedFile = SelectraNativePlugin.convertRawFileToJpgWithExifStatic(this, preparedFile, finalName, exifHints);
                        uploadFile = convertedFile;
                        finalName = SelectraNativePlugin.replaceExtensionWithJpgStatic(finalName);
                        finalMime = "image/jpeg";
                    } else {
                        uploadFile = preparedFile;
                        finalMime = SelectraNativePlugin.guessShareMimeTypeStatic(finalName, explicitMime);
                    }
                }

                if (uploadFile == null || !uploadFile.exists() || uploadFile.length() <= 0L) {
                    throw new NonRetryableException(isEn ? "File is empty and cannot be uploaded." : "Soubor je prázdný a nelze ho nahrát.");
                }

                final File fileToSend = uploadFile;
                final String mimeToSend = finalMime;
                final String[] tokenHolder = new String[1];

                if (!isJobCancelled(jobId)) {
                    int activeNum = Math.min(items.length(), job.optInt("done", 0) + pendingCommits.size() + 1);
                    String activeDetail = isEn
                        ? ("Uploading " + activeNum + " / " + items.length() + " · " + finalName)
                        : ("Nahrávám " + activeNum + " / " + items.length() + " · " + finalName);
                    updateJobStatus(job, "running", activeDetail, true, null);
                }

                String updatedPhotosToken = executeWithNetworkAndRetry(job, isEn, PHOTOS_OAUTH_SCOPE, "photos", accountEmail, photosToken, (tok) -> {
                    tokenHolder[0] = uploadBytesToGooglePhotos(tok, fileToSend, mimeToSend);
                    return null;
                });
                if (updatedPhotosToken != null) photosToken = updatedPhotosToken;

                if (tokenHolder[0] == null || tokenHolder[0].isEmpty()) {
                    throw new Exception(isEn ? "Empty upload token returned by Google Photos." : "Google Fotky nevrátily upload token.");
                }

                pendingCommits.add(new PendingPhotoCommit(item, tokenHolder[0], finalName));

                // Commit every 4 uploaded items so progress persists quickly and survives app/device reboot
                if (pendingCommits.size() >= 4) {
                    photosToken = flushGooglePhotosCommits(job, pendingCommits, targetAlbumId, photosToken, accountEmail, isEn);
                    job.put("statusDetail", "");
                    persistAndBroadcastJob(job, null, true);
                } else {
                    int uploadedSoFar = Math.min(items.length(), job.optInt("done", 0) + pendingCommits.size());
                    String batchDetail = isEn
                        ? ("Uploaded " + uploadedSoFar + " / " + items.length() + " (saving batch…)")
                        : ("Nahráno " + uploadedSoFar + " / " + items.length() + " (ukládám dávku…)");
                    job.put("statusDetail", batchDetail);
                    persistAndBroadcastJob(job, null, false);
                    updateInterimProgressNotification(job, pendingCommits.size());
                }
            } catch (CancelledException ce) {
                // Commit anything already uploaded before exiting
                if (!pendingCommits.isEmpty()) {
                    try {
                        flushGooglePhotosCommits(job, pendingCommits, targetAlbumId, photosToken, accountEmail, isEn, true);
                    } catch (Exception ignored) {
                    }
                }
                finalizeCancelledJob(job);
                return;
            } catch (ApiDisabledException ade) {
                fatalApiDisabled = true;
                fatalApiMsg = ade.getMessage();
                try {
                    item.put("status", "failed");
                    item.put("error", ade.getMessage());
                } catch (Exception ignored) {
                }
                persistAndBroadcastJob(job, null, true);
            } catch (Exception e) {
                try {
                    item.put("status", "failed");
                    item.put("error", cleanErrorMessage(e, isEn ? "Upload error" : "Chyba nahrávání"));
                } catch (Exception ignored) {
                }
                persistAndBroadcastJob(job, null, true);
            } finally {
                if (convertedFile != null && convertedFile.exists()) {
                    convertedFile.delete();
                }
                if (preparedFile != null && preparedFile.exists()) {
                    preparedFile.delete();
                }
            }
        }

        if (!pendingCommits.isEmpty()) {
            try {
                flushGooglePhotosCommits(job, pendingCommits, targetAlbumId, photosToken, accountEmail, isEn, false);
            } catch (Exception ignored) {
            }
            persistAndBroadcastJob(job, null, true);
        }

        finalizeJob(job, isEn);
    }

    private String flushGooglePhotosCommits(
        JSONObject job,
        List<PendingPhotoCommit> batch,
        String targetAlbumId,
        String photosToken,
        String accountEmail,
        boolean isEn
    ) {
        return flushGooglePhotosCommits(job, batch, targetAlbumId, photosToken, accountEmail, isEn, false);
    }

    private String flushGooglePhotosCommits(
        JSONObject job,
        List<PendingPhotoCommit> batch,
        String targetAlbumId,
        String photosToken,
        String accountEmail,
        boolean isEn,
        boolean allowWhenCancelled
    ) {
        if (batch.isEmpty()) return photosToken;
        List<PendingPhotoCommit> toCommit = new ArrayList<>(batch);
        batch.clear();

        try {
            JSONObject payload = new JSONObject();
            if (targetAlbumId != null && !targetAlbumId.isEmpty()) {
                payload.put("albumId", targetAlbumId);
            }
            JSONArray newItems = new JSONArray();
            for (PendingPhotoCommit pc : toCommit) {
                JSONObject simple = new JSONObject();
                simple.put("uploadToken", pc.uploadToken);
                simple.put("fileName", pc.fileName);
                JSONObject entry = new JSONObject();
                entry.put("simpleMediaItem", simple);
                newItems.put(entry);
            }
            payload.put("newMediaItems", newItems);
            final String payloadStr = payload.toString();
            final String[] responseBody = new String[1];

            String updatedToken = executeWithNetworkAndRetry(
                job,
                isEn,
                PHOTOS_OAUTH_SCOPE,
                "photos",
                accountEmail,
                photosToken,
                (tok) -> {
                    HttpResult res = httpJsonRequest(
                        "POST",
                        "https://photoslibrary.googleapis.com/v1/mediaItems:batchCreate",
                        tok,
                        payloadStr,
                        25000,
                        60000
                    );
                    if (!res.ok) throw new HttpStatusException(res.status, res.body);
                    responseBody[0] = res.body;
                    return null;
                },
                allowWhenCancelled
            );
            if (updatedToken != null) photosToken = updatedToken;

            JSONObject resp = new JSONObject(responseBody[0] != null ? responseBody[0] : "{}");
            JSONArray results = resp.optJSONArray("newMediaItemResults");
            List<String> doneIds = new ArrayList<>();

            for (int idx = 0; idx < toCommit.size(); idx++) {
                PendingPhotoCommit pc = toCommit.get(idx);
                JSONObject r = null;
                if (results != null) {
                    for (int ri = 0; ri < results.length(); ri++) {
                        JSONObject cand = results.optJSONObject(ri);
                        if (cand != null && pc.uploadToken.equals(cand.optString("uploadToken", ""))) {
                            r = cand;
                            break;
                        }
                    }
                    if (r == null && idx < results.length()) {
                        r = results.optJSONObject(idx);
                    }
                }
                if (r == null) {
                    pc.item.put("status", "failed");
                    pc.item.put("error", isEn ? "Google Photos did not confirm item." : "Google Fotky nepotvrdily uložení položky.");
                    continue;
                }
                JSONObject st = r.optJSONObject("status");
                boolean hasMediaItem = r.optJSONObject("mediaItem") != null;
                boolean hasOkStatus = st != null && st.optInt("code", 0) == 0;
                if (hasMediaItem || hasOkStatus) {
                    pc.item.put("status", "done");
                    pc.item.put("error", "");
                    doneIds.add(pc.item.optString("id", ""));
                } else {
                    String msg = st != null ? st.optString("message", "") : "";
                    pc.item.put("status", "failed");
                    pc.item.put("error", msg.isEmpty() ? (isEn ? "Google Photos rejected item." : "Google Fotky položku odmítly.") : msg);
                }
            }
            recordProcessedIds(job, doneIds);
        } catch (Exception e) {
            String msg = cleanErrorMessage(e, isEn ? "Failed to commit uploaded photos." : "Nepodařilo se uložit nahrané fotky do Google Fotek.");
            for (PendingPhotoCommit pc : toCommit) {
                try {
                    pc.item.put("status", "failed");
                    pc.item.put("error", msg);
                } catch (Exception ignored) {
                }
            }
        }
        return photosToken;
    }

    private String uploadBytesToGooglePhotos(String token, File fileToUpload, String mimeType) throws Exception {
        String safeMime = (mimeType == null || mimeType.trim().isEmpty() || "null".equalsIgnoreCase(mimeType.trim()))
            ? "image/jpeg"
            : mimeType.trim();
        String currentUrl = "https://photoslibrary.googleapis.com/v1/uploads";

        for (int redirectHop = 0; redirectHop < 3; redirectHop++) {
            HttpURLConnection conn = null;
            try {
                URL url = URI.create(currentUrl).toURL();
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setConnectTimeout(25000);
                conn.setReadTimeout(120000);
                conn.setRequestProperty("Authorization", "Bearer " + token.trim());
                conn.setRequestProperty("Content-type", "application/octet-stream");
                conn.setRequestProperty("X-Goog-Upload-Content-Type", safeMime);
                conn.setRequestProperty("X-Goog-Upload-Protocol", "raw");
                conn.setFixedLengthStreamingMode(fileToUpload.length());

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
                if (isRedirectStatus(status)) {
                    String loc = conn.getHeaderField("Location");
                    if (isAuthRedirectLocation(loc)) {
                        throw new HttpStatusException(401, "Google Photos auth redirect (HTTP " + status + ")");
                    }
                    if (isTrustedGoogleHost(loc)) {
                        currentUrl = loc;
                        continue;
                    }
                    throw new HttpStatusException(status, loc != null ? ("Redirect -> " + loc) : "Empty redirect");
                }

                InputStream stream = (status >= 200 && status < 300) ? conn.getInputStream() : conn.getErrorStream();
                String body = readStreamAsUtf8(stream).trim();
                if (status < 200 || status >= 300 || body.isEmpty()) {
                    throw new HttpStatusException(status, body);
                }
                return body;
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        throw new HttpStatusException(302, "Too many redirects during Google Photos upload");
    }

    private String findOrCreateDriveSubfolder(String token, String parentId, String subfolderName) throws Exception {
        String cleanName = subfolderName.trim().isEmpty() ? "Liked" : subfolderName.trim();
        String escapedName = SelectraHelpers.escapeDriveQueryLiteral(cleanName);
        String escapedParent = SelectraHelpers.escapeDriveQueryLiteral(parentId);
        String q = "'" + escapedParent + "' in parents and name = '" + escapedName + "' and mimeType = 'application/vnd.google-apps.folder' and trashed = false";
        String listUrl = "https://www.googleapis.com/drive/v3/files?q=" + URLEncoder.encode(q, "UTF-8")
            + "&fields=files(id,name)&supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=1";
        HttpResult listRes = httpJsonRequest("GET", listUrl, token, null, 20000, 30000);
        if (!listRes.ok) throw new HttpStatusException(listRes.status, listRes.body);
        JSONObject parsed = new JSONObject(listRes.body);
        JSONArray files = parsed.optJSONArray("files");
        if (files != null && files.length() > 0) {
            String existingId = files.optJSONObject(0).optString("id", "");
            if (!existingId.isEmpty()) return existingId;
        }

        JSONObject createBody = new JSONObject();
        createBody.put("name", cleanName);
        createBody.put("mimeType", "application/vnd.google-apps.folder");
        JSONArray parents = new JSONArray();
        parents.put(parentId);
        createBody.put("parents", parents);

        HttpResult createRes = httpJsonRequest(
            "POST",
            "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,name",
            token,
            createBody.toString(),
            20000,
            30000
        );
        if (!createRes.ok) throw new HttpStatusException(createRes.status, createRes.body);
        return new JSONObject(createRes.body).optString("id", "");
    }

    private File copyUriToTempFile(String uriStr, String fileName) throws Exception {
        File cacheDir = new File(getCacheDir(), "bg_upload_tmp");
        if (!cacheDir.exists()) cacheDir.mkdirs();
        String safeName = fileName.replaceAll("[^A-Za-z0-9._-]", "_");
        File outFile = new File(cacheDir, System.currentTimeMillis() + "_" + TEMP_FILE_SEQ.incrementAndGet() + "_" + safeName);

        if (SelectraNativePlugin.isFileSchemeUriStatic(uriStr)) {
            File src = SelectraNativePlugin.resolveFileFromUriStatic(uriStr);
            if (src == null || !src.exists() || !src.isFile()) {
                throw new NonRetryableException("Zdrojový soubor nebyl nalezen v úložišti.");
            }
            try (FileInputStream in = new FileInputStream(src);
                 FileOutputStream out = new FileOutputStream(outFile)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                out.flush();
            }
            return outFile;
        }

        Uri srcUri = Uri.parse(uriStr);
        try (InputStream in = getContentResolver().openInputStream(srcUri);
             FileOutputStream out = new FileOutputStream(outFile)) {
            if (in == null) {
                throw new NonRetryableException("Nepodařilo se otevřít soubor v úložišti.");
            }
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            out.flush();
        }
        return outFile;
    }

    private File downloadDriveFileToTemp(String driveFileId, String driveToken, String fileName) throws Exception {
        File cacheDir = new File(getCacheDir(), "bg_upload_tmp");
        if (!cacheDir.exists()) cacheDir.mkdirs();
        String safeName = fileName.replaceAll("[^A-Za-z0-9._-]", "_");
        File outFile = new File(cacheDir, System.currentTimeMillis() + "_" + TEMP_FILE_SEQ.incrementAndGet() + "_" + safeName);

        String currentUrl = "https://www.googleapis.com/drive/v3/files/"
            + URLEncoder.encode(driveFileId.trim(), "UTF-8")
            + "?alt=media&supportsAllDrives=true";

        try {
            for (int redirectHop = 0; redirectHop < 4; redirectHop++) {
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) URI.create(currentUrl).toURL().openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(25000);
                    conn.setReadTimeout(120000);
                    if (isTrustedGoogleHost(currentUrl) && driveToken != null && !driveToken.trim().isEmpty()) {
                        conn.setRequestProperty("Authorization", "Bearer " + driveToken.trim());
                    }
                    int status = conn.getResponseCode();
                    if (isRedirectStatus(status)) {
                        String loc = conn.getHeaderField("Location");
                        if (isAuthRedirectLocation(loc)) {
                            throw new HttpStatusException(401, "Google Drive auth redirect (HTTP " + status + ")");
                        }
                        if (loc != null && loc.startsWith("https://")) {
                            currentUrl = loc;
                            continue;
                        }
                        throw new HttpStatusException(status, loc != null ? ("Redirect -> " + loc) : "Empty redirect");
                    }
                    if (status < 200 || status >= 300) {
                        String body = readStreamAsUtf8(conn.getErrorStream());
                        throw new HttpStatusException(status, body);
                    }
                    try (InputStream in = conn.getInputStream();
                         FileOutputStream out = new FileOutputStream(outFile)) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                        }
                        out.flush();
                    }
                    return outFile;
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }
            throw new HttpStatusException(302, "Too many redirects while downloading from Google Drive");
        } catch (Exception e) {
            if (outFile.exists()) outFile.delete();
            throw e;
        }
    }

    private interface TokenAction {
        Object run(String accessToken) throws Exception;
    }

    /**
     * Executes a network call with:
     * 1) Pre-flight connectivity check & automatic wait-for-network (Wi-Fi AND mobile data)
     * 2) Silent Google OAuth token refresh on HTTP 401 (or auth 302 redirect)
     * 3) Exponential backoff retry up to 5 attempts on network / 429 / 5xx errors
     */
    private String executeWithNetworkAndRetry(
        JSONObject job,
        boolean isEn,
        String oauthScope,
        String tokenCacheKey,
        String accountEmail,
        String initialToken,
        TokenAction action
    ) throws Exception {
        return executeWithNetworkAndRetry(job, isEn, oauthScope, tokenCacheKey, accountEmail, initialToken, action, false);
    }

    private String executeWithNetworkAndRetry(
        JSONObject job,
        boolean isEn,
        String oauthScope,
        String tokenCacheKey,
        String accountEmail,
        String initialToken,
        TokenAction action,
        boolean ignoreCancellation
    ) throws Exception {
        final String jobId = optCleanString(job, "id", "");
        String currentToken = initialToken;
        boolean tokenRefreshedForThisCall = false;

        for (int attempt = 0; attempt < MAX_RETRY_ATTEMPTS; attempt++) {
            if (!ignoreCancellation && isJobCancelled(jobId)) {
                throw new CancelledException();
            }

            if (!isNetworkAvailable(this)) {
                if (ignoreCancellation) {
                    throw new IOException(isEn ? "No network connection to finalize batch." : "Chybí připojení k dokončení dávky.");
                }
                waitForNetwork(job, isEn);
                if (isJobCancelled(jobId)) throw new CancelledException();
                // Restore running state after network comes back
                updateJobStatus(job, "running", "", true, null);
            }

            if (currentToken == null || currentToken.trim().isEmpty() || "null".equalsIgnoreCase(currentToken.trim())) {
                currentToken = ensureFreshToken(oauthScope, tokenCacheKey, accountEmail, null);
                if (currentToken == null || currentToken.isEmpty()) {
                    throw new NonRetryableException(
                        isEn ? "Google authorization expired." : "Přihlášení ke Google účtu vypršelo."
                    );
                }
            }

            try {
                action.run(currentToken);
                if (!"running".equals(optCleanString(job, "status", ""))) {
                    updateJobStatus(job, "running", "", false, null);
                }
                return currentToken;
            } catch (NonRetryableException | ApiDisabledException | CancelledException fatal) {
                throw fatal;
            } catch (HttpStatusException hse) {
                if (isPhotosApiDisabled(hse.status, hse.body)) {
                    throw new ApiDisabledException(
                        isEn
                            ? "Google Photos Library API is disabled or missing permission in Google Cloud."
                            : "Google Photos Library API není povoleno nebo chybí oprávnění v Google Cloud."
                    );
                }
                if ((hse.status == 401 || hse.status == 302) && !tokenRefreshedForThisCall) {
                    tokenRefreshedForThisCall = true;
                    String refreshed = ensureFreshToken(oauthScope, tokenCacheKey, accountEmail, currentToken);
                    if (refreshed != null && !refreshed.isEmpty()) {
                        currentToken = refreshed;
                        attempt--; // Don't burn retry budget on silent token refresh
                        continue;
                    }
                    if (hse.status == 401) {
                        throw new NonRetryableException(
                            isEn ? "Google session expired. Please sign in again." : "Relace Google vypršela. Přihlaste se prosím znovu."
                        );
                    }
                }
                boolean retryable = (hse.status == 429 || hse.status == 408 || hse.status >= 500);
                if (!retryable || attempt == MAX_RETRY_ATTEMPTS - 1) {
                    throw hse;
                }
                long delayMs = RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)];
                String detail = isEn
                    ? ("Retry " + (attempt + 2) + "/" + MAX_RETRY_ATTEMPTS + " (HTTP " + hse.status + ")…")
                    : ("Automatický pokus " + (attempt + 2) + "/" + MAX_RETRY_ATTEMPTS + " (HTTP " + hse.status + ")…");
                updateJobStatus(job, "retrying", detail, true, null);
                sleepInterruptibly(jobId, delayMs);
            } catch (IOException ioe) {
                if (!isNetworkAvailable(this)) {
                    waitForNetwork(job, isEn);
                    if (isJobCancelled(jobId)) throw new CancelledException();
                    updateJobStatus(job, "running", "", true, null);
                    // Don't burn all attempts just because signal dropped temporarily
                    if (attempt > 0) attempt--;
                    continue;
                }
                if (attempt == MAX_RETRY_ATTEMPTS - 1) {
                    throw ioe;
                }
                long delayMs = RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)];
                String detail = isEn
                    ? ("Network error, retrying " + (attempt + 2) + "/" + MAX_RETRY_ATTEMPTS + "…")
                    : ("Chyba sítě, opakovaný pokus " + (attempt + 2) + "/" + MAX_RETRY_ATTEMPTS + "…");
                updateJobStatus(job, "retrying", detail, true, null);
                sleepInterruptibly(jobId, delayMs);
            }
        }
        return currentToken;
    }

    private boolean isPhotosApiDisabled(int status, @Nullable String body) {
        if (status != 403 || body == null) return false;
        String lower = body.toLowerCase(Locale.ROOT);
        return lower.contains("service_disabled")
            || lower.contains("has not been used in project")
            || lower.contains("photoslibrary.googleapis.com")
            || lower.contains("insufficient authentication scopes");
    }

    private void waitForNetwork(JSONObject job, boolean isEn) throws CancelledException {
        final String jobId = job.optString("id", "");
        String detail = isEn
            ? "Waiting for network (Wi-Fi or mobile data)…"
            : "Čekám na připojení k síti (Wi-Fi nebo mobilní data)…";
        updateJobStatus(job, "waiting-network", detail, true, null);

        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            final CountDownLatch latch = new CountDownLatch(1);
            ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    if (isNetworkAvailable(SelectraBackgroundService.this)) {
                        latch.countDown();
                    }
                }

                @Override
                public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    if (caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                        latch.countDown();
                    }
                }
            };
            try {
                cm.registerDefaultNetworkCallback(cb);
                while (!isNetworkAvailable(this)) {
                    if (isJobCancelled(jobId) || serviceDestroyed) {
                        throw new CancelledException();
                    }
                    try {
                        latch.await(2500L, TimeUnit.MILLISECONDS);
                    } catch (InterruptedException ie) {
                        if (isJobCancelled(jobId) || serviceDestroyed) {
                            throw new CancelledException();
                        }
                    }
                }
            } catch (CancelledException ce) {
                throw ce;
            } catch (Exception ignored) {
                // Fallback to polling loop below
            } finally {
                try {
                    cm.unregisterNetworkCallback(cb);
                } catch (Exception ignored) {
                }
            }
        }

        while (!isNetworkAvailable(this)) {
            if (isJobCancelled(jobId) || serviceDestroyed) {
                throw new CancelledException();
            }
            sleepInterruptibly(jobId, 2500L);
        }
    }

    private static boolean isNetworkAvailable(Context context) {
        try {
            ConnectivityManager cm = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            Network active = cm.getActiveNetwork();
            if (active == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(active);
            if (caps == null) return false;
            // Explicitly allow Wi-Fi, Cellular (mobile data), Ethernet, VPN
            boolean hasTransport = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                || caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
            return hasTransport && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Exception e) {
            return true;
        }
    }

    private void sleepInterruptibly(String jobId, long totalMs) throws CancelledException {
        long endAt = System.currentTimeMillis() + totalMs;
        while (System.currentTimeMillis() < endAt) {
            if (isJobCancelled(jobId) || serviceDestroyed) {
                throw new CancelledException();
            }
            long step = Math.min(350L, Math.max(50L, endAt - System.currentTimeMillis()));
            try {
                Thread.sleep(step);
            } catch (InterruptedException e) {
                if (isJobCancelled(jobId) || serviceDestroyed) {
                    throw new CancelledException();
                }
            }
        }
    }

    @Nullable
    private String ensureFreshToken(
        String oauthScope,
        String cacheKey,
        @Nullable String accountEmail,
        @Nullable String invalidateToken
    ) {
        String scopedKey = tokenRuntimeKey(accountEmail, cacheKey);
        boolean hasEmail = !scopedKey.equals(cacheKey);
        try {
            if (invalidateToken != null && !invalidateToken.trim().isEmpty() && !"null".equalsIgnoreCase(invalidateToken.trim())) {
                try {
                    GoogleAuthUtil.clearToken(this, invalidateToken.trim());
                } catch (Exception ignored) {
                }
                RUNTIME_TOKENS.remove(scopedKey);
                RUNTIME_TOKENS.remove(cacheKey);
            } else {
                String cached = RUNTIME_TOKENS.get(scopedKey);
                if ((cached == null || cached.trim().isEmpty()) && !hasEmail) {
                    cached = RUNTIME_TOKENS.get(cacheKey);
                }
                if (cached != null && !cached.trim().isEmpty() && !"null".equalsIgnoreCase(cached.trim())) {
                    return cached.trim();
                }
            }

            Account targetAccount = null;
            GoogleSignInAccount last = GoogleSignIn.getLastSignedInAccount(this);
            if (last != null && last.getAccount() != null) {
                if (!hasEmail || last.getEmail() == null || last.getEmail().trim().equalsIgnoreCase(accountEmail.trim())) {
                    targetAccount = last.getAccount();
                }
            }
            if (targetAccount == null && accountEmail != null && !accountEmail.trim().isEmpty() && !"null".equalsIgnoreCase(accountEmail.trim())) {
                targetAccount = new Account(accountEmail.trim(), "com.google");
            }
            if (targetAccount == null) {
                return null;
            }

            String fresh = GoogleAuthUtil.getToken(this, targetAccount, oauthScope);
            if (fresh != null && !fresh.trim().isEmpty() && !"null".equalsIgnoreCase(fresh.trim())) {
                String clean = fresh.trim();
                RUNTIME_TOKENS.put(scopedKey, clean);
                if (!hasEmail) {
                    RUNTIME_TOKENS.put(cacheKey, clean);
                }
                return clean;
            }
        } catch (Exception e) {
            Log.w(TAG, "Silent token refresh failed for " + cacheKey + ": " + e.getMessage());
        }
        return null;
    }

    private HttpResult httpJsonRequest(
        String method,
        String urlStr,
        String bearerToken,
        @Nullable String jsonBody,
        int connectTimeoutMs,
        int readTimeoutMs
    ) throws IOException {
        String currentUrl = urlStr;
        String currentMethod = method;
        String currentBody = jsonBody;

        for (int redirectHop = 0; redirectHop < 3; redirectHop++) {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) URI.create(currentUrl).toURL().openConnection();
                conn.setInstanceFollowRedirects(false);
                // Android's HttpURLConnection supports PATCH on API 21+, use X-HTTP-Method-Override if needed
                if ("PATCH".equalsIgnoreCase(currentMethod)) {
                    try {
                        conn.setRequestMethod("PATCH");
                    } catch (Exception e) {
                        conn.setRequestMethod("POST");
                        conn.setRequestProperty("X-HTTP-Method-Override", "PATCH");
                    }
                } else {
                    conn.setRequestMethod(currentMethod);
                }
                conn.setConnectTimeout(connectTimeoutMs);
                conn.setReadTimeout(readTimeoutMs);
                if (isTrustedGoogleHost(currentUrl) && bearerToken != null && !bearerToken.trim().isEmpty()) {
                    conn.setRequestProperty("Authorization", "Bearer " + bearerToken.trim());
                }
                conn.setRequestProperty("Accept", "application/json");

                if (currentBody != null) {
                    conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                    byte[] bytes = currentBody.getBytes(StandardCharsets.UTF_8);
                    conn.setFixedLengthStreamingMode(bytes.length);
                    try (OutputStream out = conn.getOutputStream()) {
                        out.write(bytes);
                        out.flush();
                    }
                }

                int status = conn.getResponseCode();
                if (isRedirectStatus(status)) {
                    String loc = conn.getHeaderField("Location");
                    if (isAuthRedirectLocation(loc)) {
                        return new HttpResult(401, false, "Auth redirect (HTTP " + status + ")");
                    }
                    if (isTrustedGoogleHost(loc)) {
                        currentUrl = loc;
                        if (status == 303 || (status == 302 && "GET".equalsIgnoreCase(currentMethod))) {
                            currentMethod = "GET";
                            currentBody = null;
                        }
                        continue;
                    }
                    return new HttpResult(status, false, loc != null ? ("Redirect -> " + loc) : "Empty redirect");
                }

                InputStream stream = (status >= 200 && status < 300) ? conn.getInputStream() : conn.getErrorStream();
                String body = readStreamAsUtf8(stream);
                return new HttpResult(status, status >= 200 && status < 300, body);
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        return new HttpResult(302, false, "Too many redirects");
    }

    private static String readStreamAsUtf8(@Nullable InputStream stream) throws IOException {
        if (stream == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        try (InputStream in = stream) {
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private boolean isJobCancelled(String jobId) {
        return CANCELLED_JOB_IDS.contains(jobId);
    }

    private void recordProcessedIds(JSONObject job, List<String> newIds) {
        if (newIds == null || newIds.isEmpty()) return;
        try {
            JSONArray existing = job.optJSONArray("processedIds");
            if (existing == null) existing = new JSONArray();
            Set<String> seen = new HashSet<>();
            for (int i = 0; i < existing.length(); i++) {
                seen.add(existing.optString(i, ""));
            }
            for (String id : newIds) {
                if (id != null && !id.isEmpty() && !seen.contains(id)) {
                    existing.put(id);
                    seen.add(id);
                }
            }
            job.put("processedIds", existing);
        } catch (Exception ignored) {
        }
    }

    private void recalculateJobCounts(JSONObject job) {
        JSONArray items = job.optJSONArray("items");
        int total = items != null ? items.length() : 0;
        int succeeded = 0;
        int failed = 0;
        int skipped = 0;
        if (items != null) {
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it == null) continue;
                String st = it.optString("status", "pending");
                if ("done".equals(st)) succeeded++;
                else if ("failed".equals(st)) failed++;
                else if ("skipped".equals(st)) skipped++;
            }
        }
        try {
            job.put("total", total);
            job.put("succeededCount", succeeded);
            job.put("failedCount", failed);
            job.put("skippedCount", skipped);
            job.put("done", succeeded + failed + skipped);
        } catch (Exception ignored) {
        }
    }

    private void markAllPendingFailed(JSONObject job, String errorMsg) {
        JSONArray items = job.optJSONArray("items");
        if (items == null) return;
        for (int i = 0; i < items.length(); i++) {
            JSONObject it = items.optJSONObject(i);
            if (it == null) continue;
            String st = it.optString("status", "pending");
            if ("pending".equals(st)) {
                try {
                    it.put("status", "failed");
                    it.put("error", errorMsg);
                } catch (Exception ignored) {
                }
            }
        }
    }

    private void updateJobStatus(
        JSONObject job,
        String status,
        String statusDetail,
        boolean forceNotif,
        @Nullable List<String> chunkProcessedIds
    ) {
        try {
            job.put("status", status);
            job.put("statusDetail", statusDetail != null ? statusDetail : "");
        } catch (Exception ignored) {
        }
        persistAndBroadcastJob(job, chunkProcessedIds, forceNotif);
    }

    private void finalizeCancelledJob(JSONObject job) {
        boolean isEn = "en".equalsIgnoreCase(job.optString("lang", "cs"));
        recalculateJobCounts(job);
        try {
            job.put("status", "cancelled");
            job.put("statusDetail", "");
            job.put("completedAtMs", System.currentTimeMillis());
            job.put("summaryMessage", isEn ? "Cancelled by user." : "Zrušeno uživatelem.");
        } catch (Exception ignored) {
        }
        persistAndBroadcastJob(job, null, false);
    }

    private void failJobUnexpectedly(String jobId, @Nullable String msg) {
        if (jobId == null || jobId.isEmpty()) return;
        JSONObject target = null;
        synchronized (STORE_LOCK) {
            JSONArray jobs = readJobsLocked(this);
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject j = jobs.optJSONObject(i);
                if (j != null && jobId.equals(j.optString("id", ""))) {
                    target = j;
                    break;
                }
            }
        }
        if (target != null) {
            boolean isEn = "en".equalsIgnoreCase(target.optString("lang", "cs"));
            markAllPendingFailed(target, msg != null && !msg.isEmpty() ? msg : (isEn ? "Background task failed." : "Úloha na pozadí selhala."));
            finalizeJob(target, isEn);
        }
    }

    private void finalizeJob(JSONObject job, boolean isEn) {
        recalculateJobCounts(job);
        int succeeded = job.optInt("succeededCount", 0);
        int failed = job.optInt("failedCount", 0);
        int skipped = job.optInt("skippedCount", 0);
        String kind = job.optString("kind", "");
        String targetLabel = job.optString("targetDisplayLabel", job.optString("subfolderName", ""));
        String sourceKind = job.optString("sourceKind", "local");

        String finalStatus;
        if (failed > 0) {
            finalStatus = (succeeded > 0 || skipped > 0) ? "partial" : "error";
        } else {
            finalStatus = "done";
        }

        String summary = buildSummaryMessage(kind, sourceKind, targetLabel, succeeded, failed, skipped, isEn);

        try {
            job.put("status", finalStatus);
            job.put("statusDetail", "");
            job.put("completedAtMs", System.currentTimeMillis());
            job.put("summaryMessage", summary);
        } catch (Exception ignored) {
        }

        if ("local".equals(sourceKind) && succeeded > 0) {
            SelectraNativePlugin.invalidateGalleryCache();
        }
        persistAndBroadcastJob(job, null, false);
        postResultNotification(job, isEn);
    }

    private String buildSummaryMessage(
        String kind,
        String sourceKind,
        String targetLabel,
        int succeeded,
        int failed,
        int skipped,
        boolean isEn
    ) {
        String noun = formatFileNoun(succeeded, isEn);
        String base;
        if (succeeded > 0) {
            if ("google-photos".equals(kind)) {
                base = isEn
                    ? ("Uploaded " + succeeded + " " + noun + " to Google Photos" + (targetLabel.isEmpty() ? "." : " (" + targetLabel + ")."))
                    : ("Nahráno do Google Fotek" + (targetLabel.isEmpty() ? "" : " (" + targetLabel + ")") + ": " + succeeded + " " + noun + ".");
            } else if ("delete-permanent".equals(kind)) {
                base = isEn
                    ? ("Permanently deleted " + succeeded + " " + noun + ".")
                    : ("Trvale smazáno: " + succeeded + " " + noun + ".");
            } else if ("delete-trash".equals(kind)) {
                base = "drive".equals(sourceKind)
                    ? (isEn ? ("Moved " + succeeded + " " + noun + " to Google Drive Trash.") : ("Přesunuto do koše Google Disku: " + succeeded + " " + noun + "."))
                    : (isEn ? ("Moved " + succeeded + " " + noun + " to \"_Vyrazene\".") : ("Přesunuto do „_Vyrazene“: " + succeeded + " " + noun + "."));
            } else if ("export-move".equals(kind)) {
                base = isEn
                    ? ("Moved " + succeeded + " " + noun + " to \"" + targetLabel + "\".")
                    : ("Přesunuto do „" + targetLabel + "“: " + succeeded + " " + noun + ".");
            } else {
                base = isEn
                    ? ("Copied " + succeeded + " " + noun + " to \"" + targetLabel + "\".")
                    : ("Zkopírováno do „" + targetLabel + "“: " + succeeded + " " + noun + ".");
            }
        } else if (skipped > 0 && failed == 0) {
            base = isEn
                ? ("All " + skipped + " files already existed at destination.")
                : ("Všech " + skipped + " souborů už v cíli existovalo.");
        } else {
            base = isEn ? "No files were processed." : "Žádné soubory nebyly zpracovány.";
        }

        if (failed > 0) {
            String errPart = isEn
                ? (" (" + failed + " failed)")
                : (" (" + failed + " selhalo)");
            return base + errPart;
        }
        return base;
    }

    private static String formatFileNoun(int count, boolean isEn) {
        if (isEn) return count == 1 ? "file" : "files";
        int mod10 = count % 10;
        int mod100 = count % 100;
        if (count == 1) return "soubor";
        if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return "soubory";
        return "souborů";
    }

    private void persistAndBroadcastJob(
        JSONObject updatedJob,
        @Nullable List<String> chunkProcessedIds,
        boolean updateNotif
    ) {
        recalculateJobCounts(updatedJob);
        String jobId = updatedJob.optString("id", "");
        String nextStatus = updatedJob.optString("status", "");
        if (isJobCancelled(jobId) && !isTerminalStatus(nextStatus)) {
            return;
        }
        JSONArray snapshot;
        synchronized (STORE_LOCK) {
            JSONArray jobs = readJobsLocked(this);
            boolean replaced = false;
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject existing = jobs.optJSONObject(i);
                if (existing != null && jobId.equals(existing.optString("id", ""))) {
                    try {
                        jobs.put(i, new JSONObject(updatedJob.toString()));
                        replaced = true;
                    } catch (Exception ignored) {
                    }
                    break;
                }
            }
            if (!replaced) {
                try {
                    jobs.put(new JSONObject(updatedJob.toString()));
                } catch (Exception ignored) {
                }
            }
            trimHistoryLocked(jobs);
            writeJobsLocked(this, jobs);
            snapshot = buildPublicJobsSnapshot(jobs);
        }

        if (updateNotif && !isTerminalStatus(nextStatus)) {
            refreshAggregateNotification(updatedJob, 0, true);
        }

        JSONObject meta = null;
        if (chunkProcessedIds != null && !chunkProcessedIds.isEmpty()) {
            meta = new JSONObject();
            try {
                meta.put("jobId", jobId);
                meta.put("kind", updatedJob.optString("kind", ""));
                meta.put("folderId", updatedJob.optString("folderId", ""));
                JSONArray idsArr = new JSONArray();
                for (String id : chunkProcessedIds) idsArr.put(id);
                meta.put("chunkProcessedIds", idsArr);
            } catch (Exception ignored) {
            }
        }
        notifyStateListener(snapshot, meta);
    }

    private void updateInterimProgressNotification(JSONObject job, int uncommittedCount) {
        recalculateJobCounts(job);
        refreshAggregateNotification(job, uncommittedCount, false);
    }

    private void maybeUpdateOngoingNotification(JSONObject job, boolean force) {
        refreshAggregateNotification(job, 0, force);
    }

    private void refreshAggregateNotification(@Nullable JSONObject focusJob, int focusUncommitted, boolean force) {
        long now = System.currentTimeMillis();
        long prev = lastNotificationUpdateMs.get();
        if (!force && (now - prev < 400L)) return;
        lastNotificationUpdateMs.set(now);
        Notification notif = buildAggregateOngoingNotification(focusJob, focusUncommitted);
        postOngoingNotification(notif);
    }

    private Notification buildAggregateOngoingNotification(@Nullable JSONObject focusJob, int focusUncommitted) {
        List<JSONObject> activeJobs = new ArrayList<>();
        String focusId = focusJob != null ? focusJob.optString("id", "") : "";
        synchronized (STORE_LOCK) {
            JSONArray jobs = readJobsLocked(this);
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject j = jobs.optJSONObject(i);
                if (j == null) continue;
                String st = j.optString("status", "");
                String jid = j.optString("id", "");
                if (!isTerminalStatus(st) && !isJobCancelled(jid)) {
                    if (focusJob != null && !focusId.isEmpty() && focusId.equals(jid)) {
                        activeJobs.add(focusJob);
                    } else {
                        activeJobs.add(j);
                    }
                }
            }
        }
        if (activeJobs.isEmpty() && focusJob != null && !isTerminalStatus(focusJob.optString("status", ""))) {
            activeJobs.add(focusJob);
        }

        if (activeJobs.isEmpty()) {
            return buildOngoingNotification(
                "Selectra",
                "Připravuji úlohy na pozadí…",
                0,
                0,
                null,
                false,
                null,
                null
            );
        }

        // Put currently running/retrying/waiting-network job first, followed by queued jobs in FIFO order
        JSONObject primary = null;
        List<JSONObject> queuedList = new ArrayList<>();
        for (JSONObject j : activeJobs) {
            String st = j.optString("status", "queued");
            if (primary == null && !"queued".equals(st)) {
                primary = j;
            } else {
                queuedList.add(j);
            }
        }
        if (primary == null) {
            primary = activeJobs.get(0);
            queuedList = activeJobs.size() > 1 ? activeJobs.subList(1, activeJobs.size()) : new ArrayList<>();
        }

        boolean isEn = "en".equalsIgnoreCase(primary.optString("lang", "cs"));
        int extra = (focusJob != null && primary.optString("id", "").equals(focusId)) ? focusUncommitted : 0;
        int total = primary.optInt("total", 0);
        int done = Math.min(total, primary.optInt("done", 0) + extra);
        String primaryTitle = primary.optString("title", "Selectra");
        String detail = primary.optString("statusDetail", "");
        String target = primary.optString("subtitle", "");
        String primaryProgressLine;
        if (!detail.isEmpty()) {
            primaryProgressLine = detail;
        } else if (!target.isEmpty()) {
            primaryProgressLine = done + " / " + total + " · " + target;
        } else {
            primaryProgressLine = done + " / " + total;
        }

        if (queuedList.isEmpty()) {
            return buildOngoingNotification(
                primaryTitle,
                primaryProgressLine,
                done,
                total,
                primary.optString("id", ""),
                isEn,
                null,
                null
            );
        }

        int queuedCount = queuedList.size();
        String titleWithQueue = isEn
            ? (primaryTitle + " · +" + queuedCount + " queued")
            : (primaryTitle + " · +" + queuedCount + " ve frontě");

        JSONObject nextQueued = queuedList.get(0);
        String nextTitle = nextQueued.optString("title", "Selectra");
        int nextTotal = nextQueued.optInt("total", 0);
        String nextLabel = nextTotal > 0 ? (nextTitle + " (" + nextTotal + ")") : nextTitle;
        String compactText = isEn
            ? (done + "/" + total + " · Next: " + nextLabel)
            : (done + "/" + total + " · Další: " + nextLabel);

        List<String> inboxLines = new ArrayList<>();
        inboxLines.add(
            (isEn ? "Running: " : "Probíhá: ")
                + primaryTitle + " (" + done + "/" + total + ")"
        );
        int maxLines = Math.min(queuedList.size(), 4);
        for (int i = 0; i < maxLines; i++) {
            JSONObject q = queuedList.get(i);
            String qTitle = q.optString("title", "Selectra");
            int qTotal = q.optInt("total", 0);
            String qSub = q.optString("subtitle", "");
            StringBuilder line = new StringBuilder();
            line.append(isEn ? ("Queue #" + (i + 1) + ": ") : ((i + 1) + ". ve frontě: "));
            line.append(qTitle);
            if (qTotal > 0) {
                line.append(" (").append(qTotal).append(" ").append(formatFileNoun(qTotal, isEn)).append(")");
            }
            if (!qSub.isEmpty()) {
                line.append(" · ").append(qSub);
            }
            inboxLines.add(line.toString());
        }
        if (queuedList.size() > maxLines) {
            int more = queuedList.size() - maxLines;
            inboxLines.add(isEn ? ("… and " + more + " more in queue") : ("… a další " + more + " ve frontě"));
        }

        String summaryText = isEn
            ? (queuedCount + (queuedCount == 1 ? " task waiting in queue" : " tasks waiting in queue"))
            : (queuedCount == 1
                ? "Ve frontě čeká 1 další proces"
                : (queuedCount >= 2 && queuedCount <= 4
                    ? ("Ve frontě čekají " + queuedCount + " další procesy")
                    : ("Ve frontě čeká " + queuedCount + " dalších procesů")));

        return buildOngoingNotification(
            titleWithQueue,
            compactText,
            done,
            total,
            primary.optString("id", ""),
            isEn,
            inboxLines,
            summaryText
        );
    }

    private void postOngoingNotification(Notification notification) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID_PROGRESS, notification);
            }
        } catch (Exception ignored) {
        }
    }

    private Notification buildOngoingNotification(
        String title,
        String contentText,
        int done,
        int total,
        @Nullable String jobId,
        boolean isEn,
        @Nullable List<String> inboxLines,
        @Nullable String inboxSummary
    ) {
        int immutableFlag = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        openIntent.putExtra(EXTRA_OPEN_TAB, TAB_MENU_PROCESSES);
        PendingIntent openPi = PendingIntent.getActivity(
            this,
            42010,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | immutableFlag
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_PROGRESS_ID)
            .setSmallIcon(R.drawable.ic_stat_selectra)
            .setColor(0xFFF59E0B)
            .setContentTitle(title)
            .setContentText(contentText)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setContentIntent(openPi);

        if (inboxLines != null && !inboxLines.isEmpty()) {
            NotificationCompat.InboxStyle inbox = new NotificationCompat.InboxStyle();
            inbox.setBigContentTitle(title);
            for (String line : inboxLines) {
                inbox.addLine(line);
            }
            if (inboxSummary != null && !inboxSummary.isEmpty()) {
                inbox.setSummaryText(inboxSummary);
            }
            builder.setStyle(inbox);
        }

        if (total > 0) {
            builder.setProgress(total, Math.min(done, total), false);
        } else {
            builder.setProgress(0, 0, true);
        }

        if (jobId != null && !jobId.isEmpty()) {
            Intent cancelIntent = new Intent(this, SelectraBackgroundService.class);
            cancelIntent.setAction(ACTION_CANCEL_JOB);
            cancelIntent.putExtra(EXTRA_JOB_ID, jobId);
            PendingIntent cancelPi = PendingIntent.getService(
                this,
                42011,
                cancelIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | immutableFlag
            );
            builder.addAction(0, isEn ? "Cancel" : "Zrušit", cancelPi);
        }

        return builder.build();
    }

    private void postResultNotification(JSONObject job, boolean isEn) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            String jobId = optCleanString(job, "id", "");
            String status = optCleanString(job, "status", "done");
            int failedCount = job.optInt("failedCount", 0);
            String jobTitle = optCleanString(job, "title", "Selectra");
            String summary = optCleanString(job, "summaryMessage", "");

            String firstFailureReason = "";
            if (failedCount > 0) {
                JSONArray items = job.optJSONArray("items");
                if (items != null) {
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject it = items.optJSONObject(i);
                        if (it != null && "failed".equals(optCleanString(it, "status", ""))) {
                            String err = optCleanString(it, "error", "");
                            if (!err.isEmpty()) {
                                firstFailureReason = err;
                                break;
                            }
                        }
                    }
                }
            }
            String expandedBody = !firstFailureReason.isEmpty()
                ? (summary + "\n" + firstFailureReason)
                : summary;

            String notifTitle;
            if ("done".equals(status)) {
                notifTitle = (isEn ? "Completed · " : "Dokončeno · ") + jobTitle;
            } else if ("partial".equals(status)) {
                notifTitle = (isEn ? "Finished with errors · " : "Dokončeno s chybami · ") + jobTitle;
            } else {
                notifTitle = (isEn ? "Task failed · " : "Úloha selhala · ") + jobTitle;
            }

            int immutableFlag = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;

            Intent openIntent = new Intent(this, MainActivity.class);
            openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            openIntent.putExtra(EXTRA_OPEN_TAB, TAB_MENU_PROCESSES);
            PendingIntent openPi = PendingIntent.getActivity(
                this,
                resultNotificationId(jobId),
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | immutableFlag
            );

            NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_RESULT_ID)
                .setSmallIcon(R.drawable.ic_stat_selectra)
                .setColor(failedCount > 0 ? 0xFFF43F5E : 0xFF10B981)
                .setContentTitle(notifTitle)
                .setContentText(summary)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(expandedBody))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setContentIntent(openPi);

            if (failedCount > 0 && !jobId.isEmpty()) {
                Intent retryIntent = new Intent(this, SelectraBackgroundService.class);
                retryIntent.setAction(ACTION_RETRY_JOB);
                retryIntent.putExtra(EXTRA_JOB_ID, jobId);
                PendingIntent retryPi = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? PendingIntent.getForegroundService(
                        this,
                        resultNotificationId(jobId) + 5000,
                        retryIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT | immutableFlag
                    )
                    : PendingIntent.getService(
                        this,
                        resultNotificationId(jobId) + 5000,
                        retryIntent,
                        PendingIntent.FLAG_UPDATE_CURRENT | immutableFlag
                    );
                builder.addAction(0, isEn ? "Retry failed" : "Zkusit znovu", retryPi);
            }

            nm.notify(resultNotificationId(jobId), builder.build());
        } catch (Exception e) {
            Log.w(TAG, "Failed to post result notification: " + e.getMessage());
        }
    }

    private void ensureNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel progressChannel = new NotificationChannel(
            CHANNEL_PROGRESS_ID,
            "Průběh procesů na pozadí",
            NotificationManager.IMPORTANCE_LOW
        );
        progressChannel.setDescription("Živý ukazatel nahrávání na Google Fotky, mazání a přenosů na pozadí.");
        progressChannel.setShowBadge(false);
        nm.createNotificationChannel(progressChannel);

        NotificationChannel resultChannel = new NotificationChannel(
            CHANNEL_RESULT_ID,
            "Dokončené úlohy a chyby",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        resultChannel.setDescription("Upozornění po dokončení nebo chybě úlohy na pozadí.");
        nm.createNotificationChannel(resultChannel);
    }

    private static int resultNotificationId(String jobId) {
        return NOTIFICATION_ID_RESULT_BASE + Math.abs((jobId != null ? jobId : "job").hashCode() % 1000);
    }

    private static boolean isTerminalStatus(String status) {
        return "done".equals(status)
            || "partial".equals(status)
            || "error".equals(status)
            || "cancelled".equals(status);
    }

    private static JSONArray readJobsLocked(Context context) {
        if (cachedJobs != null) {
            try {
                return new JSONArray(cachedJobs.toString());
            } catch (Exception ignored) {
                return new JSONArray();
            }
        }
        File file = new File(context.getFilesDir(), JOBS_FILE_NAME);
        if (!file.exists()) {
            cachedJobs = new JSONArray();
            return new JSONArray();
        }
        try (FileInputStream in = new FileInputStream(file)) {
            String raw = readStreamAsUtf8(in);
            JSONArray loaded = raw.trim().isEmpty() ? new JSONArray() : new JSONArray(raw);
            cachedJobs = new JSONArray(loaded.toString());
            return loaded;
        } catch (Exception e) {
            cachedJobs = new JSONArray();
            return new JSONArray();
        }
    }

    private static void writeJobsLocked(Context context, JSONArray jobs) {
        String serialized = jobs.toString();
        byte[] bytes = serialized.getBytes(StandardCharsets.UTF_8);
        File file = new File(context.getFilesDir(), JOBS_FILE_NAME);
        File tmp = new File(context.getFilesDir(), JOBS_FILE_NAME + ".tmp");
        boolean tmpWritten = false;
        try {
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(bytes);
                out.flush();
                out.getFD().sync();
                tmpWritten = true;
            }
            if (tmpWritten && !tmp.renameTo(file)) {
                try (FileOutputStream direct = new FileOutputStream(file)) {
                    direct.write(bytes);
                    direct.flush();
                    direct.getFD().sync();
                }
                if (tmp.exists()) {
                    tmp.delete();
                }
            }
            cachedJobs = new JSONArray(serialized);
        } catch (Exception e) {
            Log.e(TAG, "Failed to persist background jobs: " + e.getMessage());
            if (tmp.exists()) tmp.delete();
        }
    }

    private static void trimHistoryLocked(JSONArray jobs) {
        List<JSONObject> active = new ArrayList<>();
        List<JSONObject> finished = new ArrayList<>();
        for (int i = 0; i < jobs.length(); i++) {
            JSONObject job = jobs.optJSONObject(i);
            if (job == null) continue;
            if (isTerminalStatus(job.optString("status", ""))) {
                // Compact terminal jobs: strip heavy items (keeping only failed items for retry)
                try {
                    if (job.optInt("failedCount", 0) <= 0) {
                        job.put("items", new JSONArray());
                    } else {
                        JSONArray items = job.optJSONArray("items");
                        if (items != null) {
                            JSONArray keptFailed = new JSONArray();
                            for (int j = 0; j < items.length(); j++) {
                                JSONObject it = items.optJSONObject(j);
                                if (it != null && "failed".equals(it.optString("status", ""))) {
                                    keptFailed.put(it);
                                }
                            }
                            job.put("items", keptFailed);
                        }
                    }
                } catch (Exception ignored) {
                }
                finished.add(job);
            } else {
                active.add(job);
            }
        }
        if (finished.size() <= MAX_HISTORY_JOBS) return;
        int dropCount = finished.size() - MAX_HISTORY_JOBS;
        List<JSONObject> trimmedFinished = finished.subList(dropCount, finished.size());
        while (jobs.length() > 0) {
            jobs.remove(jobs.length() - 1);
        }
        for (JSONObject j : trimmedFinished) jobs.put(j);
        for (JSONObject j : active) jobs.put(j);
    }

    private static JSONArray buildPublicJobsSnapshot(JSONArray internalJobs) {
        JSONArray out = new JSONArray();
        for (int i = 0; i < internalJobs.length(); i++) {
            JSONObject job = internalJobs.optJSONObject(i);
            if (job == null) continue;
            out.put(buildPublicJobView(job));
        }
        return out;
    }

    private static JSONObject buildPublicJobView(JSONObject job) {
        JSONObject view = new JSONObject();
        try {
            view.put("id", job.optString("id", ""));
            view.put("kind", job.optString("kind", ""));
            view.put("sourceKind", job.optString("sourceKind", "local"));
            view.put("folderId", job.optString("folderId", ""));
            view.put("title", job.optString("title", ""));
            view.put("subtitle", job.optString("subtitle", ""));
            view.put("status", job.optString("status", "queued"));
            view.put("statusDetail", job.optString("statusDetail", ""));
            view.put("done", job.optInt("done", 0));
            view.put("total", job.optInt("total", 0));
            view.put("succeededCount", job.optInt("succeededCount", 0));
            view.put("failedCount", job.optInt("failedCount", 0));
            view.put("skippedCount", job.optInt("skippedCount", 0));
            view.put("summaryMessage", job.optString("summaryMessage", ""));
            view.put("createdAtMs", job.optLong("createdAtMs", 0L));
            view.put("completedAtMs", job.optLong("completedAtMs", 0L));
            view.put("nativeManaged", true);

            JSONArray processedIds = job.optJSONArray("processedIds");
            view.put("processedIds", processedIds != null ? new JSONArray(processedIds.toString()) : new JSONArray());

            JSONArray failedItems = new JSONArray();
            JSONArray items = job.optJSONArray("items");
            if (items != null) {
                for (int i = 0; i < items.length(); i++) {
                    JSONObject it = items.optJSONObject(i);
                    if (it != null && "failed".equals(it.optString("status", ""))) {
                        JSONObject f = new JSONObject();
                        f.put("id", it.optString("id", ""));
                        f.put("name", it.optString("name", "photo"));
                        f.put("error", it.optString("error", ""));
                        failedItems.put(f);
                    }
                }
            }
            view.put("failedItems", failedItems);
        } catch (Exception ignored) {
        }
        return view;
    }

    private static void notifyStateListener(JSONArray snapshot, @Nullable JSONObject meta) {
        StateListener l = stateListener;
        if (l != null) {
            try {
                l.onJobsUpdated(snapshot, meta);
            } catch (Exception ignored) {
            }
        }
    }

    private static String cleanErrorMessage(Exception e, String fallback) {
        if (e == null) return fallback;
        String m = e.getMessage();
        if (m == null || m.trim().isEmpty()) return fallback;
        if (m.length() > 260) return m.substring(0, 260) + "…";
        return m;
    }

    private static class PendingPhotoCommit {
        final JSONObject item;
        final String uploadToken;
        final String fileName;

        PendingPhotoCommit(JSONObject item, String uploadToken, String fileName) {
            this.item = item;
            this.uploadToken = uploadToken;
            this.fileName = fileName;
        }
    }

    private static class HttpResult {
        final int status;
        final boolean ok;
        final String body;

        HttpResult(int status, boolean ok, String body) {
            this.status = status;
            this.ok = ok;
            this.body = body;
        }
    }

    private static class HttpStatusException extends Exception {
        final int status;
        final String body;

        HttpStatusException(int status, String body) {
            super("HTTP " + status + (body != null && !body.isEmpty() ? ": " + body : ""));
            this.status = status;
            this.body = body != null ? body : "";
        }
    }

    private static class NonRetryableException extends Exception {
        NonRetryableException(String message) {
            super(message);
        }
    }

    private static class ApiDisabledException extends Exception {
        ApiDisabledException(String message) {
            super(message);
        }
    }

    private static class CancelledException extends Exception {
        CancelledException() {
            super("Cancelled");
        }
    }
}
