import type { DrivePhotoFile } from './driveApi';
import type { NativePhotoExifHints } from './localMedia';
import { getRememberedGoogleEmail } from './auth';
import { tr } from './i18n';

export interface GooglePhotosAlbum {
  id: string;
  title: string;
  productUrl?: string;
  mediaItemsCount?: number;
  isWriteable?: boolean;
}

export interface GooglePhotosSession {
  accessToken: string;
  email: string | null;
  expiresAtMs: number;
}

export interface UploadedPhotoBatchItem {
  file: DrivePhotoFile;
  uploadToken: string;
  uploadedFileName: string;
}

export interface GooglePhotosBatchCreateResult {
  succeededIds: string[];
  succeededNames: string[];
  failed: Array<{ file: DrivePhotoFile; error: string }>;
}

const PHOTOS_SESSION_STORAGE_KEY = 'selectra_google_photos_oauth_v1';
const PHOTOS_TOKEN_TTL_MS = 50 * 60 * 1000;

let cachedPhotosSession: GooglePhotosSession | null = null;

export class GooglePhotosApiError extends Error {
  status: number;
  isAuthError: boolean;
  isApiDisabledError: boolean;

  constructor(
    message: string,
    status: number,
    options?: { isAuthError?: boolean; isApiDisabledError?: boolean }
  ) {
    super(message);
    this.name = 'GooglePhotosApiError';
    this.status = status;
    this.isAuthError = Boolean(options?.isAuthError);
    this.isApiDisabledError = Boolean(options?.isApiDisabledError);
  }
}

export function isNativeGooglePhotosSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.FrameCullNative?.requestGooglePhotosAuth) &&
    Boolean(window.FrameCullNative?.uploadPhotoToGooglePhotos) &&
    Boolean(window.FrameCullNative?.googlePhotosApiRequest)
  );
}

export function getCachedGooglePhotosSession(): GooglePhotosSession | null {
  if (
    cachedPhotosSession &&
    cachedPhotosSession.expiresAtMs > Date.now() + 45_000
  ) {
    return cachedPhotosSession;
  }
  try {
    const raw = window.localStorage.getItem(PHOTOS_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GooglePhotosSession>;
    if (
      typeof parsed.accessToken === 'string' &&
      parsed.accessToken.trim().length > 0 &&
      typeof parsed.expiresAtMs === 'number' &&
      parsed.expiresAtMs > Date.now() + 45_000
    ) {
      cachedPhotosSession = {
        accessToken: parsed.accessToken,
        email: typeof parsed.email === 'string' ? parsed.email : null,
        expiresAtMs: parsed.expiresAtMs,
      };
      return cachedPhotosSession;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function saveGooglePhotosSession(session: GooglePhotosSession): void {
  cachedPhotosSession = session;
  try {
    window.localStorage.setItem(
      PHOTOS_SESSION_STORAGE_KEY,
      JSON.stringify(session)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearGooglePhotosSession(): void {
  cachedPhotosSession = null;
  try {
    window.localStorage.removeItem(PHOTOS_SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export async function connectGooglePhotos(options?: {
  interactive?: boolean;
  forceAccountSelect?: boolean;
  invalidateToken?: string | null;
}): Promise<GooglePhotosSession | null> {
  const interactive = options?.interactive ?? true;
  const forceAccountSelect = Boolean(options?.forceAccountSelect);

  if (!forceAccountSelect && !options?.invalidateToken) {
    const existing = getCachedGooglePhotosSession();
    if (existing) return existing;
  }

  const nativeAuth = window.FrameCullNative?.requestGooglePhotosAuth;
  if (!nativeAuth) {
    if (!interactive) return null;
    throw new Error(
      tr(
        'Přímý export do Google Fotek je dostupný v nainstalované Android APK aplikaci Selectra.',
        'Direct export to Google Photos is available in the installed Android APK app Selectra.'
      )
    );
  }

  const loginHint = forceAccountSelect ? null : getRememberedGoogleEmail();
  const res = await nativeAuth({
    interactive,
    forceAccountSelect,
    loginHint,
    invalidateToken: options?.invalidateToken ?? null,
  });

  if (!res || res.cancelled || !res.available || !res.accessToken) {
    return null;
  }

  const session: GooglePhotosSession = {
    accessToken: res.accessToken,
    email: res.email ?? loginHint ?? null,
    expiresAtMs: Date.now() + PHOTOS_TOKEN_TTL_MS,
  };
  saveGooglePhotosSession(session);
  return session;
}

function parseGooglePhotosError(
  status: number,
  rawBody: string
): GooglePhotosApiError {
  let detail = '';
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: string; status?: string };
    };
    if (parsed?.error?.message) {
      detail = parsed.error.message;
    }
  } catch {
    detail = rawBody.trim().slice(0, 220);
  }

  const lower = detail.toLowerCase();
  const isApiDisabled =
    status === 403 &&
    (lower.includes('has not been used') ||
      lower.includes('is disabled') ||
      lower.includes('photoslibrary.googleapis.com') ||
      lower.includes('not enabled'));

  if (status === 401) {
    return new GooglePhotosApiError(
      tr(
        'Přihlášení do Google Fotek vypršelo. Zkuste prosím připojit Google Fotky znovu.',
        'Google Photos session expired. Please reconnect Google Photos.'
      ),
      status,
      { isAuthError: true }
    );
  }

  if (isApiDisabled) {
    return new GooglePhotosApiError(
      tr(
        'Photos Library API není v Google Cloud projektu zapnuté. Zapněte „Photos Library API“ v Google Cloud Console a zkuste to znovu.',
        'Photos Library API is not enabled in your Google Cloud project. Enable "Photos Library API" in Google Cloud Console and try again.'
      ),
      status,
      { isApiDisabledError: true }
    );
  }

  if (status === 403) {
    return new GooglePhotosApiError(
      tr(
        `Google Fotky zamítly požadavek (403). Zkontrolujte oprávnění photoslibrary.appendonly v Google Cloud Console.${detail ? ` (${detail})` : ''}`,
        `Google Photos denied the request (403). Verify photoslibrary.appendonly scope in Google Cloud Console.${detail ? ` (${detail})` : ''}`
      ),
      status,
      { isAuthError: lower.includes('insufficient') || lower.includes('scope') }
    );
  }

  if (status === 429) {
    return new GooglePhotosApiError(
      tr(
        'Google Fotky dočasně omezily rychlost nahrávání (429). Zkuste to za chvíli znovu.',
        'Google Photos temporarily rate-limited uploads (429). Please retry in a moment.'
      ),
      status
    );
  }

  return new GooglePhotosApiError(
    detail
      ? `Google Fotky (HTTP ${status}): ${detail}`
      : tr(
          `Chyba Google Fotek (HTTP ${status}).`,
          `Google Photos error (HTTP ${status}).`
        ),
    status
  );
}

async function photosApiCall<T>(
  method: 'GET' | 'POST',
  path: string,
  accessToken: string,
  body?: unknown,
  retries = 3
): Promise<T> {
  const jsonBody = body !== undefined ? JSON.stringify(body) : null;
  const nativeReq =
    typeof window !== 'undefined'
      ? window.FrameCullNative?.googlePhotosApiRequest
      : undefined;

  for (let attempt = 0; attempt < Math.max(1, retries); attempt++) {
    let status = 0;
    let bodyText = '';
    if (nativeReq) {
      try {
        const res = await nativeReq({
          method,
          path,
          accessToken,
          body: jsonBody,
        });
        status = res.status;
        bodyText = res.body || '';
        if (res.ok) {
          return (bodyText ? JSON.parse(bodyText) : {}) as T;
        }
      } catch (err) {
        if (attempt + 1 < retries) {
          await new Promise((r) =>
            setTimeout(r, Math.min(8000, 900 * Math.pow(2, attempt)))
          );
          continue;
        }
        throw err;
      }
    } else {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45_000);
      try {
        const resp = await fetch(`https://photoslibrary.googleapis.com${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
            ...(method === 'POST'
              ? { 'Content-Type': 'application/json; charset=UTF-8' }
              : {}),
          },
          ...(method === 'POST' && jsonBody ? { body: jsonBody } : {}),
          signal: controller.signal,
        });
        status = resp.status;
        bodyText = await resp.text();
        if (resp.ok) {
          return (bodyText ? JSON.parse(bodyText) : {}) as T;
        }
      } catch (err) {
        if (attempt + 1 < retries) {
          await new Promise((r) =>
            setTimeout(r, Math.min(8000, 900 * Math.pow(2, attempt)))
          );
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }

    const isRetryable = status === 429 || status >= 500;
    if (isRetryable && attempt + 1 < retries) {
      const jitter = Math.floor(Math.random() * 250);
      await new Promise((r) =>
        setTimeout(r, Math.min(8000, 1000 * Math.pow(2, attempt) + jitter))
      );
      continue;
    }
    throw parseGooglePhotosError(status, bodyText);
  }
  throw parseGooglePhotosError(500, '');
}

/**
 * Lists albums previously created by Selectra (app-created data scope).
 */
export async function listAppCreatedGooglePhotosAlbums(
  accessToken: string
): Promise<GooglePhotosAlbum[]> {
  const albums: GooglePhotosAlbum[] = [];
  let nextPageToken: string | undefined;

  for (let page = 0; page < 4; page++) {
    const query = new URLSearchParams({ pageSize: '50' });
    if (nextPageToken) {
      query.set('pageToken', nextPageToken);
    }
    const payload = await photosApiCall<{
      albums?: Array<{
        id?: string;
        title?: string;
        productUrl?: string;
        mediaItemsCount?: string;
        isWriteable?: boolean;
      }>;
      nextPageToken?: string;
    }>('GET', `/v1/albums?${query.toString()}`, accessToken);

    if (Array.isArray(payload.albums)) {
      for (const a of payload.albums) {
        if (!a?.id || !a?.title) continue;
        if (a.isWriteable === false) continue;
        const parsedCount = a.mediaItemsCount
          ? Number.parseInt(a.mediaItemsCount, 10)
          : undefined;
        albums.push({
          id: a.id,
          title: a.title,
          productUrl: a.productUrl,
          mediaItemsCount: Number.isFinite(parsedCount)
            ? parsedCount
            : undefined,
          isWriteable: a.isWriteable ?? true,
        });
      }
    }

    if (!payload.nextPageToken) break;
    nextPageToken = payload.nextPageToken;
  }

  return albums;
}

export async function createGooglePhotosAlbum(
  accessToken: string,
  title: string
): Promise<GooglePhotosAlbum> {
  const cleanTitle = title.trim().slice(0, 500);
  if (!cleanTitle) {
    throw new Error(
      tr('Zadejte název alba pro Google Fotky.', 'Enter a Google Photos album title.')
    );
  }
  const created = await photosApiCall<{
    id: string;
    title: string;
    productUrl?: string;
    isWriteable?: boolean;
  }>('POST', '/v1/albums', accessToken, {
    album: { title: cleanTitle },
  });
  return {
    id: created.id,
    title: created.title || cleanTitle,
    productUrl: created.productUrl,
    mediaItemsCount: 0,
    isWriteable: created.isWriteable ?? true,
  };
}

function buildExifHints(file: DrivePhotoFile): NativePhotoExifHints | null {
  const dateTimeOriginal = file.takenAtMs
    ? new Date(file.takenAtMs).toISOString()
    : file.modifiedTime;
  const hasAny =
    file.cameraMake ||
    file.cameraModel ||
    dateTimeOriginal ||
    typeof file.isoSpeed === 'number' ||
    typeof file.aperture === 'number' ||
    typeof file.exposureTime === 'number' ||
    typeof file.focalLength === 'number';
  if (!hasAny) return null;
  return {
    ...(file.cameraMake ? { cameraMake: file.cameraMake } : {}),
    ...(file.cameraModel ? { cameraModel: file.cameraModel } : {}),
    ...(dateTimeOriginal ? { dateTimeOriginal } : {}),
    ...(typeof file.isoSpeed === 'number' ? { iso: file.isoSpeed } : {}),
    ...(typeof file.aperture === 'number' ? { fNumber: file.aperture } : {}),
    ...(typeof file.exposureTime === 'number'
      ? { exposureTime: file.exposureTime }
      : {}),
    ...(typeof file.focalLength === 'number'
      ? { focalLength: file.focalLength }
      : {}),
  };
}

export async function uploadSinglePhotoBytesToGooglePhotos(params: {
  file: DrivePhotoFile;
  photosAccessToken: string;
  driveAccessToken?: string | null;
  convertRawToJpg: boolean;
}): Promise<{ uploadToken: string; uploadedFileName: string }> {
  const nativeUpload = window.FrameCullNative?.uploadPhotoToGooglePhotos;
  if (!nativeUpload) {
    throw new Error(
      tr(
        'Přímé nahrávání do Google Fotek vyžaduje Android APK aplikaci Selectra.',
        'Direct upload to Google Photos requires the Selectra Android APK app.'
      )
    );
  }

  const isDriveSource = !params.file.nativeUri && params.file.sourceKind !== 'local-file';
  try {
    const res = await nativeUpload({
      photosAccessToken: params.photosAccessToken,
      uri: params.file.nativeUri ?? null,
      driveFileId: isDriveSource ? params.file.id : null,
      driveAccessToken: isDriveSource ? params.driveAccessToken ?? null : null,
      fileName: params.file.name,
      mimeType: params.file.mimeType || null,
      convertRawToJpg: params.convertRawToJpg,
      exifHints: buildExifHints(params.file),
    });
    return {
      uploadToken: res.uploadToken,
      uploadedFileName: res.fileName || params.file.name,
    };
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const httpMatch = rawMsg.match(/GOOGLE_PHOTOS_HTTP_(\d+):([\s\S]*)/);
    if (httpMatch) {
      const status = Number.parseInt(httpMatch[1], 10);
      throw parseGooglePhotosError(status, httpMatch[2] || '');
    }
    throw err;
  }
}

export interface BatchCreateResultEntry {
  uploadToken?: string;
  status?: { code?: number; message?: string };
  mediaItem?: { id?: string };
}

export function classifyBatchCreateResults(
  chunk: UploadedPhotoBatchItem[],
  results: BatchCreateResultEntry[]
): GooglePhotosBatchCreateResult {
  const succeededIds: string[] = [];
  const succeededNames: string[] = [];
  const failed: Array<{ file: DrivePhotoFile; error: string }> = [];

  for (let idx = 0; idx < chunk.length; idx++) {
    const item = chunk[idx];
    const match =
      results.find((r) => r && r.uploadToken === item.uploadToken) ||
      results[idx];

    if (!match) {
      failed.push({
        file: item.file,
        error: tr(
          'Google Fotky nevrátily potvrzení o uložení položky.',
          'Google Photos did not return a confirmation for this item.'
        ),
      });
      continue;
    }

    const hasMediaItemId = Boolean(match.mediaItem?.id);
    const hasOkStatus =
      match.status !== undefined &&
      (match.status.code === undefined || match.status.code === 0);

    if (hasMediaItemId || hasOkStatus) {
      succeededIds.push(item.file.id);
      succeededNames.push(item.file.name);
    } else {
      const code = match.status?.code ?? -1;
      failed.push({
        file: item.file,
        error:
          match.status?.message ||
          tr(
            `Nepodařilo se uložit fotku do Google Fotek (kód ${code}).`,
            `Failed to save photo to Google Photos (code ${code}).`
          ),
      });
    }
  }

  return { succeededIds, succeededNames, failed };
}

export async function commitUploadedPhotosToGooglePhotos(params: {
  photosAccessToken: string;
  items: UploadedPhotoBatchItem[];
  albumId?: string | null;
}): Promise<GooglePhotosBatchCreateResult> {
  const succeededIds: string[] = [];
  const succeededNames: string[] = [];
  const failed: Array<{ file: DrivePhotoFile; error: string }> = [];

  if (params.items.length === 0) {
    return { succeededIds, succeededNames, failed };
  }

  // Google Photos batchCreate accepts at most 50 items per request
  const chunkSize = 50;
  for (let i = 0; i < params.items.length; i += chunkSize) {
    const chunk = params.items.slice(i, i + chunkSize);
    const payload: {
      albumId?: string;
      newMediaItems: Array<{
        simpleMediaItem: {
          uploadToken: string;
          fileName: string;
        };
      }>;
    } = {
      ...(params.albumId ? { albumId: params.albumId } : {}),
      newMediaItems: chunk.map((item) => ({
        simpleMediaItem: {
          uploadToken: item.uploadToken,
          fileName: item.uploadedFileName,
        },
      })),
    };

    try {
      const res = await photosApiCall<{
        newMediaItemResults?: BatchCreateResultEntry[];
      }>('POST', '/v1/mediaItems:batchCreate', params.photosAccessToken, payload);

      const results = Array.isArray(res.newMediaItemResults)
        ? res.newMediaItemResults
        : [];
      const classified = classifyBatchCreateResults(chunk, results);
      succeededIds.push(...classified.succeededIds);
      succeededNames.push(...classified.succeededNames);
      failed.push(...classified.failed);
    } catch (err) {
      if (err instanceof GooglePhotosApiError && (err.isAuthError || err.isApiDisabledError)) {
        if (i === 0) throw err;
      }
      const msg =
        err instanceof Error
          ? err.message
          : tr(
              'Nepodařilo se uložit dávku fotek do Google Fotek.',
              'Failed to save photo batch to Google Photos.'
            );
      for (const item of chunk) {
        failed.push({ file: item.file, error: msg });
      }
    }
  }

  return { succeededIds, succeededNames, failed };
}
