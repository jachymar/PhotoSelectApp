import {
  FACE_ANALYSIS_SCHEMA_VERSION,
  PhotoRawFaceCacheRecord,
} from './faceAnalyzer';

const DB_NAME = 'selectra_face_analysis_v1';
const DB_VERSION = 1;
const STORE_MODELS = 'models';
const STORE_PHOTO_FACES = 'photo_faces';
const MODEL_KEY = 'face_landmarker_float16_v1';
const MAX_CACHED_PHOTO_RECORDS = 600;

interface StoredModelRecord {
  key: string;
  bytes: ArrayBuffer;
  sizeBytes: number;
  cachedAtMs: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_MODELS)) {
          db.createObjectStore(STORE_MODELS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_PHOTO_FACES)) {
          const store = db.createObjectStore(STORE_PHOTO_FACES, {
            keyPath: 'cacheKey',
          });
          store.createIndex('analyzedAtMs', 'analyzedAtMs', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

export function buildPhotoFaceCacheKey(
  photoId: string,
  photoSig: string
): string {
  return `${photoId}:${photoSig}:v${FACE_ANALYSIS_SCHEMA_VERSION}`;
}

export async function getCachedFaceLandmarkerModel(): Promise<ArrayBuffer | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_MODELS, 'readonly');
      const req = tx.objectStore(STORE_MODELS).get(MODEL_KEY);
      req.onsuccess = () => {
        const rec = req.result as StoredModelRecord | undefined;
        resolve(rec?.bytes instanceof ArrayBuffer ? rec.bytes : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function hasCachedFaceLandmarkerModel(): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_MODELS, 'readonly');
      const req = tx.objectStore(STORE_MODELS).getKey(MODEL_KEY);
      req.onsuccess = () => resolve(req.result === MODEL_KEY);
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function saveCachedFaceLandmarkerModel(
  bytes: ArrayBuffer
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_MODELS, 'readwrite');
      const record: StoredModelRecord = {
        key: MODEL_KEY,
        bytes,
        sizeBytes: bytes.byteLength,
        cachedAtMs: Date.now(),
      };
      tx.objectStore(STORE_MODELS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getCachedPhotoFaces(
  cacheKey: string
): Promise<PhotoRawFaceCacheRecord | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_PHOTO_FACES, 'readonly');
      const req = tx.objectStore(STORE_PHOTO_FACES).get(cacheKey);
      req.onsuccess = () => {
        const rec = req.result as PhotoRawFaceCacheRecord | undefined;
        if (
          rec &&
          rec.schemaVersion === FACE_ANALYSIS_SCHEMA_VERSION &&
          Array.isArray(rec.faces)
        ) {
          resolve(rec);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function pruneOldPhotoFaceRecords(db: IDBDatabase): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_PHOTO_FACES, 'readwrite');
      const store = tx.objectStore(STORE_PHOTO_FACES);
      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = countReq.result - MAX_CACHED_PHOTO_RECORDS;
        if (excess <= 0) {
          resolve();
          return;
        }
        const index = store.index('analyzedAtMs');
        let deleted = 0;
        const cursorReq = index.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || deleted >= excess) return;
          cursor.delete();
          deleted++;
          cursor.continue();
        };
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function saveCachedPhotoFaces(
  record: PhotoRawFaceCacheRecord
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_PHOTO_FACES, 'readwrite');
      tx.objectStore(STORE_PHOTO_FACES).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
  void pruneOldPhotoFaceRecords(db);
}

export async function getFaceCacheStats(): Promise<{
  photoCount: number;
  modelCached: boolean;
  modelBytes: number;
}> {
  const db = await openDb();
  if (!db) {
    return { photoCount: 0, modelCached: false, modelBytes: 0 };
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction([STORE_MODELS, STORE_PHOTO_FACES], 'readonly');
      let photoCount = 0;
      let modelCached = false;
      let modelBytes = 0;

      const countReq = tx.objectStore(STORE_PHOTO_FACES).count();
      countReq.onsuccess = () => {
        photoCount = countReq.result || 0;
      };
      const modelReq = tx.objectStore(STORE_MODELS).get(MODEL_KEY);
      modelReq.onsuccess = () => {
        const rec = modelReq.result as StoredModelRecord | undefined;
        if (rec?.bytes instanceof ArrayBuffer) {
          modelCached = true;
          modelBytes = rec.sizeBytes || rec.bytes.byteLength;
        }
      };

      tx.oncomplete = () => resolve({ photoCount, modelCached, modelBytes });
      tx.onerror = () => resolve({ photoCount: 0, modelCached: false, modelBytes: 0 });
      tx.onabort = () => resolve({ photoCount: 0, modelCached: false, modelBytes: 0 });
    } catch {
      resolve({ photoCount: 0, modelCached: false, modelBytes: 0 });
    }
  });
}

export async function clearFaceAnalysisCache(
  options: { includeModel?: boolean } = {}
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const stores = options.includeModel
        ? [STORE_PHOTO_FACES, STORE_MODELS]
        : [STORE_PHOTO_FACES];
      const tx = db.transaction(stores, 'readwrite');
      tx.objectStore(STORE_PHOTO_FACES).clear();
      if (options.includeModel) {
        tx.objectStore(STORE_MODELS).clear();
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
