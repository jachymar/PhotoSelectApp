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
  mergeManualAndAutoSeries,
  PhotoBurstGroup,
  PhotoShotItem,
} from '../burstGrouping';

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
