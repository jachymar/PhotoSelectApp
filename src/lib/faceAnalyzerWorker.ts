import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import type { PhotoRawFaceCacheRecord } from './faceAnalyzer';
import {
  analyzeBitmapWithLandmarker,
  createFaceLandmarkerInstance,
} from './faceLandmarkerRuntime';

export type FaceAnalyzerWorkerInbound =
  | {
      type: 'init';
      jobId: string;
      wasmBaseUrl: string;
      modelBytes: ArrayBuffer;
    }
  | {
      type: 'analyze';
      jobId: string;
      cacheKey: string;
      photoId: string;
      photoSig: string;
      bitmap: ImageBitmap;
    }
  | {
      type: 'dispose';
    };

export type FaceAnalyzerWorkerOutbound =
  | {
      type: 'ready';
      jobId: string;
    }
  | {
      type: 'result';
      jobId: string;
      record: PhotoRawFaceCacheRecord;
    }
  | {
      type: 'error';
      jobId: string;
      error: string;
    };

let landmarker: FaceLandmarker | null = null;
let initPromise: Promise<FaceLandmarker> | null = null;

function disposeLandmarker(): void {
  if (landmarker) {
    try {
      landmarker.close();
    } catch {
      // Ignore close errors
    }
    landmarker = null;
  }
  initPromise = null;
}

self.onmessage = async (event: MessageEvent<FaceAnalyzerWorkerInbound>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'dispose') {
    disposeLandmarker();
    return;
  }

  if (msg.type === 'init') {
    try {
      if (!landmarker) {
        if (!initPromise) {
          initPromise = createFaceLandmarkerInstance(
            msg.wasmBaseUrl,
            msg.modelBytes
          );
        }
        landmarker = await initPromise;
      }
      const reply: FaceAnalyzerWorkerOutbound = {
        type: 'ready',
        jobId: msg.jobId,
      };
      self.postMessage(reply);
    } catch (err) {
      disposeLandmarker();
      const reply: FaceAnalyzerWorkerOutbound = {
        type: 'error',
        jobId: msg.jobId,
        error: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(reply);
    }
    return;
  }

  if (msg.type === 'analyze') {
    try {
      if (!landmarker) {
        throw new Error('FaceLandmarker worker is not initialized');
      }
      const record = await analyzeBitmapWithLandmarker({
        landmarker,
        bitmap: msg.bitmap,
        cacheKey: msg.cacheKey,
        photoId: msg.photoId,
        photoSig: msg.photoSig,
      });
      const reply: FaceAnalyzerWorkerOutbound = {
        type: 'result',
        jobId: msg.jobId,
        record,
      };
      self.postMessage(reply);
    } catch (err) {
      const reply: FaceAnalyzerWorkerOutbound = {
        type: 'error',
        jobId: msg.jobId,
        error: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(reply);
    } finally {
      try {
        msg.bitmap.close();
      } catch {
        // Ignore close error
      }
    }
  }
};
