import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import type { PhotoShotItem } from './burstGrouping';
import type { DrivePhotoFile } from './driveApi';
import {
  FACE_LANDMARKER_MODEL_URL,
  PhotoRawFaceCacheRecord,
} from './faceAnalyzer';
import {
  buildPhotoFaceCacheKey,
  getCachedFaceLandmarkerModel,
  getCachedPhotoFaces,
  saveCachedFaceLandmarkerModel,
  saveCachedPhotoFaces,
} from './faceAnalysisCacheDb';
import type {
  FaceAnalyzerWorkerInbound,
  FaceAnalyzerWorkerOutbound,
} from './faceAnalyzerWorker';
import { ResolvedPhotoMedia, resolvePhotoMedia } from './rawParser';
import { tr } from './i18n';

export interface FaceAnalysisProgress {
  phase:
    | 'checking-cache'
    | 'downloading-model'
    | 'initializing-model'
    | 'analyzing';
  completed: number;
  total: number;
  modelProgressPct?: number;
  currentFileName?: string;
}

export function buildPhotoSignature(file: DrivePhotoFile): string {
  const modified = file.modifiedTime || '';
  const size = Number.isFinite(file.sizeBytes) ? file.sizeBytes : 0;
  return `${size}_${modified}`;
}

function resolveWasmBaseUrl(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/mediapipe/wasm`;
  }
  return '/mediapipe/wasm';
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Face analysis aborted');
    err.name = 'AbortError';
    throw err;
  }
}

async function downloadModelWithProgress(
  signal: AbortSignal | undefined,
  onProgress: (pct: number) => void
): Promise<ArrayBuffer> {
  const response = await fetch(FACE_LANDMARKER_MODEL_URL, { signal });
  if (!response.ok) {
    throw new Error(
      tr(
        `Nepodařilo se stáhnout MediaPipe model (HTTP ${response.status}).`,
        `Failed to download MediaPipe model (HTTP ${response.status}).`
      )
    );
  }
  const contentLengthHeader = response.headers.get('content-length');
  const totalBytes = contentLengthHeader ? Number(contentLengthHeader) : 0;

  if (!response.body) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength < 100_000) {
      throw new Error(
        tr('Stažený MediaPipe model je poškozený.', 'Downloaded MediaPipe model is invalid.')
      );
    }
    onProgress(100);
    return buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    throwIfAborted(signal);
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      received += value.byteLength;
      if (totalBytes > 0) {
        onProgress(Math.min(99, Math.round((received / totalBytes) * 100)));
      }
    }
  }

  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (merged.byteLength < 100_000) {
    throw new Error(
      tr('Stažený MediaPipe model je poškozený.', 'Downloaded MediaPipe model is invalid.')
    );
  }
  onProgress(100);
  return merged.buffer;
}

class FaceAnalyzerEngine {
  private worker: Worker | null = null;
  private workerInitialized = false;
  private workerFailed = false;
  private mainLandmarker: FaceLandmarker | null = null;
  private pending = new Map<
    string,
    {
      resolve: (value: FaceAnalyzerWorkerOutbound) => void;
      reject: (err: Error) => void;
    }
  >();
  private seq = 1;

  private canUseWorker(): boolean {
    return (
      !this.workerFailed &&
      typeof Worker !== 'undefined' &&
      typeof OffscreenCanvas !== 'undefined' &&
      typeof createImageBitmap === 'function'
    );
  }

  private rejectAllPending(err: Error): void {
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const p of entries) {
      p.reject(err);
    }
  }

  private resetWorker(): void {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore terminate error
      }
      this.worker = null;
    }
    this.workerInitialized = false;
    this.rejectAllPending(new Error('Face analyzer worker terminated'));
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(
      new URL('./faceAnalyzerWorker.ts', import.meta.url),
      { type: 'module' }
    );
    w.onmessage = (event: MessageEvent<FaceAnalyzerWorkerOutbound>) => {
      const msg = event.data;
      if (!msg || !msg.jobId) return;
      const waiter = this.pending.get(msg.jobId);
      if (!waiter) return;
      this.pending.delete(msg.jobId);
      if (msg.type === 'error') {
        waiter.reject(new Error(msg.error));
      } else {
        waiter.resolve(msg);
      }
    };
    w.onerror = (event) => {
      const message = event?.message || 'Face analyzer worker crashed';
      this.workerFailed = true;
      this.resetWorker();
      this.rejectAllPending(new Error(message));
    };
    this.worker = w;
    return w;
  }

  private sendToWorker(
    message: FaceAnalyzerWorkerInbound,
    transfer: Transferable[] = []
  ): Promise<FaceAnalyzerWorkerOutbound> {
    const worker = this.ensureWorker();
    const jobId = 'jobId' in message ? message.jobId : '';
    return new Promise((resolve, reject) => {
      this.pending.set(jobId, { resolve, reject });
      try {
        worker.postMessage(message, transfer);
      } catch (err) {
        this.pending.delete(jobId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public async ensureReady(modelBytes: ArrayBuffer): Promise<void> {
    const wasmBaseUrl = resolveWasmBaseUrl();
    if (this.canUseWorker()) {
      if (this.workerInitialized && this.worker) return;
      try {
        const jobId = `init-${this.seq++}`;
        const copy = modelBytes.slice(0);
        await this.sendToWorker(
          { type: 'init', jobId, wasmBaseUrl, modelBytes: copy },
          [copy]
        );
        this.workerInitialized = true;
        return;
      } catch {
        // Gracefully fall back to main-thread yielded execution if WebView worker fails
        this.workerFailed = true;
        this.resetWorker();
      }
    }

    if (!this.mainLandmarker) {
      const { createFaceLandmarkerInstance } = await import(
        './faceLandmarkerRuntime'
      );
      this.mainLandmarker = await createFaceLandmarkerInstance(
        wasmBaseUrl,
        modelBytes
      );
    }
  }

  public async analyzeBitmap(params: {
    bitmap: ImageBitmap;
    cacheKey: string;
    photoId: string;
    photoSig: string;
  }): Promise<PhotoRawFaceCacheRecord> {
    if (this.workerInitialized && this.worker) {
      const jobId = `ana-${this.seq++}`;
      const reply = await this.sendToWorker(
        {
          type: 'analyze',
          jobId,
          cacheKey: params.cacheKey,
          photoId: params.photoId,
          photoSig: params.photoSig,
          bitmap: params.bitmap,
        },
        [params.bitmap]
      );
      if (reply.type === 'result') {
        return reply.record;
      }
      throw new Error('Unexpected worker response');
    }

    if (!this.mainLandmarker) {
      throw new Error('FaceLandmarker is not initialized');
    }
    const { analyzeBitmapWithLandmarker } = await import(
      './faceLandmarkerRuntime'
    );
    try {
      return await analyzeBitmapWithLandmarker({
        landmarker: this.mainLandmarker,
        bitmap: params.bitmap,
        cacheKey: params.cacheKey,
        photoId: params.photoId,
        photoSig: params.photoSig,
      });
    } finally {
      try {
        params.bitmap.close();
      } catch {
        // Ignore close error
      }
    }
  }

  public dispose(): void {
    this.resetWorker();
    if (this.mainLandmarker) {
      try {
        this.mainLandmarker.close();
      } catch {
        // Ignore close error
      }
      this.mainLandmarker = null;
    }
  }
}

const sharedEngine = new FaceAnalyzerEngine();

async function decodePreviewToBitmap(
  url: string,
  signal?: AbortSignal
): Promise<ImageBitmap> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Failed to read preview blob (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  throwIfAborted(signal);
  try {
    return await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    return await createImageBitmap(blob);
  }
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 16);
  });
}

/**
 * Analyzes all photos in a selected series strictly on demand.
 * - Checks IndexedDB photo cache first (skips downloading/initializing MediaPipe if 100% cached).
 * - Lazy-downloads `face_landmarker.task` (~3.8 MB) once into IndexedDB.
 * - Reuses Selectra's existing embedded JPEG preview pipeline for `.CR3`/RAW, Local Storage, and Drive.
 */
export async function analyzeSeriesPhotos(params: {
  shots: PhotoShotItem[];
  accessToken?: string | null;
  folderId?: string;
  sharpMediaMap?: Record<string, ResolvedPhotoMedia>;
  signal?: AbortSignal;
  onProgress?: (progress: FaceAnalysisProgress) => void;
}): Promise<Record<string, PhotoRawFaceCacheRecord>> {
  const {
    shots,
    accessToken,
    folderId,
    sharpMediaMap,
    signal,
    onProgress,
  } = params;

  const total = shots.length;
  if (total === 0) return {};

  onProgress?.({
    phase: 'checking-cache',
    completed: 0,
    total,
  });

  const results: Record<string, PhotoRawFaceCacheRecord> = {};
  const uncached: Array<{
    shot: PhotoShotItem;
    photoSig: string;
    cacheKey: string;
  }> = [];

  for (const shot of shots) {
    throwIfAborted(signal);
    const file = shot.primary;
    const photoSig = buildPhotoSignature(file);
    const cacheKey = buildPhotoFaceCacheKey(file.id, photoSig);
    const cached = await getCachedPhotoFaces(cacheKey);
    if (cached) {
      results[file.id] = cached;
    } else {
      uncached.push({ shot, photoSig, cacheKey });
    }
  }

  let completed = total - uncached.length;
  if (uncached.length === 0) {
    onProgress?.({ phase: 'analyzing', completed: total, total });
    return results;
  }

  // Lazy-load model from IndexedDB or download once
  let modelBytes = await getCachedFaceLandmarkerModel();
  throwIfAborted(signal);

  if (!modelBytes) {
    onProgress?.({
      phase: 'downloading-model',
      completed,
      total,
      modelProgressPct: 0,
    });
    modelBytes = await downloadModelWithProgress(signal, (pct) => {
      onProgress?.({
        phase: 'downloading-model',
        completed,
        total,
        modelProgressPct: pct,
      });
    });
    throwIfAborted(signal);
    await saveCachedFaceLandmarkerModel(modelBytes);
  }

  onProgress?.({
    phase: 'initializing-model',
    completed,
    total,
  });
  await sharedEngine.ensureReady(modelBytes);
  throwIfAborted(signal);

  for (const item of uncached) {
    throwIfAborted(signal);
    const file = item.shot.primary;
    onProgress?.({
      phase: 'analyzing',
      completed,
      total,
      currentFileName: file.name,
    });

    try {
      let previewUrl = sharpMediaMap?.[file.id]?.url;
      if (!previewUrl) {
        const resolved = await resolvePhotoMedia(accessToken, file, {
          preferFullRawDecode: false,
          highQualitySeries: true,
          isBackground: true,
          signal,
          folderId,
        });
        previewUrl = resolved.url;
      }
      throwIfAborted(signal);

      const bitmap = await decodePreviewToBitmap(previewUrl, signal);
      throwIfAborted(signal);

      const record = await sharedEngine.analyzeBitmap({
        bitmap,
        cacheKey: item.cacheKey,
        photoId: file.id,
        photoSig: item.photoSig,
      });
      throwIfAborted(signal);

      await saveCachedPhotoFaces(record);
      results[file.id] = record;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      // Continue analyzing remaining photos even if one corrupt frame fails
      console.warn('[FaceAnalyzer] Failed to analyze photo', file.name, err);
    }

    completed++;
    onProgress?.({
      phase: 'analyzing',
      completed,
      total,
      currentFileName: file.name,
    });
    await yieldToUi();
  }

  return results;
}
