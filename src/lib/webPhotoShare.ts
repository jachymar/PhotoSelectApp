import {
  DrivePhotoFile,
  fetchDriveFileBytes,
  getExtension,
  getFileStem,
} from './driveApi';
import { tr } from './i18n';
import { withTimeout } from './interactionGate';
import { readLocalFileBytes } from './localMedia';
import { getCachedDetailPreview } from './previewCacheDb';
import { extractRawEmbeddedPreviewBlob } from './rawParser';

const FULL_SHARE_DOWNLOAD_TIMEOUT_MS = 90_000;

const RAW_MIME_BY_EXTENSION: Record<string, string> = {
  dng: 'image/x-adobe-dng',
  cr3: 'image/x-canon-cr3',
  cr2: 'image/x-canon-cr2',
  crw: 'image/x-canon-crw',
  nef: 'image/x-nikon-nef',
  nrw: 'image/x-nikon-nrw',
  arw: 'image/x-sony-arw',
  sr2: 'image/x-sony-sr2',
  srf: 'image/x-sony-srf',
  raf: 'image/x-fuji-raf',
  orf: 'image/x-olympus-orf',
  rw2: 'image/x-panasonic-rw2',
  pef: 'image/x-pentax-pef',
  srw: 'image/x-samsung-srw',
  x3f: 'image/x-sigma-x3f',
  iiq: 'image/x-phaseone-iiq',
  '3fr': 'image/x-hasselblad-3fr',
};

const STANDARD_IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  gif: 'image/gif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};

function resolveMimeTypeForShare(file: DrivePhotoFile): string {
  const ext = (file.fileExtension || getExtension(file.name)).toLowerCase();
  if (!file.isRaw && STANDARD_IMAGE_MIME_BY_EXTENSION[ext]) {
    return STANDARD_IMAGE_MIME_BY_EXTENSION[ext];
  }
  if (file.isRaw && RAW_MIME_BY_EXTENSION[ext]) {
    return RAW_MIME_BY_EXTENSION[ext];
  }
  if (file.mimeType && file.mimeType.trim().length > 0) {
    return file.mimeType.trim();
  }
  return file.isRaw ? 'application/octet-stream' : 'image/jpeg';
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function getErrorName(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const name = (err as { name?: unknown }).name;
  return typeof name === 'string' ? name : '';
}

export async function prepareWebPhotoFileForShare(params: {
  file: DrivePhotoFile;
  convertRawToJpg: boolean;
  accessToken?: string | null;
  signal?: AbortSignal;
  onProgress?: (progress: number) => void;
}): Promise<File> {
  const { file, convertRawToJpg, accessToken, signal, onProgress } = params;
  const emit = (p: number) => {
    onProgress?.(clampProgress(p));
  };

  emit(0.06);

  if (convertRawToJpg && file.isRaw) {
    let previewBlob: Blob | null = null;

    const fullCached = await getCachedDetailPreview(`${file.id}:full`);
    if (fullCached?.blob && fullCached.blob.size > 0) {
      previewBlob = fullCached.blob;
      emit(0.85);
    }

    if (!previewBlob) {
      emit(0.18);
      const extracted = await extractRawEmbeddedPreviewBlob(
        accessToken,
        file,
        signal
      );
      if (extracted?.blob && extracted.blob.size > 0) {
        previewBlob = extracted.blob;
        emit(0.88);
      }
    }

    if (!previewBlob) {
      emit(0.9);
      const autoCached = await getCachedDetailPreview(`${file.id}:auto`);
      if (autoCached?.blob && autoCached.blob.size > 0) {
        previewBlob = autoCached.blob;
      }
    }

    if (!previewBlob) {
      throw new Error(
        tr(
          'Nepodařilo se vytáhnout JPG náhled z RAW souboru.',
          'Could not extract JPG preview from the RAW file.'
        )
      );
    }

    const jpgFileName = `${getFileStem(file.name)}.jpg`;
    const jpgFile = new File([previewBlob], jpgFileName, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
    emit(1);
    return jpgFile;
  }

  const resolvedMime = resolveMimeTypeForShare(file);

  // Original JPG or original RAW: reuse browser File directly when available
  if (file.localFile) {
    emit(0.5);
    const localFile = file.localFile;
    // Local RAW files selected via <input type="file"> or FS Access often have empty MIME type (""),
    // which causes iOS/iPadOS Safari share sheet to fail UTI detection. Wrap with the proper RAW MIME.
    const prepared =
      (!localFile.type || localFile.type === 'application/octet-stream') &&
      resolvedMime &&
      resolvedMime !== localFile.type
        ? new File([localFile], file.name || localFile.name, {
            type: resolvedMime,
            lastModified: localFile.lastModified || Date.now(),
          })
        : localFile;
    emit(1);
    return prepared;
  }

  if (file.sourceKind && file.sourceKind !== 'drive') {
    emit(0.2);
    const bytes = await withTimeout(
      readLocalFileBytes(file, undefined, signal),
      FULL_SHARE_DOWNLOAD_TIMEOUT_MS,
      tr(`Načítání ${file.name}`, `Reading ${file.name}`)
    );
    emit(0.92);
    const ready = new File([bytes], file.name, {
      type: resolvedMime,
      lastModified: Date.now(),
    });
    emit(1);
    return ready;
  }

  if (!accessToken) {
    throw new Error(
      tr(
        'Chybí přístupový token ke Google Drive. Přihlaste se prosím znovu.',
        'Missing Google Drive access token. Please sign in again.'
      )
    );
  }

  const bytes = await withTimeout(
    fetchDriveFileBytes(
      accessToken,
      file.id,
      undefined,
      signal,
      (loadedBytes, totalBytes) => {
        if (totalBytes > 0) {
          emit(0.08 + 0.87 * Math.min(1, loadedBytes / totalBytes));
        } else if (loadedBytes > 0) {
          // Smooth asymptotic progress when Content-Length is unavailable
          const approx = 1 - Math.exp(-loadedBytes / (18 * 1024 * 1024));
          emit(0.08 + 0.8 * approx);
        }
      },
      file.sizeBytes > 0 ? file.sizeBytes : undefined
    ),
    FULL_SHARE_DOWNLOAD_TIMEOUT_MS,
    tr(`Stahování ${file.name}`, `Downloading ${file.name}`)
  );

  emit(0.96);
  const ready = new File([bytes], file.name, {
    type: resolvedMime,
    lastModified: Date.now(),
  });
  emit(1);
  return ready;
}

export type WebShareAttemptResult =
  | { status: 'shared' }
  | { status: 'cancelled' }
  | {
      status: 'needs-gesture';
      file: File;
      candidates: File[];
      canShareFiles: true;
    }
  | { status: 'unsupported'; file: File; canShareFiles: false };

function safeCanShareFiles(
  nav: Navigator & { canShare?: (data: ShareData) => boolean },
  files: File[]
): boolean {
  if (typeof nav.canShare !== 'function') {
    return false;
  }
  try {
    return nav.canShare({ files });
  } catch {
    return false;
  }
}

function buildShareFileCandidates(file: File): File[] {
  const ext = getExtension(file.name).toLowerCase();
  const isRawExt = Boolean(RAW_MIME_BY_EXTENSION[ext]);
  const standardMime = STANDARD_IMAGE_MIME_BY_EXTENSION[ext];
  const vendorRawMime = RAW_MIME_BY_EXTENSION[ext];

  const desiredTypes: string[] = [];
  const pushType = (mime: string | undefined | null) => {
    if (mime === undefined || mime === null) return;
    if (!desiredTypes.includes(mime)) {
      desiredTypes.push(mime);
    }
  };

  if (isRawExt) {
    // Prefer vendor RAW MIME (maps cleanly to Apple UTType on iOS/iPadOS), then original type,
    // then standard image/tiff (TIFF-based RAW container), then generic binary / empty MIME.
    pushType(vendorRawMime);
    if (file.type) pushType(file.type);
    pushType('image/tiff');
    pushType('image/x-adobe-dng');
    pushType('application/octet-stream');
    pushType('');
  } else {
    if (file.type) pushType(file.type);
    if (standardMime) pushType(standardMime);
    pushType('image/jpeg');
  }

  const candidates: File[] = [];
  for (const mime of desiredTypes) {
    if (mime === file.type) {
      candidates.push(file);
    } else {
      candidates.push(
        new File([file], file.name, {
          type: mime,
          lastModified: file.lastModified,
        })
      );
    }
  }
  return candidates;
}

export function resolveShareableFileCandidates(file: File): File[] {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return [];
  }

  const nav = navigator as Navigator & {
    canShare?: (data: ShareData) => boolean;
  };
  const allCandidates = buildShareFileCandidates(file);

  if (typeof nav.canShare !== 'function') {
    // Older Safari versions expose navigator.share without canShare; let share attempt decide
    return allCandidates;
  }

  const accepted = allCandidates.filter((candidate) =>
    safeCanShareFiles(nav, [candidate])
  );
  return accepted;
}

export async function tryWebShareFile(
  file: File,
  options?: {
    fromDirectUserGesture?: boolean;
    precomputedCandidates?: File[];
  }
): Promise<WebShareAttemptResult> {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return { status: 'unsupported', file, canShareFiles: false };
  }

  const nav = navigator as Navigator & {
    canShare?: (data: ShareData) => boolean;
  };

  const candidates =
    options?.precomputedCandidates && options.precomputedCandidates.length > 0
      ? options.precomputedCandidates
      : resolveShareableFileCandidates(file);

  if (candidates.length === 0) {
    return { status: 'unsupported', file, canShareFiles: false };
  }

  const fromDirectGesture = Boolean(options?.fromDirectUserGesture);

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    try {
      // IMPORTANT: Pass ONLY `{ files }` without `title` or `text`.
      // On iOS/iPadOS Safari PWA, combining `title` with `files` frequently breaks RAW/file sharing.
      await nav.share({
        files: [candidate],
      });
      return { status: 'shared' };
    } catch (err: unknown) {
      const errName = getErrorName(err);
      if (errName === 'AbortError') {
        return { status: 'cancelled' };
      }
      if (errName === 'NotAllowedError') {
        if (!fromDirectGesture) {
          // Download/conversion likely exceeded transient user activation window — prompt a single tap.
          return {
            status: 'needs-gesture',
            file: candidate,
            candidates: candidates.slice(i),
            canShareFiles: true,
          };
        }
        // Inside a direct click handler, NotAllowedError may mean this MIME candidate was rejected;
        // try remaining candidates before reporting unsupported.
        continue;
      }
      // TypeError / DataError / InvalidStateError on a specific MIME candidate: try next fallback MIME
      continue;
    }
  }

  return { status: 'unsupported', file, canShareFiles: false };
}

export async function tryWebShareDriveLink(
  file: DrivePhotoFile
): Promise<'shared' | 'cancelled' | 'unsupported'> {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return 'unsupported';
  }
  const url = `https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`;
  try {
    await navigator.share({
      title: file.name,
      url,
    });
    return 'shared';
  } catch (err: unknown) {
    if (getErrorName(err) === 'AbortError') {
      return 'cancelled';
    }
    return 'unsupported';
  }
}

export function downloadWebPhotoFile(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
