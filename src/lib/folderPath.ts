import { AppLanguage, getCurrentLanguage } from './i18n';

const LS_FOLDER_PATHS_KEY = 'selectra_folder_paths_v1';

const INTERNAL_STORAGE_RE =
  /^(?:file:\/\/)?\/?(?:storage\/emulated\/\d+|sdcard|mnt\/sdcard)(?:\/(.*))?$/i;

const EXTERNAL_STORAGE_VOL_RE =
  /^(?:file:\/\/)?\/?storage\/([^/]+)(?:\/(.*))?$/i;

function safeDecodeURIComponent(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

function getInternalLabel(lang: AppLanguage): string {
  return lang === 'en' ? 'Internal Storage' : 'Interní úložiště';
}

function getMyDriveLabel(lang: AppLanguage): string {
  return lang === 'en' ? 'My Drive' : 'Můj disk';
}

function getSharedDriveLabel(lang: AppLanguage): string {
  return lang === 'en' ? 'Shared with me' : 'Sdílené se mnou';
}

function joinSegments(segments: string[]): string {
  return segments
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .join(' / ');
}

function formatSafDocId(docId: string, lang: AppLanguage): string | undefined {
  const cleaned = docId.trim();
  if (!cleaned) return undefined;

  const colonIdx = cleaned.indexOf(':');
  if (colonIdx > 0) {
    const volumeRaw = cleaned.slice(0, colonIdx).trim();
    const relRaw = cleaned.slice(colonIdx + 1).replace(/^\/+|\/+$/g, '');
    const relParts = relRaw
      ? relRaw.split('/').filter((p) => p.trim().length > 0)
      : [];

    const volLower = volumeRaw.toLowerCase();
    if (volLower === 'primary') {
      return joinSegments([getInternalLabel(lang), ...relParts]);
    }
    if (volLower === 'home') {
      return joinSegments(['Documents', ...relParts]);
    }
    // Typical SD card / USB OTG SAF volume IDs like "3F2A-1B9C" or "SDCARD"
    if (relParts.length > 0) {
      return joinSegments([volumeRaw, ...relParts]);
    }
    if (/^[0-9A-F]{4}-[0-9A-F]{4}$/i.test(volumeRaw)) {
      return volumeRaw;
    }
  }

  if (cleaned.includes('/')) {
    const parts = cleaned
      .replace(/^\/+|\/+$/g, '')
      .split('/')
      .filter((p) => p.trim().length > 0);
    if (parts.length > 0) {
      return joinSegments(parts);
    }
  }

  return undefined;
}

/**
 * Extracts a human-readable folder path from an Android SAF treeUri and/or docId.
 */
export function formatAndroidSafPath(
  treeUri?: string,
  docId?: string,
  lang: AppLanguage = getCurrentLanguage()
): string | undefined {
  if (docId && docId.trim()) {
    const fromDoc = formatSafDocId(safeDecodeURIComponent(docId), lang);
    if (fromDoc) return fromDoc;
  }

  if (!treeUri || !treeUri.trim()) return undefined;
  const trimmed = treeUri.trim();

  if (trimmed.startsWith('file://') || trimmed.startsWith('/')) {
    return formatLocalFileSystemPath(trimmed, lang);
  }

  // Prefer /document/<docId> over /tree/<treeDocId> if both exist
  const docMatch = trimmed.match(/\/document\/([^?#]+)/i);
  if (docMatch && docMatch[1]) {
    const decoded = safeDecodeURIComponent(docMatch[1]);
    const formatted = formatSafDocId(decoded, lang);
    if (formatted) return formatted;
  }

  const treeMatch = trimmed.match(/\/tree\/([^?#]+)/i);
  if (treeMatch && treeMatch[1]) {
    const decoded = safeDecodeURIComponent(treeMatch[1]);
    const formatted = formatSafDocId(decoded, lang);
    if (formatted) return formatted;
  }

  return undefined;
}

/**
 * Formats an Android filesystem path (or file:// URI) into a readable breadcrumb path.
 */
export function formatLocalFileSystemPath(
  rawPath?: string,
  lang: AppLanguage = getCurrentLanguage()
): string | undefined {
  if (!rawPath || !rawPath.trim()) return undefined;
  let path = rawPath.trim();
  if (path.startsWith('file://')) {
    path = safeDecodeURIComponent(path.slice('file://'.length));
  }
  path = path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
  if (!path) return undefined;

  const internalMatch = path.match(INTERNAL_STORAGE_RE);
  if (internalMatch) {
    const rest = (internalMatch[1] || '')
      .split('/')
      .filter((p) => p.trim().length > 0);
    return joinSegments([getInternalLabel(lang), ...rest]);
  }

  const extMatch = path.match(EXTERNAL_STORAGE_VOL_RE);
  if (extMatch) {
    const volName = extMatch[1];
    if (
      volName &&
      volName.toLowerCase() !== 'emulated' &&
      volName.toLowerCase() !== 'self'
    ) {
      const rest = (extMatch[2] || '')
        .split('/')
        .filter((p) => p.trim().length > 0);
      return joinSegments([volName, ...rest]);
    }
  }

  const parts = path
    .replace(/^\/+/, '')
    .split('/')
    .filter((p) => p.trim().length > 0);
  return parts.length > 0 ? joinSegments(parts) : undefined;
}

/**
 * Formats any stored folder path (raw Android FS path, SAF URI/docId, or already-formatted breadcrumb path)
 * into a localized, clean display path using " / " separators.
 */
export function formatDisplayFolderPath(
  rawPath?: string,
  lang: AppLanguage = getCurrentLanguage()
): string | undefined {
  if (!rawPath || !rawPath.trim()) return undefined;
  const trimmed = rawPath.trim();

  if (trimmed.startsWith('content://')) {
    return formatAndroidSafPath(trimmed, undefined, lang);
  }
  if (
    trimmed.startsWith('file://') ||
    trimmed.startsWith('/storage/') ||
    trimmed.startsWith('/sdcard') ||
    trimmed.startsWith('/mnt/')
  ) {
    return formatLocalFileSystemPath(trimmed, lang);
  }
  if (/^(?:primary|home|[0-9A-F]{4}-[0-9A-F]{4}):/i.test(trimmed)) {
    return formatSafDocId(trimmed, lang);
  }

  // Already a breadcrumb path (e.g. "Interní úložiště / DCIM / 100Canon" or "Můj disk / Akce / 100Canon")
  const segments = trimmed
    .split(/\s*\/\s*/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (segments.length === 0) return undefined;

  // Localize well-known root segment dynamically to match the active UI language
  const firstLower = segments[0].toLowerCase();
  if (
    firstLower === 'interní úložiště' ||
    firstLower === 'internal storage'
  ) {
    segments[0] = getInternalLabel(lang);
  } else if (firstLower === 'můj disk' || firstLower === 'my drive') {
    segments[0] = getMyDriveLabel(lang);
  } else if (
    firstLower === 'sdílené se mnou' ||
    firstLower === 'shared with me'
  ) {
    segments[0] = getSharedDriveLabel(lang);
  }

  return segments.join(' / ');
}

/**
 * Builds a clean folder path string from breadcrumb labels, avoiding duplicate trailing segments.
 */
export function buildBreadcrumbPath(
  labels: string[],
  trailingFolderName?: string
): string | undefined {
  const parts = labels.map((l) => l.trim()).filter((l) => l.length > 0);
  const trail = trailingFolderName?.trim();
  if (trail) {
    const last = parts[parts.length - 1];
    if (!last || last !== trail) {
      parts.push(trail);
    }
  }
  return parts.length > 0 ? parts.join(' / ') : undefined;
}

/**
 * Resolves the display path for an in-progress folder item, returning undefined only if
 * no meaningful location information exists beyond the bare folder name itself.
 */
export function resolveMeaningfulFolderPath(params: {
  folderName: string;
  explicitPath?: string;
  nativePath?: string;
  nativeDocId?: string;
  nativeTreeUri?: string;
  cachedPath?: string;
  lang?: AppLanguage;
}): string | undefined {
  const lang = params.lang ?? getCurrentLanguage();
  const candidates: Array<string | undefined> = [
    formatDisplayFolderPath(params.explicitPath, lang),
    formatDisplayFolderPath(params.nativePath, lang),
    formatAndroidSafPath(params.nativeTreeUri, params.nativeDocId, lang),
    formatDisplayFolderPath(params.cachedPath, lang),
  ];

  const cleanName = params.folderName.trim().toLowerCase();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const cleanCandidate = candidate.trim();
    if (!cleanCandidate) continue;
    // Prefer any path that contains parent hierarchy or differs from bare folderName
    if (
      cleanCandidate.includes(' / ') ||
      cleanCandidate.toLowerCase() !== cleanName
    ) {
      return cleanCandidate;
    }
  }
  return undefined;
}

/**
 * Local fast cache of folderId -> raw/formatted path so paths remain available immediately
 * across tabs (Výběr, Mazání, Menu) even before decisions are saved or when offline.
 */
export function readCachedFolderPaths(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LS_FOLDER_PATHS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [id, val] of Object.entries(parsed)) {
      if (id && typeof val === 'string' && val.trim()) {
        out[id] = val.trim().slice(0, 1024);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeCachedFolderPath(
  folderId: string,
  folderPath?: string | null
): Record<string, string> {
  const current = readCachedFolderPaths();
  if (!folderId || !folderPath || !folderPath.trim()) {
    return current;
  }
  const clean = folderPath.trim().slice(0, 1024);
  if (current[folderId] === clean) {
    return current;
  }
  const next = { ...current, [folderId]: clean };
  try {
    window.localStorage.setItem(LS_FOLDER_PATHS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function removeCachedFolderPath(
  folderId: string
): Record<string, string> {
  const current = readCachedFolderPaths();
  if (!folderId || !(folderId in current)) return current;
  const next = { ...current };
  delete next[folderId];
  try {
    window.localStorage.setItem(LS_FOLDER_PATHS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return next;
}
