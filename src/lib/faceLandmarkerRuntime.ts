import type { FaceLandmarker, FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import {
  FACE_ANALYSIS_SCHEMA_VERSION,
  FACE_LANDMARKER_NUM_FACES,
  FaceBoundingBox,
  PhotoRawFaceCacheRecord,
  RawFaceMeasurement,
  computeBoundingBoxFromLandmarks,
  computeLaplacianVariance,
  computeSmallFaceCropRect,
  deduplicateFaceMeasurements,
  extractHeadPoseFromMatrix,
  generateOverlapTiles,
  getBlendshapeScore,
} from './faceAnalyzer';

const MAX_GLOBAL_DIM = 1600;
const MAX_CROP_DIM = 512;
const MAX_TILE_DIM = 1024;
const SMALL_FACE_REL_WIDTH = 0.09;
const SMALL_FACE_MIN_PASS1_PX = 110;
const DENSE_GROUP_MIN_FACES = 4;
const DENSE_GROUP_MEDIAN_REL_WIDTH = 0.085;
const SHARPNESS_FACE_SIZE = 128;
const SHARPNESS_GLOBAL_SIZE = 256;

type CanvasLike = OffscreenCanvas | HTMLCanvasElement;
type CanvasCtx2D =
  | OffscreenCanvasRenderingContext2D
  | CanvasRenderingContext2D;

function createCanvas(width: number, height: number): {
  canvas: CanvasLike;
  ctx: CanvasCtx2D;
} {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Failed to create OffscreenCanvas 2D context');
    return { canvas, ctx };
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Failed to create HTMLCanvasElement 2D context');
  return { canvas, ctx };
}

function normalizeUrl(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

let moduleFactoryPromise: Promise<void> | null = null;

async function ensureModuleFactoryLoaded(wasmBaseUrl: string): Promise<void> {
  if (typeof (globalThis as { ModuleFactory?: unknown }).ModuleFactory === 'function') {
    return;
  }
  if (!moduleFactoryPromise) {
    const loaderUrl = `${normalizeUrl(wasmBaseUrl)}/vision_wasm_module_internal.js`;
    moduleFactoryPromise = import(/* @vite-ignore */ loaderUrl)
      .then((mod: { default?: unknown }) => {
        if (
          typeof (globalThis as { ModuleFactory?: unknown }).ModuleFactory !== 'function' &&
          typeof mod?.default === 'function'
        ) {
          (globalThis as { ModuleFactory?: unknown }).ModuleFactory = mod.default;
        }
        if (
          typeof (globalThis as { ModuleFactory?: unknown }).ModuleFactory !== 'function'
        ) {
          throw new Error('MediaPipe ModuleFactory missing after loading WASM module');
        }
      })
      .catch((err) => {
        moduleFactoryPromise = null;
        throw err;
      });
  }
  return moduleFactoryPromise;
}

export async function createFaceLandmarkerInstance(
  wasmBaseUrl: string,
  modelBytes: ArrayBuffer
): Promise<FaceLandmarker> {
  const cleanBase = normalizeUrl(wasmBaseUrl);
  await ensureModuleFactoryLoaded(cleanBase);

  const { FaceLandmarker: FaceLandmarkerCtor } = await import(
    '@mediapipe/tasks-vision'
  );

  // Copy bytes so caller's buffer isn't accidentally neutered or mutated
  const modelCopy = new Uint8Array(modelBytes.slice(0));

  return await FaceLandmarkerCtor.createFromOptions(
    {
      wasmLoaderPath: '',
      wasmBinaryPath: `${cleanBase}/vision_wasm_module_internal.wasm`,
    },
    {
      baseOptions: {
        modelAssetBuffer: modelCopy,
        delegate: 'CPU',
      },
      runningMode: 'IMAGE',
      numFaces: FACE_LANDMARKER_NUM_FACES,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      minFaceDetectionConfidence: 0.35,
      minFacePresenceConfidence: 0.35,
    }
  );
}

function mapResultToMeasurements(params: {
  result: FaceLandmarkerResult;
  source: 'full' | 'tile';
  regionNorm?: FaceBoundingBox;
  originalWidth: number;
  originalHeight: number;
}): RawFaceMeasurement[] {
  const { result, source, regionNorm, originalWidth, originalHeight } = params;
  const landmarksList = result.faceLandmarks || [];
  const blendshapesList = result.faceBlendshapes || [];
  const matricesList = result.facialTransformationMatrixes || [];

  const rx = regionNorm?.x ?? 0;
  const ry = regionNorm?.y ?? 0;
  const rw = regionNorm?.width ?? 1;
  const rh = regionNorm?.height ?? 1;

  const out: RawFaceMeasurement[] = [];

  for (let i = 0; i < landmarksList.length; i++) {
    const lms = landmarksList[i];
    if (!lms || lms.length === 0) continue;

    const localBbox = computeBoundingBoxFromLandmarks(lms);
    if (localBbox.width <= 0 || localBbox.height <= 0) continue;

    const globalBbox: FaceBoundingBox = {
      x: Math.max(0, Math.min(1, rx + localBbox.x * rw)),
      y: Math.max(0, Math.min(1, ry + localBbox.y * rh)),
      width: Math.max(0, Math.min(1 - (rx + localBbox.x * rw), localBbox.width * rw)),
      height: Math.max(0, Math.min(1 - (ry + localBbox.y * rh), localBbox.height * rh)),
    };

    const categories = blendshapesList[i]?.categories;
    const eyeBlinkLeft = getBlendshapeScore(categories, 'eyeBlinkLeft');
    const eyeBlinkRight = getBlendshapeScore(categories, 'eyeBlinkRight');
    const eyeBlinkAvg = (eyeBlinkLeft + eyeBlinkRight) / 2;
    const eyeBlinkMax = Math.max(eyeBlinkLeft, eyeBlinkRight);

    const smileLeft = getBlendshapeScore(categories, 'mouthSmileLeft');
    const smileRight = getBlendshapeScore(categories, 'mouthSmileRight');
    const smileScore = (smileLeft + smileRight) / 2;

    const matrix = matricesList[i]?.data;
    const headPose = matrix
      ? extractHeadPoseFromMatrix(matrix)
      : { yaw: 0, pitch: 0, roll: 0 };

    // Estimate effective face pixel width seen by the detector pass
    const passWidthPx = source === 'tile'
      ? Math.min(originalWidth * rw, MAX_TILE_DIM)
      : Math.min(originalWidth, MAX_GLOBAL_DIM);
    const facePixelWidth = localBbox.width * passWidthPx;

    out.push({
      bbox: {
        x: Math.round(globalBbox.x * 1000) / 1000,
        y: Math.round(globalBbox.y * 1000) / 1000,
        width: Math.round(globalBbox.width * 1000) / 1000,
        height: Math.round(globalBbox.height * 1000) / 1000,
      },
      eyeBlinkLeft: Math.round(eyeBlinkLeft * 1000) / 1000,
      eyeBlinkRight: Math.round(eyeBlinkRight * 1000) / 1000,
      eyeBlinkAvg: Math.round(eyeBlinkAvg * 1000) / 1000,
      eyeBlinkMax: Math.round(eyeBlinkMax * 1000) / 1000,
      smileScore: Math.round(smileScore * 1000) / 1000,
      headPose,
      sharpness: 0,
      source,
      facePixelWidth: Math.round(facePixelWidth),
    });
  }

  return out;
}

function median(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sorted = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function detectOnCanvas(
  landmarker: FaceLandmarker,
  canvas: CanvasLike
): FaceLandmarkerResult {
  // MediaPipe's ImageSource accepts OffscreenCanvas | HTMLCanvasElement at runtime
  return landmarker.detect(canvas as unknown as HTMLCanvasElement);
}

function computeRegionSharpness(
  bitmap: ImageBitmap,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetSize: number,
  scratch: { canvas: CanvasLike; ctx: CanvasCtx2D }
): number {
  const safeSw = Math.max(2, Math.min(bitmap.width - sx, sw));
  const safeSh = Math.max(2, Math.min(bitmap.height - sy, sh));
  const safeSx = Math.max(0, Math.min(bitmap.width - safeSw, sx));
  const safeSy = Math.max(0, Math.min(bitmap.height - safeSh, sy));
  try {
    scratch.ctx.clearRect(0, 0, targetSize, targetSize);
    scratch.ctx.drawImage(
      bitmap,
      safeSx,
      safeSy,
      safeSw,
      safeSh,
      0,
      0,
      targetSize,
      targetSize
    );
    const imgData = scratch.ctx.getImageData(0, 0, targetSize, targetSize);
    return computeLaplacianVariance(imgData.data, targetSize, targetSize);
  } catch {
    return 0;
  }
}

export async function analyzeBitmapWithLandmarker(params: {
  landmarker: FaceLandmarker;
  bitmap: ImageBitmap;
  cacheKey: string;
  photoId: string;
  photoSig: string;
}): Promise<PhotoRawFaceCacheRecord> {
  const { landmarker, bitmap, cacheKey, photoId, photoSig } = params;
  const origW = bitmap.width;
  const origH = bitmap.height;

  // Pass 1: Global scaled detection
  const scale1 = Math.min(1, MAX_GLOBAL_DIM / Math.max(origW, origH, 1));
  const pass1W = Math.max(1, Math.round(origW * scale1));
  const pass1H = Math.max(1, Math.round(origH * scale1));
  const pass1 = createCanvas(pass1W, pass1H);
  pass1.ctx.drawImage(bitmap, 0, 0, pass1W, pass1H);

  const pass1Result = detectOnCanvas(landmarker, pass1.canvas);
  const collected: RawFaceMeasurement[] = mapResultToMeasurements({
    result: pass1Result,
    source: 'full',
    originalWidth: origW,
    originalHeight: origH,
  });

  // Pass 2A: High-detail crop refinement for small faces
  const smallFaces = collected.filter(
    (f) =>
      f.bbox.width < SMALL_FACE_REL_WIDTH ||
      f.bbox.width * pass1W < SMALL_FACE_MIN_PASS1_PX
  );

  if (smallFaces.length > 0 && smallFaces.length <= 16 && origW > pass1W * 1.05) {
    for (const face of smallFaces) {
      const rect = computeSmallFaceCropRect(face.bbox, origW, origH);
      const cropScale = Math.min(1, MAX_CROP_DIM / Math.max(rect.sw, rect.sh, 1));
      const cropW = Math.max(32, Math.round(rect.sw * cropScale));
      const cropH = Math.max(32, Math.round(rect.sh * cropScale));
      const cropCanvas = createCanvas(cropW, cropH);
      cropCanvas.ctx.drawImage(
        bitmap,
        rect.sx,
        rect.sy,
        rect.sw,
        rect.sh,
        0,
        0,
        cropW,
        cropH
      );
      try {
        const cropResult = detectOnCanvas(landmarker, cropCanvas.canvas);
        const cropFaces = mapResultToMeasurements({
          result: cropResult,
          source: 'tile',
          regionNorm: {
            x: rect.sx / origW,
            y: rect.sy / origH,
            width: rect.sw / origW,
            height: rect.sh / origH,
          },
          originalWidth: origW,
          originalHeight: origH,
        });
        // Pick the crop detection closest to the original face center
        const targetCx = face.bbox.x + face.bbox.width / 2;
        const targetCy = face.bbox.y + face.bbox.height / 2;
        let bestMatch: RawFaceMeasurement | null = null;
        let bestDist = Infinity;
        for (const cf of cropFaces) {
          const cx = cf.bbox.x + cf.bbox.width / 2;
          const cy = cf.bbox.y + cf.bbox.height / 2;
          const d = Math.hypot(cx - targetCx, cy - targetCy);
          if (d < bestDist && d < Math.max(face.bbox.width, face.bbox.height) * 0.65) {
            bestDist = d;
            bestMatch = cf;
          }
        }
        if (bestMatch) {
          // Ensure higher-res crop wins deduplication
          bestMatch.facePixelWidth = Math.max(
            bestMatch.facePixelWidth,
            Math.round((bestMatch.bbox.width * origW) / Math.max(1, rect.sw / cropW))
          );
          collected.push(bestMatch);
        }
      } catch {
        // Keep pass 1 measurement if crop pass fails
      }
    }
  }

  // Pass 2B: 2×2 overlapping tiles for dense wide group shots or missed high-res photos
  const pass1Widths = collected
    .filter((f) => f.source === 'full')
    .map((f) => f.bbox.width);
  const needsTileScan =
    (pass1Widths.length >= DENSE_GROUP_MIN_FACES &&
      median(pass1Widths) < DENSE_GROUP_MEDIAN_REL_WIDTH) ||
    (pass1Widths.length === 0 && Math.max(origW, origH) >= 1400);

  if (needsTileScan) {
    const tiles = generateOverlapTiles(origW, origH);
    for (const tile of tiles) {
      const tileScale = Math.min(1, MAX_TILE_DIM / Math.max(tile.sw, tile.sh, 1));
      const tw = Math.max(64, Math.round(tile.sw * tileScale));
      const th = Math.max(64, Math.round(tile.sh * tileScale));
      const tileCanvas = createCanvas(tw, th);
      tileCanvas.ctx.drawImage(
        bitmap,
        tile.sx,
        tile.sy,
        tile.sw,
        tile.sh,
        0,
        0,
        tw,
        th
      );
      try {
        const tileResult = detectOnCanvas(landmarker, tileCanvas.canvas);
        const tileFaces = mapResultToMeasurements({
          result: tileResult,
          source: 'tile',
          regionNorm: {
            x: tile.sx / origW,
            y: tile.sy / origH,
            width: tile.sw / origW,
            height: tile.sh / origH,
          },
          originalWidth: origW,
          originalHeight: origH,
        });
        collected.push(...tileFaces);
      } catch {
        // Skip failed tile gracefully
      }
    }
  }

  const deduped = deduplicateFaceMeasurements(collected, 0.4);

  // Sharpness pass (Laplacian variance) on original source ImageBitmap
  const faceScratch = createCanvas(SHARPNESS_FACE_SIZE, SHARPNESS_FACE_SIZE);
  for (const face of deduped) {
    const sx = Math.round(face.bbox.x * origW);
    const sy = Math.round(face.bbox.y * origH);
    const sw = Math.round(face.bbox.width * origW);
    const sh = Math.round(face.bbox.height * origH);
    face.sharpness = computeRegionSharpness(
      bitmap,
      sx,
      sy,
      sw,
      sh,
      SHARPNESS_FACE_SIZE,
      faceScratch
    );
  }

  const globalScratch = createCanvas(
    SHARPNESS_GLOBAL_SIZE,
    SHARPNESS_GLOBAL_SIZE
  );
  const gSize = Math.min(origW, origH);
  const globalSharpness = computeRegionSharpness(
    bitmap,
    Math.round((origW - gSize) / 2),
    Math.round((origH - gSize) / 2),
    gSize,
    gSize,
    SHARPNESS_GLOBAL_SIZE,
    globalScratch
  );

  return {
    cacheKey,
    photoId,
    photoSig,
    schemaVersion: FACE_ANALYSIS_SCHEMA_VERSION,
    analyzedAtMs: Date.now(),
    imageWidth: origW,
    imageHeight: origH,
    globalSharpness,
    faces: deduped,
  };
}
