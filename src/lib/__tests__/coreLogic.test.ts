import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compareVersionTags } from '../appUpdater';
import {
  DrivePhotoFile,
  escapeDriveQueryLiteral,
  parseRetryAfterMs,
} from '../driveApi';
import {
  classifyBatchCreateResults,
  UploadedPhotoBatchItem,
} from '../googlePhotosApi';
import {
  buildShotItems,
  mergeManualAndAutoSeries,
  orderShotsChronologically,
  PhotoBurstGroup,
  PhotoShotItem,
} from '../burstGrouping';
import {
  formatMonthChipLabel,
  getLocalizedAlbumName,
  groupGalleryPhotosByDay,
} from '../galleryUtils';

function makePhoto(id: string, name: string, takenAtMs: number): DrivePhotoFile {
  const stem = name.replace(/\.[^.]+$/, '');
  return {
    id,
    name,
    stem,
    mimeType: 'image/jpeg',
    sizeBytes: 1024,
    fileExtension: 'jpg',
    isRaw: false,
    takenAtMs,
  };
}

function makeShot(id: string, name: string, takenAtMs: number): PhotoShotItem {
  const file = makePhoto(id, name, takenAtMs);
  return {
    id,
    stem: file.stem,
    primary: file,
    files: [file],
    totalBytes: file.sizeBytes,
    formatSummary: 'JPG',
    isPaired: false,
    takenAtMs,
  };
}

describe('compareVersionTags', () => {
  it('orders semver tags with and without leading v', () => {
    assert.equal(compareVersionTags('v1.8.0', '1.8.0'), 0);
    assert.equal(compareVersionTags('v1.10.0', 'v1.9.9'), 1);
    assert.equal(compareVersionTags('1.8.0', '1.8.1'), -1);
    assert.equal(compareVersionTags('2.0', '1.99.99'), 1);
  });
});

describe('escapeDriveQueryLiteral', () => {
  it('escapes backslashes before single quotes', () => {
    assert.equal(escapeDriveQueryLiteral("O'Brien\\RAW"), "O\\'Brien\\\\RAW");
    assert.equal(escapeDriveQueryLiteral('plain-folder'), 'plain-folder');
  });
});

describe('parseRetryAfterMs', () => {
  it('parses numeric seconds and HTTP-date headers', () => {
    assert.equal(parseRetryAfterMs(null), null);
    assert.equal(parseRetryAfterMs(''), null);
    assert.equal(parseRetryAfterMs('3'), 3000);
    assert.equal(parseRetryAfterMs('0'), null);
    assert.equal(parseRetryAfterMs('60'), 12_000);

    const futureDate = new Date(Date.now() + 10_000).toUTCString();
    const parsedFuture = parseRetryAfterMs(futureDate);
    assert.ok(parsedFuture !== null);
    assert.ok(parsedFuture > 1000 && parsedFuture <= 12_000);

    const pastDate = new Date(Date.now() - 10_000).toUTCString();
    assert.equal(parseRetryAfterMs(pastDate), null);
  });
});

describe('classifyBatchCreateResults', () => {
  it('treats missing result entries as failed instead of succeeding', () => {
    const chunk: UploadedPhotoBatchItem[] = [
      {
        uploadToken: 'tok-1',
        uploadedFileName: 'IMG_0001.JPG',
        file: makePhoto('f1', 'IMG_0001.JPG', 1000),
      },
      {
        uploadToken: 'tok-2',
        uploadedFileName: 'IMG_0002.JPG',
        file: makePhoto('f2', 'IMG_0002.JPG', 2000),
      },
      {
        uploadToken: 'tok-3',
        uploadedFileName: 'IMG_0003.JPG',
        file: makePhoto('f3', 'IMG_0003.JPG', 3000),
      },
    ];

    const res = classifyBatchCreateResults(chunk, [
      { uploadToken: 'tok-1', mediaItem: { id: 'm1' } },
      { uploadToken: 'tok-2', status: { code: 3, message: 'Invalid image' } },
    ]);

    assert.deepEqual(res.succeededIds, ['f1']);
    assert.deepEqual(res.succeededNames, ['IMG_0001.JPG']);
    assert.equal(res.failed.length, 2);
    assert.equal(res.failed[0].file.id, 'f2');
    assert.equal(res.failed[0].error, 'Invalid image');
    assert.equal(res.failed[1].file.id, 'f3');
  });

  it('matches out-of-order entries by uploadToken', () => {
    const chunk: UploadedPhotoBatchItem[] = [
      {
        uploadToken: 'tok-a',
        uploadedFileName: 'A.JPG',
        file: makePhoto('fa', 'A.JPG', 1000),
      },
      {
        uploadToken: 'tok-b',
        uploadedFileName: 'B.JPG',
        file: makePhoto('fb', 'B.JPG', 2000),
      },
    ];

    const res = classifyBatchCreateResults(chunk, [
      { uploadToken: 'tok-b', status: { code: 0 } },
      { uploadToken: 'tok-a', status: { code: 13, message: 'Server error' } },
    ]);

    assert.deepEqual(res.succeededIds, ['fb']);
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].file.id, 'fa');
  });
});

describe('mergeManualAndAutoSeries', () => {
  it('keeps manual locked series intact and filters overlapping auto groups', () => {
    const s1 = makeShot('s1', 'DSC0001.JPG', 10_000);
    const s2 = makeShot('s2', 'DSC0002.JPG', 11_000);
    const s3 = makeShot('s3', 'DSC0003.JPG', 20_000);
    const s4 = makeShot('s4', 'DSC0004.JPG', 21_000);
    const allShots = [s1, s2, s3, s4];

    const autoGroups: PhotoBurstGroup[] = [
      {
        id: 'auto-1',
        shots: [s1, s2, s3],
        startTimeMs: 10_000,
        endTimeMs: 20_000,
        durationSec: 10,
        timeLabel: '10 s',
        matchReason: 'time',
      },
      {
        id: 'auto-2',
        shots: [s3, s4],
        startTimeMs: 20_000,
        endTimeMs: 21_000,
        durationSec: 1,
        timeLabel: '1 s',
        matchReason: 'time',
      },
    ];

    const merged = mergeManualAndAutoSeries(
      allShots,
      [
        {
          id: 'manual-1',
          shotIds: ['s1', 's2'],
          stems: ['DSC0001', 'DSC0002'],
          updatedAtMs: 999,
        },
      ],
      autoGroups
    );

    assert.equal(merged.length, 2);
    assert.equal(merged[0].isManual, true);
    assert.deepEqual(
      merged[0].shots.map((s) => s.id),
      ['s1', 's2']
    );
    assert.equal(merged[1].isManual, undefined);
    assert.deepEqual(
      merged[1].shots.map((s) => s.id),
      ['s3', 's4']
    );
  });
});

describe('buildShotItems folder-scoped pairing', () => {
  it('pairs JPG+RAW within the same folder but not across different albums', () => {
    const camJpg: DrivePhotoFile = {
      ...makePhoto('cam-jpg', 'IMG_0001.JPG', 1000),
      relativePath: 'DCIM/Camera/IMG_0001.JPG',
    };
    const camRaw: DrivePhotoFile = {
      ...makePhoto('cam-raw', 'IMG_0001.CR3', 1000),
      fileExtension: 'cr3',
      isRaw: true,
      relativePath: 'DCIM/Camera/IMG_0001.CR3',
    };
    const tripJpg: DrivePhotoFile = {
      ...makePhoto('trip-jpg', 'IMG_0001.JPG', 2000),
      relativePath: 'Pictures/Trip/IMG_0001.JPG',
    };

    const shots = buildShotItems([camJpg, camRaw, tripJpg], {
      pairEnabled: true,
      formatFilter: 'all',
    });

    assert.equal(shots.length, 2);
    assert.equal(shots[0].isPaired, true);
    assert.deepEqual(
      shots[0].files.map((f) => f.id),
      ['cam-jpg', 'cam-raw']
    );
    assert.equal(shots[1].isPaired, false);
    assert.deepEqual(
      shots[1].files.map((f) => f.id),
      ['trip-jpg']
    );
  });
});

describe('orderShotsChronologically direction', () => {
  it('orders shots newest-first when direction is desc', () => {
    const s1 = makeShot('s1', 'A.JPG', 1000);
    const s2 = makeShot('s2', 'B.JPG', 3000);
    const s3 = makeShot('s3', 'C.JPG', 2000);
    assert.deepEqual(
      orderShotsChronologically([s1, s2, s3], 'desc').map((s) => s.id),
      ['s2', 's3', 's1']
    );
    assert.deepEqual(
      orderShotsChronologically([s1, s2, s3], 'asc').map((s) => s.id),
      ['s1', 's3', 's2']
    );
  });
});

describe('galleryUtils', () => {
  it('localizes standard camera, screenshots, and downloads albums', () => {
    assert.equal(getLocalizedAlbumName('Camera', 'DCIM/Camera', 'cs'), 'Fotoaparát');
    assert.equal(getLocalizedAlbumName('Camera', 'DCIM/Camera', 'en'), 'Camera');
    assert.equal(
      getLocalizedAlbumName('Screenshots', 'Pictures/Screenshots', 'cs'),
      'Snímky obrazovky'
    );
    assert.equal(getLocalizedAlbumName('Download', 'Download', 'cs'), 'Stažené');
    assert.equal(getLocalizedAlbumName('Dovolená', 'Pictures/Dovolená', 'cs'), 'Dovolená');
  });

  it('formats month chip labels with year only for non-current years', () => {
    assert.equal(formatMonthChipLabel(2026, 12, 2026, 'cs'), 'Pro');
    assert.equal(formatMonthChipLabel(2025, 11, 2026, 'cs'), 'Lis 2025');
    assert.equal(formatMonthChipLabel(2026, 12, 2026, 'en'), 'Dec');
  });

  it('groups photos by local day with Today, Yesterday, and Unknown date labels', () => {
    const now = new Date(2026, 11, 21, 15, 0, 0).getTime();
    const todayTs = new Date(2026, 11, 21, 9, 0, 0).getTime();
    const yesterdayTs = new Date(2026, 11, 20, 18, 0, 0).getTime();
    const olderTs = new Date(2026, 11, 10, 12, 0, 0).getTime();

    const groups = groupGalleryPhotosByDay(
      [
        { id: '1', lastModifiedMs: todayTs },
        { id: '2', lastModifiedMs: todayTs - 1000 },
        { id: '3', lastModifiedMs: yesterdayTs },
        { id: '4', lastModifiedMs: olderTs },
        { id: '5', lastModifiedMs: 0 },
      ],
      now,
      'cs'
    );

    assert.equal(groups.length, 4);
    assert.equal(groups[0].label, 'Dnes');
    assert.equal(groups[0].items.length, 2);
    assert.equal(groups[1].label, 'Včera');
    assert.equal(groups[2].dayKey, '2026-12-10');
    assert.equal(groups[3].label, 'Bez data');
  });
});
