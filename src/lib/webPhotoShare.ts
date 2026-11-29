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
  if (file.mimeType && file.mimeType.trim().length > 0) {
    return file.mimeType.trim();
  }
  if (!file.isRaw && STANDARD_IMAGE_MIME_BY_EXTENSION[ext]) {
    return STANDARD_IMAGE_MIME_BY_EXTENSION[ext];
  }
  if (file.isRaw && RAW_MIME_BY_EXTENSION[ext]) {
    return RAW_MIME_BY_EXTENSION[ext];
  }
  return file.isRaw ? 'application/octet-stream' : 'image/jpeg';
}

export async function prepareWebPhotoFileForShare(params: {
  file: DrivePhotoFile;
  convertRawToJpg: boolean;
  accessToken?: string | null;
  signal?: AbortSignal;
}): Promise<File> {
  const { file, convertRawToJpg, accessToken, signal } = params;

  if (convertRawToJpg && file.isRaw) {
    let previewBlob: Blob | null = null;

    const fullCached = await getCachedDetailPreview(`${file.id}:full`);
    if (fullCached?.blob && fullCached.blob.size > 0) {
      previewBlob = fullCached.blob;
    }

    if (!previewBlob) {
      const extracted = await extractRawEmbeddedPreviewBlob(
        accessToken,
        file,
        signal
      );
      if (extracted?.blob && extracted.blob.size > 0) {
        previewBlob = extracted.blob;
      }
    }

    if (!previewBlob) {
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
    return new File([previewBlob], jpgFileName, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
  }

  // Original JPG or original RAW: reuse browser File directly when available
  if (file.localFile) {
    return file.localFile;
  }

  const mimeType = resolveMimeTypeForShare(file);

  if (file.sourceKind && file.sourceKind !== 'drive') {
    const bytes = await withTimeout(
      readLocalFileBytes(file, undefined, signal),
      FULL_SHARE_DOWNLOAD_TIMEOUT_MS,
      tr(`Načítání ${file.name}`, `Reading ${file.name}`)
    );
    return new File([bytes], file.name, {
      type: mimeType,
      lastModified: Date.now(),
    });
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
    fetchDriveFileBytes(accessToken, file.id, undefined, signal),
    FULL_SHARE_DOWNLOAD_TIMEOUT_MS,
    tr(`Stahování ${file.name}`, `Downloading ${file.name}`)
  );

  return new File([bytes], file.name, {
    type: mimeType,
    lastModified: Date.now(),
  });
}

export type WebShareAttemptResult =
  | { status: 'shared' }
  | { status: 'cancelled' }
  | { status: 'needs-gesture'; file: File; canShareFiles: true }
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

function resolveShareableFileCandidate(
  nav: Navigator & { canShare?: (data: ShareData) => boolean },
  file: File
): File | null {
  if (typeof nav.canShare !== 'function') {
    // Some older Safari versions expose navigator.share without canShare; let share attempt decide
    return file;
  }

  if (safeCanShareFiles(nav, [file])) {
    return file;
  }

  // Safari sometimes rejects vendor-specific RAW MIME types in canShare(),
  // while accepting generic binary or empty MIME with the original filename extension.
  const fallbackTypes = ['application/octet-stream', ''];
  for (const fallbackType of fallbackTypes) {
    if (file.type === fallbackType) continue;
    const altFile = new File([file], file.name, {
      type: fallbackType,
      lastModified: file.lastModified,
    });
    if (safeCanShareFiles(nav, [altFile])) {
      return altFile;
    }
  }

  return null;
}

export async function tryWebShareFile(
  file: File
): Promise<WebShareAttemptResult> {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return { status: 'unsupported', file, canShareFiles: false };
  }

  const nav = navigator as Navigator & {
    canShare?: (data: ShareData) => boolean;
  };

  const candidate = resolveShareableFileCandidate(nav, file);
  if (!candidate) {
    return { status: 'unsupported', file, canShareFiles: false };
  }

  try {
    await nav.share({
      files: [candidate],
      title: candidate.name,
    });
    return { status: 'shared' };
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { status: 'cancelled' };
    }
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      return { status: 'needs-gesture', file: candidate, canShareFiles: true };
    }
    return { status: 'unsupported', file, canShareFiles: false };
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
