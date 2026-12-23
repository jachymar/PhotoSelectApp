import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  PhotoRawFaceCacheRecord,
  RawFaceMeasurement,
  computeBoundingBoxFromLandmarks,
  computeLaplacianVariance,
  deduplicateFaceMeasurements,
  evaluateSeriesFaceAnalysis,
  extractHeadPoseFromMatrix,
} from '../faceAnalyzer';

function makeFace(overrides: Partial<RawFaceMeasurement> = {}): RawFaceMeasurement {
  return {
    bbox: { x: 0.2, y: 0.2, width: 0.15, height: 0.2 },
    eyeBlinkLeft: 0.05,
    eyeBlinkRight: 0.05,
    eyeBlinkAvg: 0.05,
    eyeBlinkMax: 0.05,
    smileScore: 0.5,
    headPose: { yaw: 0, pitch: 0, roll: 0 },
    sharpness: 160,
    source: 'full',
    facePixelWidth: 180,
    ...overrides,
  };
}

function makeRecord(
  photoId: string,
  faces: RawFaceMeasurement[],
  globalSharpness = 160
): PhotoRawFaceCacheRecord {
  return {
    cacheKey: `${photoId}:sig:v1`,
    photoId,
    photoSig: 'sig',
    schemaVersion: 1,
    analyzedAtMs: 1_700_000_000_000,
    imageWidth: 1600,
    imageHeight: 1200,
    globalSharpness,
    faces,
  };
}

describe('extractHeadPoseFromMatrix', () => {
  it('returns zeros for identity matrix', () => {
    const id = [
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ];
    assert.deepEqual(extractHeadPoseFromMatrix(id), {
      yaw: 0,
      pitch: 0,
      roll: 0,
    });
  });

  it('extracts yaw and pitch from column-major rotation matrices', () => {
    const deg = 30;
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    // Column-major Y-rotation by +30°
    const yawColMajor = [
      c, 0, -s, 0,
      0, 1, 0, 0,
      s, 0, c, 0,
      0, 0, -40, 1,
    ];
    const yawPose = extractHeadPoseFromMatrix(yawColMajor);
    assert.ok(Math.abs(yawPose.yaw - 30) < 0.2, `expected ~30, got ${yawPose.yaw}`);
    assert.ok(Math.abs(yawPose.pitch) < 0.2);

    // Column-major X-rotation by +25°
    const prad = (25 * Math.PI) / 180;
    const pc = Math.cos(prad);
    const ps = Math.sin(prad);
    const pitchColMajor = [
      1, 0, 0, 0,
      0, pc, ps, 0,
      0, -ps, pc, 0,
      0, 0, -40, 1,
    ];
    const pitchPose = extractHeadPoseFromMatrix(pitchColMajor);
    assert.ok(Math.abs(pitchPose.pitch - 25) < 0.2, `expected ~25, got ${pitchPose.pitch}`);
  });

  it('extracts yaw from row-major transformation matrix with z translation at index 11', () => {
    const rad = (-28 * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    // Row-major with z-translation = -55 at index 11 and index 14 = 0
    const rowMajor = [
      c, 0, s, 0,
      0, 1, 0, 0,
      -s, 0, c, -55,
      0, 0, 0, 1,
    ];
    const pose = extractHeadPoseFromMatrix(rowMajor);
    assert.ok(Math.abs(pose.yaw + 28) < 0.2, `expected ~-28, got ${pose.yaw}`);
  });
});

describe('computeBoundingBoxFromLandmarks', () => {
  it('computes subtly padded clamped box from landmark coordinates', () => {
    const box = computeBoundingBoxFromLandmarks([
      { x: 0.2, y: 0.3 },
      { x: 0.4, y: 0.5 },
    ]);
    assert.ok(box.x < 0.2 && box.x >= 0);
    assert.ok(box.y < 0.3 && box.y >= 0);
    assert.ok(box.x + box.width > 0.4);
    assert.ok(box.y + box.height > 0.5);
  });
});

describe('computeLaplacianVariance', () => {
  it('scores high-contrast checkerboard much sharper than a flat blurred image', () => {
    const size = 16;
    const sharp = new Uint8ClampedArray(size * size * 4);
    const flat = new Uint8ClampedArray(size * size * 4);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const val = (x + y) % 2 === 0 ? 255 : 0;
        sharp[idx] = val;
        sharp[idx + 1] = val;
        sharp[idx + 2] = val;
        sharp[idx + 3] = 255;

        const soft = 128 + ((x + y) % 2 === 0 ? 2 : -2);
        flat[idx] = soft;
        flat[idx + 1] = soft;
        flat[idx + 2] = soft;
        flat[idx + 3] = 255;
      }
    }

    const sharpVar = computeLaplacianVariance(sharp, size, size);
    const flatVar = computeLaplacianVariance(flat, size, size);
    assert.ok(sharpVar > 500, `expected high sharpVar, got ${sharpVar}`);
    assert.ok(flatVar < sharpVar * 0.05, `expected flatVar << sharpVar, got ${flatVar}`);
  });
});

describe('deduplicateFaceMeasurements', () => {
  it('merges overlapping detections and keeps the higher-resolution tile measurement', () => {
    const fullDet = makeFace({
      bbox: { x: 0.2, y: 0.2, width: 0.1, height: 0.12 },
      source: 'full',
      facePixelWidth: 90,
      eyeBlinkMax: 0.1,
    });
    const tileDet = makeFace({
      bbox: { x: 0.205, y: 0.202, width: 0.102, height: 0.122 },
      source: 'tile',
      facePixelWidth: 260,
      eyeBlinkMax: 0.65,
    });
    const otherDet = makeFace({
      bbox: { x: 0.65, y: 0.22, width: 0.1, height: 0.12 },
      source: 'full',
      facePixelWidth: 95,
    });

    const deduped = deduplicateFaceMeasurements([fullDet, tileDet, otherDet]);
    assert.equal(deduped.length, 2);
    assert.equal(deduped[0].source, 'tile');
    assert.equal(deduped[0].eyeBlinkMax, 0.65);
  });
});

describe('evaluateSeriesFaceAnalysis', () => {
  it('penalizes closed eyes heaviest, boosts smiles & sharpness, and formats CS/EN summaries', () => {
    const groupOk = Array.from({ length: 6 }, (_, i) =>
      makeFace({
        bbox: { x: 0.05 + i * 0.15, y: 0.2, width: 0.1, height: 0.15 },
        eyeBlinkLeft: 0.05,
        eyeBlinkRight: 0.06,
        eyeBlinkAvg: 0.055,
        eyeBlinkMax: 0.06,
        smileScore: 0.8,
        sharpness: 190,
      })
    );

    const groupBlink = groupOk.map((f, i) =>
      i === 2
        ? {
            ...f,
            eyeBlinkLeft: 0.85,
            eyeBlinkRight: 0.8,
            eyeBlinkAvg: 0.825,
            eyeBlinkMax: 0.85,
          }
        : f
    );

    const groupAway = groupOk.map((f, i) =>
      i === 0 ? { ...f, headPose: { yaw: 35, pitch: 0, roll: 0 } } : f
    );

    const ranked = evaluateSeriesFaceAnalysis({
      shots: [
        { shotId: 's-blink', photoId: 'p-blink', raw: makeRecord('p-blink', groupBlink) },
        { shotId: 's-away', photoId: 'p-away', raw: makeRecord('p-away', groupAway) },
        { shotId: 's-ok', photoId: 'p-ok', raw: makeRecord('p-ok', groupOk) },
      ],
      blinkThreshold: 0.45,
    });

    assert.equal(ranked.length, 3);
    assert.equal(ranked[0].shotId, 's-ok');
    assert.equal(ranked[0].isBest, true);
    assert.equal(ranked[0].rank, 1);
    assert.equal(ranked[0].summaryCs, '6/6 OK');
    assert.equal(ranked[0].summaryEn, '6/6 OK');

    assert.equal(ranked[1].shotId, 's-away');
    assert.equal(ranked[1].lookingAwayCount, 1);
    assert.equal(ranked[1].summaryCs, '5/6 OK, 1× mimo');

    assert.equal(ranked[2].shotId, 's-blink');
    assert.equal(ranked[2].blinkCount, 1);
    assert.equal(ranked[2].summaryCs, '5/6 OK, 1× zavřené oči');
    assert.equal(ranked[2].summaryEn, '5/6 OK, 1× blink');
    assert.ok(ranked[0].score > ranked[1].score);
    assert.ok(ranked[1].score > ranked[2].score);
  });

  it('flips borderline blink status immediately when blinkThreshold changes', () => {
    const borderline = [
      makeFace({
        eyeBlinkLeft: 0.4,
        eyeBlinkRight: 0.36,
        eyeBlinkAvg: 0.38,
        eyeBlinkMax: 0.4,
      }),
    ];

    const strict = evaluateSeriesFaceAnalysis({
      shots: [{ shotId: 's1', photoId: 'p1', raw: makeRecord('p1', borderline) }],
      blinkThreshold: 0.35,
    });
    const loose = evaluateSeriesFaceAnalysis({
      shots: [{ shotId: 's1', photoId: 'p1', raw: makeRecord('p1', borderline) }],
      blinkThreshold: 0.55,
    });

    assert.equal(strict[0].faces[0].status, 'blink');
    assert.equal(loose[0].faces[0].status, 'ok');
  });

  it('penalizes frames missing faces relative to the series maximum', () => {
    const twoFaces = [
      makeFace({ bbox: { x: 0.2, y: 0.2, width: 0.12, height: 0.16 } }),
      makeFace({ bbox: { x: 0.6, y: 0.2, width: 0.12, height: 0.16 } }),
    ];
    const oneFace = [twoFaces[0]];

    const ranked = evaluateSeriesFaceAnalysis({
      shots: [
        { shotId: 's1', photoId: 'p1', raw: makeRecord('p1', oneFace) },
        { shotId: 's2', photoId: 'p2', raw: makeRecord('p2', twoFaces) },
      ],
      blinkThreshold: 0.45,
    });

    assert.equal(ranked[0].shotId, 's2');
    assert.ok(ranked[0].score > ranked[1].score);
  });
});
