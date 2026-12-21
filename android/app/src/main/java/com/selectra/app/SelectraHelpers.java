package com.selectra.app;

import java.io.File;
import java.io.IOException;
import java.net.URI;
import java.net.URL;
import java.util.Arrays;
import java.util.Calendar;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Pure JVM helper utilities for Selectra's native Android layer.
 * Kept free of Android framework dependencies so core security, sorting,
 * and bounds checks can run directly in host JUnit tests.
 */
final class SelectraHelpers {

    private static final Set<String> RAW_EXTENSIONS = new HashSet<>(Arrays.asList(
        "cr3", "cr2", "crw", "nef", "nrw", "arw", "sr2", "srf", "dng",
        "raf", "orf", "rw2", "pef", "raw", "rwl", "iiq", "3fr"
    ));

    private static final Set<String> GALLERY_IGNORED_DIRS = new HashSet<>(Arrays.asList(
        "liked", "_vyrazene", "_trash", ".trash", ".trashed",
        "lost.dir", "system volume information", ".android_secure"
    ));

    private static final Set<String> ROOT_SKIP_DIRS = new HashSet<>(Arrays.asList(
        "alarms", "audiobooks", "music", "notifications",
        "podcasts", "recordings", "ringtones"
    ));

    private SelectraHelpers() {
    }

    /**
     * Transitive total-order comparator for photo entries.
     * Buckets timestamps into 4-second windows (descending) so bursts stay grouped
     * and ties break deterministically by case-insensitive then exact filename.
     */
    static int comparePhotoEntries(long ta, String nameA, long tb, String nameB) {
        long bucketA = ta > 0L ? (ta / 4000L) : 0L;
        long bucketB = tb > 0L ? (tb / 4000L) : 0L;
        if (bucketA != bucketB) {
            return Long.compare(bucketB, bucketA);
        }
        String na = nameA != null ? nameA : "";
        String nb = nameB != null ? nameB : "";
        int cmp = na.compareToIgnoreCase(nb);
        return cmp != 0 ? cmp : na.compareTo(nb);
    }

    /**
     * Resolves a direct child name under baseDir while rejecting path separators,
     * traversal segments (".", ".."), null bytes, and canonical-path escapes.
     */
    static File resolveSafeChild(File baseDir, String childName) {
        if (baseDir == null || childName == null) {
            return null;
        }
        String trimmed = childName.trim();
        if (trimmed.isEmpty()
            || ".".equals(trimmed)
            || "..".equals(trimmed)
            || trimmed.indexOf('/') >= 0
            || trimmed.indexOf('\\') >= 0
            || trimmed.indexOf('\0') >= 0) {
            return null;
        }
        try {
            String baseCanonical = baseDir.getCanonicalPath();
            String basePrefix = baseCanonical.endsWith(File.separator)
                ? baseCanonical
                : baseCanonical + File.separator;
            File candidate = new File(baseDir, trimmed);
            String candidateCanonical = candidate.getCanonicalPath();
            if (!candidateCanonical.startsWith(basePrefix)) {
                return null;
            }
            return candidate;
        } catch (IOException e) {
            return null;
        }
    }

    /**
     * Validates that an APK update URL (or redirect target) uses HTTPS and points
     * to GitHub or GitHub's release asset CDN.
     */
    static boolean isAllowedApkUpdateUrl(String urlStr) {
        if (urlStr == null || urlStr.trim().isEmpty()) {
            return false;
        }
        try {
            URL url = URI.create(urlStr.trim()).toURL();
            if (!"https".equalsIgnoreCase(url.getProtocol())) {
                return false;
            }
            String host = url.getHost();
            if (host == null || host.isEmpty()) {
                return false;
            }
            String lower = host.toLowerCase(Locale.ROOT);
            return "github.com".equals(lower)
                || lower.endsWith(".github.com")
                || lower.endsWith(".githubusercontent.com");
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Strict GitHub host check for attaching Authorization bearer tokens.
     * Prevents matching lookalike domains such as evilgithub.com.
     */
    static boolean isGitHubTokenHost(String host) {
        if (host == null || host.isEmpty()) {
            return false;
        }
        String lower = host.toLowerCase(Locale.ROOT);
        return "github.com".equals(lower) || lower.endsWith(".github.com");
    }

    /**
     * Validates external browser launch URLs to http/https schemes only.
     */
    static boolean isAllowedExternalHttpUrl(String urlStr) {
        if (urlStr == null || urlStr.trim().isEmpty()) {
            return false;
        }
        try {
            URI uri = URI.create(urlStr.trim());
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null || host.isEmpty()) {
                return false;
            }
            String lower = scheme.toLowerCase(Locale.ROOT);
            return "https".equals(lower) || "http".equals(lower);
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Computes a bounded inclusive byte-range length without signed long overflow
     * (for example when end == Long.MAX_VALUE and start == 0).
     */
    static int computeSafeSliceLength(long start, long end, long capBytes) {
        if (end < start || capBytes <= 0L) {
            return 0;
        }
        long diff = end - start;
        if (diff >= capBytes) {
            return (int) Math.min(capBytes, Integer.MAX_VALUE);
        }
        return (int) Math.min(diff + 1L, Integer.MAX_VALUE);
    }

    /**
     * Escapes a Google Drive query string literal (backslash first, then single quote).
     */
    static String escapeDriveQueryLiteral(String raw) {
        if (raw == null) {
            return "";
        }
        return raw.replace("\\", "\\\\").replace("'", "\\'");
    }

    /**
     * Checks whether a file extension corresponds to a camera RAW format.
     */
    static boolean isRawExtension(String ext) {
        if (ext == null || ext.isEmpty()) {
            return false;
        }
        String clean = ext.trim().toLowerCase(Locale.ROOT);
        if (clean.startsWith(".")) {
            clean = clean.substring(1);
        }
        return RAW_EXTENSIONS.contains(clean);
    }

    /**
     * Determines whether a directory should be skipped during gallery album scanning.
     * Allows Android/media (e.g. WhatsApp media) while skipping Android/data, Android/obb,
     * hidden directories, Selectra output/trash folders, and root audio/system directories.
     */
    static boolean shouldSkipGalleryDir(String dirName, String parentRelPath) {
        if (dirName == null) {
            return true;
        }
        String trimmed = dirName.trim();
        if (trimmed.isEmpty() || trimmed.startsWith(".")) {
            return true;
        }
        String lower = trimmed.toLowerCase(Locale.ROOT);
        if (GALLERY_IGNORED_DIRS.contains(lower)) {
            return true;
        }
        String parent = parentRelPath == null ? "" : parentRelPath.trim();
        if (parent.isEmpty()) {
            return ROOT_SKIP_DIRS.contains(lower);
        }
        if ("android".equalsIgnoreCase(parent)) {
            return !"media".equals(lower);
        }
        return false;
    }

    /**
     * Transitive total-order comparator for gallery albums.
     * Primary Camera album comes first, then newest modified, then larger photo count,
     * then case-insensitive ascending name and exact name.
     */
    static int compareGalleryAlbums(
        boolean aIsCamera,
        long aLatestMs,
        int aCount,
        String aName,
        boolean bIsCamera,
        long bLatestMs,
        int bCount,
        String bName
    ) {
        if (aIsCamera != bIsCamera) {
            return aIsCamera ? -1 : 1;
        }
        if (aLatestMs != bLatestMs) {
            return Long.compare(bLatestMs, aLatestMs);
        }
        if (aCount != bCount) {
            return Integer.compare(bCount, aCount);
        }
        String na = aName != null ? aName : "";
        String nb = bName != null ? bName : "";
        int cmp = na.compareToIgnoreCase(nb);
        return cmp != 0 ? cmp : na.compareTo(nb);
    }

    /**
     * Computes a clamped start index for a window of size maxWindow centered on anchorIndex.
     */
    static int computeCenteredWindowStart(int totalSize, int anchorIndex, int maxWindow) {
        if (totalSize <= 0 || maxWindow <= 0 || totalSize <= maxWindow || anchorIndex < 0) {
            return 0;
        }
        int start = anchorIndex - (maxWindow / 2);
        return Math.max(0, Math.min(start, totalSize - maxWindow));
    }

    /**
     * Formats an epoch timestamp as a local-timezone YYYY-MM key, or empty string if <= 0.
     */
    static String formatYearMonthKey(long epochMs) {
        if (epochMs <= 0L) {
            return "";
        }
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(epochMs);
        int year = cal.get(Calendar.YEAR);
        int month = cal.get(Calendar.MONTH) + 1;
        return String.format(Locale.US, "%04d-%02d", year, month);
    }
}
