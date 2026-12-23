/**
 * Pure, DOM-free group-photo face analysis math, classification, deduplication,
 * tiling geometry, and series ranking logic.
 *
 * Used by both the background MediaPipe Web Worker and the main React UI
 * (so changing blink threshold re-classifies & re-ranks instantly without re-inference).
 */

export const FACE_LANDMARKER_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

export const FACE_LANDMARKER_NUM_FACES = 30;
export const FACE_ANALYSIS_SCHEMA_VERSION = 1;
export const DEFAULT_YAW_THRESHOLD_DEG = 22;
export const DEFAULT_PITCH_THRESHOLD_DEG = 20;
export const DEFAULT_SHARPNESS_BLUR_THRESHOLD = 55;

export interface FaceBoundingBox {
  /** Normalized left coordinate [0..1] */
  x: number;
  /** Normalized top coordinate [0..1] */
  y: number;
  /** Normalized width [0..1] */
  width: number;
  /** Normalized height [0..1] */
  height: number;
}

export interface FaceHeadPose {
  /** Horizontal turn in degrees (0 = facing camera) */
  yaw: number;
  /** Vertical tilt in degrees (0 = level with camera) */
  pitch: number;
  /** Sideways head roll in degrees */
  roll: number;
}

export type FaceStatus = 'ok' | 'blink' | 'looking_away' | 'blurry';

export interface RawFaceMeasurement {
  bbox: FaceBoundingBox;
  eyeBlinkLeft: number;
  eyeBlinkRight: number;
  eyeBlinkAvg: number;
  eyeBlinkMax: number;
  smileScore: number;
  headPose: FaceHeadPose;
  sharpness: number;
  source: 'full' | 'tile';
  facePixelWidth: number;
}

export interface PhotoRawFaceCacheRecord {
  cacheKey: string;
  photoId: string;
  photoSig: string;
  schemaVersion: number;
  analyzedAtMs: number;
  imageWidth: number;
  imageHeight: number;
  globalSharpness: number;
  faces: RawFaceMeasurement[];
}

export interface EvaluatedFace extends RawFaceMeasurement {
  status: FaceStatus;
  reasonCs: string;
  reasonEn: string;
  isBlinking: boolean;
  isLookingAway: boolean;
  isBlurry: boolean;
  isSmiling: boolean;
}

export interface EvaluatedPhotoFaceAnalysis {
  photoId: string;
  shotId: string;
  score: number;
  rank: number;
  isBest: boolean;
  faces: EvaluatedFace[];
  okCount: number;
  blinkCount: number;
  lookingAwayCount: number;
  blurryCount: number;
  avgSmileScore: number;
  avgSharpness: number;
  globalSharpness: number;
  summaryCs: string;
  summaryEn: string;
}

export interface CropRectPx {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100 || 0;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000 || 0;
}

/**
 * Extracts yaw / pitch / roll (degrees) from MediaPipe's column-major 4×4
 * `facialTransformationMatrixes` output.
 *
 * Column-major layout:
 *  col 0 (X right):   m[0], m[1], m[2]
 *  col 1 (Y up):      m[4], m[5], m[6]
 *  col 2 (Z forward): m[8], m[9], m[10]
 *
 * Identity yields { yaw: 0, pitch: 0, roll: 0 }.
 */
export function extractHeadPoseFromMatrix(
  matrixData: ArrayLike<number>
): FaceHeadPose {
  if (!matrixData || matrixData.length < 11) {
    return { yaw: 0, pitch: 0, roll: 0 };
  }

  // Detect row-major vs column-major layout (translation lives in [3,7,11] for row-major
  // vs [12,13,14] for column-major; z-translation is usually non-zero in camera space).
  const isRowMajor =
    matrixData.length >= 15 &&
    Math.abs(Number(matrixData[11]) || 0) > 1 &&
    Math.abs(Number(matrixData[14]) || 0) < 0.01;

  const r02 = isRowMajor ? Number(matrixData[2]) || 0 : Number(matrixData[8]) || 0;
  const r10 = isRowMajor ? Number(matrixData[4]) || 0 : Number(matrixData[1]) || 0;
  const r11 = Number(matrixData[5]) || 0;
  const r12 = isRowMajor ? Number(matrixData[6]) || 0 : Number(matrixData[9]) || 0;
  const r22 = Number(matrixData[10]) || 0;

  const radToDeg = 180 / Math.PI;
  const yaw = Math.atan2(r02, r22) * radToDeg;
  const pitch = Math.atan2(-r12, Math.hypot(r02, r22)) * radToDeg;
  const roll = Math.atan2(r10, r11) * radToDeg;

  return {
    yaw: round2(Number.isFinite(yaw) ? yaw : 0),
    pitch: round2(Number.isFinite(pitch) ? pitch : 0),
    roll: round2(Number.isFinite(roll) ? roll : 0),
  };
}

/**
 * Computes a subtly padded, clamped normalized bounding box from MediaPipe face landmarks.
 */
export function computeBoundingBoxFromLandmarks(
  landmarks: Array<{ x: number; y: number }>
): FaceBoundingBox {
  if (!landmarks || landmarks.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i];
    if (!Number.isFinite(lm.x) || !Number.isFinite(lm.y)) continue;
    if (lm.x < minX) minX = lm.x;
    if (lm.y < minY) minY = lm.y;
    if (lm.x > maxX) maxX = lm.x;
    if (lm.y > maxY) maxY = lm.y;
  }

  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  const rawW = maxX - minX;
  const rawH = maxY - minY;
  const padX = rawW * 0.04;
  const padY = rawH * 0.08;

  const x1 = clamp01(minX - padX);
  const y1 = clamp01(minY - padY);
  const x2 = clamp01(maxX + padX);
  const y2 = clamp01(maxY + padY);

  return {
    x: round3(x1),
    y: round3(y1),
    width: round3(Math.max(0, x2 - x1)),
    height: round3(Math.max(0, y2 - y1)),
  };
}

/**
 * Computes variance of the 3×3 discrete Laplacian `[0,1,0; 1,-4,1; 0,1,0]`
 * on an RGBA pixel buffer (higher = sharper edges, lower = blurrier).
 */
export function computeLaplacianVariance(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): number {
  if (width < 3 || height < 3 || rgba.length < width * height * 4) {
    return 0;
  }
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }

  let count = 0;
  let sum = 0;
  let sumSq = 0;

  for (let y = 1; y < height - 1; y++) {
    const rowOffset = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = rowOffset + x;
      const lap =
        gray[idx - width] +
        gray[idx + width] +
        gray[idx - 1] +
        gray[idx + 1] -
        4 * gray[idx];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }

  if (count === 0) return 0;
  const mean = sum / count;
  const variance = Math.max(0, sumSq / count - mean * mean);
  return round2(variance);
}

/**
 * Computes Intersection-over-Union (IoU) between two normalized bounding boxes.
 */
export function computeBoxIoU(a: FaceBoundingBox, b: FaceBoundingBox): number {
  const ax2 = a.x + a.width;
  const ay2 = a.y + a.height;
  const bx2 = b.x + b.width;
  const by2 = b.y + b.height;

  const ix1 = Math.max(a.x, b.x);
  const iy1 = Math.max(a.y, b.y);
  const ix2 = Math.min(ax2, bx2);
  const iy2 = Math.min(ay2, by2);

  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;

  const areaA = Math.max(0, a.width) * Math.max(0, a.height);
  const areaB = Math.max(0, b.width) * Math.max(0, b.height);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Deduplicates overlapping detections across full-image and tile/crop passes.
 * Prefers detections with higher `facePixelWidth`, breaking ties toward `'tile'` crops.
 */
export function deduplicateFaceMeasurements(
  faces: RawFaceMeasurement[],
  iouThreshold = 0.4
): RawFaceMeasurement[] {
  if (faces.length <= 1) return faces.slice();

  const sorted = faces.slice().sort((a, b) => {
    const sizeDiff = b.facePixelWidth - a.facePixelWidth;
    if (Math.abs(sizeDiff) > 4) return sizeDiff;
    if (a.source !== b.source) return a.source === 'tile' ? -1 : 1;
    const areaDiff = b.bbox.width * b.bbox.height - a.bbox.width * a.bbox.height;
    return areaDiff;
  });

  const kept: RawFaceMeasurement[] = [];
  for (const candidate of sorted) {
    if (candidate.bbox.width <= 0 || candidate.bbox.height <= 0) continue;
    let duplicate = false;
    for (const existing of kept) {
      if (computeBoxIoU(candidate.bbox, existing.bbox) >= iouThreshold) {
        duplicate = true;
        break;
      }
      // Also collapse if one center lies tightly inside another box of similar scale
      const cx = candidate.bbox.x + candidate.bbox.width / 2;
      const cy = candidate.bbox.y + candidate.bbox.height / 2;
      const ex = existing.bbox.x + existing.bbox.width / 2;
      const ey = existing.bbox.y + existing.bbox.height / 2;
      const insideExisting =
        cx >= existing.bbox.x &&
        cx <= existing.bbox.x + existing.bbox.width &&
        cy >= existing.bbox.y &&
        cy <= existing.bbox.y + existing.bbox.height;
      const insideCandidate =
        ex >= candidate.bbox.x &&
        ex <= candidate.bbox.x + candidate.bbox.width &&
        ey >= candidate.bbox.y &&
        ey <= candidate.bbox.y + candidate.bbox.height;
      if (insideExisting && insideCandidate) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      kept.push(candidate);
    }
  }

  // Order left-to-right for deterministic inspection
  kept.sort((a, b) => a.bbox.x - b.bbox.x || a.bbox.y - b.bbox.y);
  return kept;
}

/**
 * Computes a square-ish padded crop around a small detected face (2.4× span)
 * for high-detail eye/blendshape re-evaluation.
 */
export function computeSmallFaceCropRect(
  bbox: FaceBoundingBox,
  imgW: number,
  imgH: number
): CropRectPx {
  const cx = (bbox.x + bbox.width / 2) * imgW;
  const cy = (bbox.y + bbox.height / 2) * imgH;
  const span = Math.max(bbox.width * imgW, bbox.height * imgH, 32) * 2.4;
  const sw = Math.min(imgW, Math.max(64, Math.round(span)));
  const sh = Math.min(imgH, Math.max(64, Math.round(span)));

  const sx = Math.max(0, Math.min(imgW - sw, Math.round(cx - sw / 2)));
  const sy = Math.max(0, Math.min(imgH - sh, Math.round(cy - sh / 2)));

  return { sx, sy, sw, sh };
}

/**
 * Generates 2×2 overlapping tiles (20% overlap) for wide/dense group photos
 * where distant faces would otherwise lose eye resolution.
 */
export function generateOverlapTiles(imgW: number, imgH: number): CropRectPx[] {
  if (imgW <= 0 || imgH <= 0) return [];
  const tileW = Math.min(imgW, Math.round(imgW * 0.6));
  const tileH = Math.min(imgH, Math.round(imgH * 0.6));
  const rightX = Math.max(0, imgW - tileW);
  const bottomY = Math.max(0, imgH - tileH);

  return [
    { sx: 0, sy: 0, sw: tileW, sh: tileH },
    { sx: rightX, sy: 0, sw: tileW, sh: tileH },
    { sx: 0, sy: bottomY, sw: tileW, sh: tileH },
    { sx: rightX, sy: bottomY, sw: tileW, sh: tileH },
  ];
}

/**
 * Helper to extract a blendshape score by category name from MediaPipe Categories array.
 */
export function getBlendshapeScore(
  categories: Array<{ categoryName: string; score: number }> | undefined,
  name: string
): number {
  if (!categories) return 0;
  for (let i = 0; i < categories.length; i++) {
    if (categories[i].categoryName === name) {
      return clamp01(categories[i].score);
    }
  }
  return 0;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function buildSummaryCs(
  total: number,
  ok: number,
  blink: number,
  away: number,
  blurry: number
): string {
  if (total === 0) return 'Žádné obličeje';
  const parts: string[] = [`${ok}/${total} OK`];
  if (blink > 0) parts.push(`${blink}× zavřené oči`);
  if (away > 0) parts.push(`${away}× mimo`);
  if (blurry > 0) parts.push(`${blurry}× rozmazaný`);
  return parts.join(', ');
}

function buildSummaryEn(
  total: number,
  ok: number,
  blink: number,
  away: number,
  blurry: number
): string {
  if (total === 0) return 'No faces';
  const parts: string[] = [`${ok}/${total} OK`];
  if (blink > 0) parts.push(`${blink}× blink`);
  if (away > 0) parts.push(`${away}× away`);
  if (blurry > 0) parts.push(`${blurry}× blurry`);
  return parts.join(', ');
}

/**
 * Evaluates raw cached measurements across a series using the given blink threshold,
 * computes total scores (0..100), assigns ranks (1 = best), and generates summaries.
 */
export function evaluateSeriesFaceAnalysis(params: {
  shots: Array<{
    shotId: string;
    photoId: string;
    raw: PhotoRawFaceCacheRecord | null;
  }>;
  blinkThreshold: number;
  yawThresholdDeg?: number;
  pitchThresholdDeg?: number;
  sharpnessBlurThreshold?: number;
}): EvaluatedPhotoFaceAnalysis[] {
  const {
    shots,
    blinkThreshold,
    yawThresholdDeg = DEFAULT_YAW_THRESHOLD_DEG,
    pitchThresholdDeg = DEFAULT_PITCH_THRESHOLD_DEG,
    sharpnessBlurThreshold = DEFAULT_SHARPNESS_BLUR_THRESHOLD,
  } = params;

  const validRecords = shots
    .map((s) => s.raw)
    .filter((r): r is PhotoRawFaceCacheRecord => r !== null);

  if (validRecords.length === 0) return [];

  const allFaceSharpness: number[] = [];
  const allGlobalSharpness: number[] = [];
  const faceCounts: number[] = [];

  for (const rec of validRecords) {
    faceCounts.push(rec.faces.length);
    if (rec.globalSharpness > 0) {
      allGlobalSharpness.push(rec.globalSharpness);
    }
    for (const face of rec.faces) {
      if (face.sharpness > 0) {
        allFaceSharpness.push(face.sharpness);
      }
    }
  }

  const medianFaceSharpness = median(allFaceSharpness);
  const medianGlobalSharpness = median(allGlobalSharpness);
  const maxFaceCount = faceCounts.length > 0 ? Math.max(...faceCounts) : 0;

  // Dynamic blur threshold adapts slightly for softer scenes while enforcing a sensible floor
  const adaptiveBlurFloor =
    medianFaceSharpness > 0
      ? Math.min(sharpnessBlurThreshold, medianFaceSharpness * 0.42)
      : sharpnessBlurThreshold;

  const evaluated: EvaluatedPhotoFaceAnalysis[] = [];

  for (let idx = 0; idx < shots.length; idx++) {
    const { shotId, photoId, raw } = shots[idx];
    if (!raw) continue;

    let okCount = 0;
    let blinkCount = 0;
    let lookingAwayCount = 0;
    let blurryCount = 0;
    let smileSum = 0;
    let sharpSum = 0;
    let blinkSeveritySum = 0;

    const evaluatedFaces: EvaluatedFace[] = raw.faces.map((face) => {
      const isBlinking =
        face.eyeBlinkMax >= blinkThreshold ||
        face.eyeBlinkAvg >= Math.max(0.12, blinkThreshold - 0.08);
      const isLookingAway =
        Math.abs(face.headPose.yaw) > yawThresholdDeg ||
        Math.abs(face.headPose.pitch) > pitchThresholdDeg;
      const isBlurry = face.sharpness < adaptiveBlurFloor;
      const isSmiling = face.smileScore >= 0.35;

      let status: FaceStatus = 'ok';
      let reasonCs = isSmiling ? 'OK · úsměv' : 'OK';
      let reasonEn = isSmiling ? 'OK · smile' : 'OK';

      if (isBlinking) {
        status = 'blink';
        reasonCs = 'Zavřené oči';
        reasonEn = 'Blink';
        blinkCount++;
        blinkSeveritySum += Math.max(0, face.eyeBlinkMax - blinkThreshold * 0.5);
      } else if (isBlurry) {
        status = 'blurry';
        reasonCs = 'Rozmazaný';
        reasonEn = 'Blurry';
        blurryCount++;
      } else if (isLookingAway) {
        status = 'looking_away';
        reasonCs = 'Kouká mimo';
        reasonEn = 'Looking away';
        lookingAwayCount++;
      } else {
        okCount++;
      }

      smileSum += face.smileScore;
      sharpSum += face.sharpness;

      return {
        ...face,
        status,
        reasonCs,
        reasonEn,
        isBlinking,
        isLookingAway,
        isBlurry,
        isSmiling,
      };
    });

    const totalFaces = evaluatedFaces.length;
    const avgSmileScore = totalFaces > 0 ? round3(smileSum / totalFaces) : 0;
    const avgSharpness = totalFaces > 0 ? round2(sharpSum / totalFaces) : 0;

    let score = 70;
    if (totalFaces === 0) {
      // No faces found: score by relative global sharpness so non-portrait bursts still rank sensibly
      const normGlobalSharp =
        medianGlobalSharpness > 0
          ? Math.min(1.5, raw.globalSharpness / medianGlobalSharpness)
          : 0.5;
      score = 35 + normGlobalSharp * 12;
      if (maxFaceCount >= 1) {
        score -= 25;
      }
    } else {
      // 1) Heaviest penalty for ANY closed eyes
      if (blinkCount > 0) {
        score -= 15 + blinkCount * 30 + blinkSeveritySum * 10;
      } else {
        // Bonus when nobody blinked
        score += 8;
      }

      // 2) Moderate penalties for blurry or looking away faces
      score -= blurryCount * 14;
      score -= lookingAwayCount * 12;

      // 3) Penalty for fewer detected faces than the best frame in the same series
      if (maxFaceCount >= 2 && totalFaces < maxFaceCount) {
        score -= (maxFaceCount - totalFaces) * 6;
      }

      // 4) Smile & relative sharpness bonuses
      score += avgSmileScore * 12;
      const normSharp =
        medianFaceSharpness > 0
          ? Math.max(0, Math.min(1.4, avgSharpness / medianFaceSharpness))
          : Math.min(1, avgSharpness / Math.max(1, sharpnessBlurThreshold * 2));
      score += normSharp * 10;
    }

    const clampedScore = round2(Math.max(0, Math.min(100, score)));

    evaluated.push({
      photoId,
      shotId,
      score: clampedScore,
      rank: 0,
      isBest: false,
      faces: evaluatedFaces,
      okCount,
      blinkCount,
      lookingAwayCount,
      blurryCount,
      avgSmileScore,
      avgSharpness,
      globalSharpness: raw.globalSharpness,
      summaryCs: buildSummaryCs(
        totalFaces,
        okCount,
        blinkCount,
        lookingAwayCount,
        blurryCount
      ),
      summaryEn: buildSummaryEn(
        totalFaces,
        okCount,
        blinkCount,
        lookingAwayCount,
        blurryCount
      ),
    });
  }

  // Sort best-to-worst (stable tie-breakers: fewer blinks, higher avgSmile, higher avgSharpness)
  evaluated.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.blinkCount !== b.blinkCount) return a.blinkCount - b.blinkCount;
    if (b.avgSmileScore !== a.avgSmileScore) return b.avgSmileScore - a.avgSmileScore;
    if (b.avgSharpness !== a.avgSharpness) return b.avgSharpness - a.avgSharpness;
    return b.globalSharpness - a.globalSharpness;
  });

  for (let i = 0; i < evaluated.length; i++) {
    evaluated[i].rank = i + 1;
    evaluated[i].isBest = i === 0;
  }

  return evaluated;
}
