package com.selectra.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class SelectraHelpersTest {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static final class Entry {
        final long ts;
        final String name;

        Entry(long ts, String name) {
            this.ts = ts;
            this.name = name;
        }
    }

    @Test
    public void comparePhotoEntriesSatisfiesTimSortTransitivityOnBursts() {
        List<Entry> entries = new ArrayList<>();
        long base = 1_700_000_000_000L;
        // 200 burst photos spaced 1.5 s to 3 s apart (would break non-transitive delta comparators)
        for (int i = 0; i < 200; i++) {
            long step = (i % 3 == 0) ? 1500L : (i % 3 == 1 ? 2200L : 3000L);
            base += step;
            entries.add(new Entry(base, String.format("DSC_%04d.JPG", 200 - i)));
        }
        Collections.reverse(entries);

        // Must not throw IllegalArgumentException: Comparison method violates its general contract!
        Collections.sort(entries, (a, b) ->
            SelectraHelpers.comparePhotoEntries(a.ts, a.name, b.ts, b.name));

        // Verify antisymmetry and reflexivity across sorted sample pairs
        for (int i = 0; i < entries.size(); i += 10) {
            Entry a = entries.get(i);
            assertEquals(0, SelectraHelpers.comparePhotoEntries(a.ts, a.name, a.ts, a.name));
            for (int j = i + 1; j < entries.size(); j += 10) {
                Entry b = entries.get(j);
                int ab = SelectraHelpers.comparePhotoEntries(a.ts, a.name, b.ts, b.name);
                int ba = SelectraHelpers.comparePhotoEntries(b.ts, b.name, a.ts, a.name);
                assertEquals(Integer.signum(ab), -Integer.signum(ba));
                assertTrue(ab <= 0);
            }
        }
    }

    @Test
    public void resolveSafeChildBlocksTraversalAndAllowsNormalSubfolders() throws IOException {
        File root = tempFolder.newFolder("photos");
        assertNull(SelectraHelpers.resolveSafeChild(root, ".."));
        assertNull(SelectraHelpers.resolveSafeChild(root, "../escape"));
        assertNull(SelectraHelpers.resolveSafeChild(root, "a/b"));
        assertNull(SelectraHelpers.resolveSafeChild(root, "shared-/../.."));
        assertNull(SelectraHelpers.resolveSafeChild(root, "bad\0name"));
        assertNull(SelectraHelpers.resolveSafeChild(root, "a\\b"));
        assertNull(SelectraHelpers.resolveSafeChild(root, "."));
        assertNull(SelectraHelpers.resolveSafeChild(root, "   "));

        File liked = SelectraHelpers.resolveSafeChild(root, "Liked");
        assertNotNull(liked);
        assertEquals(new File(root, "Liked").getCanonicalPath(), liked.getCanonicalPath());

        File toDelete = SelectraHelpers.resolveSafeChild(root, "Ke smazání");
        assertNotNull(toDelete);
        assertEquals(new File(root, "Ke smazání").getCanonicalPath(), toDelete.getCanonicalPath());
        assertFalse(Files.exists(toDelete.toPath()));
    }

    @Test
    public void urlAndTokenHostChecksEnforceStrictHttpsAndHosts() {
        assertTrue(SelectraHelpers.isAllowedApkUpdateUrl(
            "https://github.com/jachymar/PhotoSelectApp/releases/download/v1.8.0/Selectra.apk"));
        assertTrue(SelectraHelpers.isAllowedApkUpdateUrl(
            "https://objects.githubusercontent.com/github-production-release-asset/123"));
        assertFalse(SelectraHelpers.isAllowedApkUpdateUrl(
            "http://github.com/jachymar/PhotoSelectApp/releases/download/v1.8.0/Selectra.apk"));
        assertFalse(SelectraHelpers.isAllowedApkUpdateUrl("https://evilgithub.com/Selectra.apk"));
        assertFalse(SelectraHelpers.isAllowedApkUpdateUrl("https://example.com/Selectra.apk"));

        assertTrue(SelectraHelpers.isGitHubTokenHost("github.com"));
        assertTrue(SelectraHelpers.isGitHubTokenHost("api.github.com"));
        assertFalse(SelectraHelpers.isGitHubTokenHost("evilgithub.com"));
        assertFalse(SelectraHelpers.isGitHubTokenHost("objects.githubusercontent.com"));

        assertTrue(SelectraHelpers.isAllowedExternalHttpUrl("https://github.com/jachymar/PhotoSelectApp"));
        assertTrue(SelectraHelpers.isAllowedExternalHttpUrl("http://example.com"));
        assertFalse(SelectraHelpers.isAllowedExternalHttpUrl("file:///etc/passwd"));
        assertFalse(SelectraHelpers.isAllowedExternalHttpUrl("javascript:alert(1)"));
        assertFalse(SelectraHelpers.isAllowedExternalHttpUrl("intent://foo#Intent;end"));
    }

    @Test
    public void computeSafeSliceLengthHandlesLongMaxValueWithoutOverflow() {
        assertEquals(4096, SelectraHelpers.computeSafeSliceLength(0L, Long.MAX_VALUE, 4096L));
        assertEquals(1024, SelectraHelpers.computeSafeSliceLength(10L, Long.MAX_VALUE, 1024L));
        assertEquals(11, SelectraHelpers.computeSafeSliceLength(10L, 20L, 1024L));
        assertEquals(0, SelectraHelpers.computeSafeSliceLength(20L, 10L, 1024L));
        assertEquals(1, SelectraHelpers.computeSafeSliceLength(5L, 5L, 1024L));
    }

    @Test
    public void escapeDriveQueryLiteralEscapesBackslashBeforeQuote() {
        assertEquals("O\\\\\\'Brien", SelectraHelpers.escapeDriveQueryLiteral("O\\'Brien"));
        assertEquals("Dovolená \\'26\\\\RAW", SelectraHelpers.escapeDriveQueryLiteral("Dovolená '26\\RAW"));
    }

    @Test
    public void isRawExtensionDetectsCameraRawFormatsOnly() {
        assertTrue(SelectraHelpers.isRawExtension("CR3"));
        assertTrue(SelectraHelpers.isRawExtension(".nef"));
        assertTrue(SelectraHelpers.isRawExtension("arw"));
        assertTrue(SelectraHelpers.isRawExtension("DNG"));
        assertFalse(SelectraHelpers.isRawExtension("jpg"));
        assertFalse(SelectraHelpers.isRawExtension("heic"));
        assertFalse(SelectraHelpers.isRawExtension("png"));
        assertFalse(SelectraHelpers.isRawExtension(""));
        assertFalse(SelectraHelpers.isRawExtension(null));
    }

    @Test
    public void shouldSkipGalleryDirFiltersSystemDirsAndAllowsAndroidMedia() {
        assertFalse(SelectraHelpers.shouldSkipGalleryDir("media", "Android"));
        assertTrue(SelectraHelpers.shouldSkipGalleryDir("data", "Android"));
        assertTrue(SelectraHelpers.shouldSkipGalleryDir("obb", "Android"));
        assertTrue(SelectraHelpers.shouldSkipGalleryDir(".thumbnails", "DCIM"));
        assertTrue(SelectraHelpers.shouldSkipGalleryDir("_Vyrazene", "DCIM/Camera"));
        assertTrue(SelectraHelpers.shouldSkipGalleryDir("Liked", "Pictures"));
        assertTrue(SelectraHelpers.shouldSkipGalleryDir("Music", ""));
        assertTrue(SelectraHelpers.shouldSkipGalleryDir("Ringtones", ""));
        assertFalse(SelectraHelpers.shouldSkipGalleryDir("DCIM", ""));
        assertFalse(SelectraHelpers.shouldSkipGalleryDir("Pictures", ""));
        assertFalse(SelectraHelpers.shouldSkipGalleryDir("WhatsApp Images", "Android/media/com.whatsapp/WhatsApp/Media"));
    }

    @Test
    public void compareGalleryAlbumsPinsCameraFirstAndSortsNewestFirst() {
        assertTrue(SelectraHelpers.compareGalleryAlbums(
            true, 100L, 5, "Camera",
            false, 9999L, 500, "Downloads") < 0);
        assertTrue(SelectraHelpers.compareGalleryAlbums(
            false, 5000L, 10, "Beta",
            false, 2000L, 100, "Alpha") < 0);
        assertTrue(SelectraHelpers.compareGalleryAlbums(
            false, 5000L, 20, "Zeta",
            false, 5000L, 10, "Alpha") < 0);
        assertTrue(SelectraHelpers.compareGalleryAlbums(
            false, 5000L, 10, "Alpha",
            false, 5000L, 10, "Beta") < 0);
        assertEquals(0, SelectraHelpers.compareGalleryAlbums(
            false, 5000L, 10, "Same",
            false, 5000L, 10, "Same"));
    }

    @Test
    public void computeCenteredWindowStartClampsSafely() {
        assertEquals(0, SelectraHelpers.computeCenteredWindowStart(10, 5, 100));
        assertEquals(0, SelectraHelpers.computeCenteredWindowStart(100, -1, 20));
        assertEquals(0, SelectraHelpers.computeCenteredWindowStart(100, 3, 20));
        assertEquals(40, SelectraHelpers.computeCenteredWindowStart(100, 50, 20));
        assertEquals(80, SelectraHelpers.computeCenteredWindowStart(100, 99, 20));
    }

    @Test
    public void formatYearMonthKeyHandlesValidAndMissingTimestamps() {
        assertEquals("", SelectraHelpers.formatYearMonthKey(0L));
        assertEquals("", SelectraHelpers.formatYearMonthKey(-10L));
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.set(2026, java.util.Calendar.DECEMBER, 15, 12, 0, 0);
        assertEquals("2026-12", SelectraHelpers.formatYearMonthKey(cal.getTimeInMillis()));
    }
}
