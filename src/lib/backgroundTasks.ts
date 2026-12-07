import {
  AuthExpiredError,
  DriveFolder,
  DrivePhotoFile,
  LIKED_SUBFOLDER_NAME,
  copyDriveFileToFolder,
  deleteDriveFilePermanently,
  findOrCreateDriveSubfolder,
  listDriveFolderFileNames,
  moveDriveFileToFolder,
  trashDriveFile,
} from './driveApi';
import {
  WebDirectoryHandleLike,
  exportPhotosToWebDirectoryHandle,
} from './localMedia';
import {
  GooglePhotosApiError,
  UploadedPhotoBatchItem,
  clearGooglePhotosSession,
  commitUploadedPhotosToGooglePhotos,
  connectGooglePhotos,
  createGooglePhotosAlbum,
  uploadSinglePhotoBytesToGooglePhotos,
} from './googlePhotosApi';
import type { AppLanguage } from './i18n';

export type BackgroundTaskKind =
  | 'delete-trash'
  | 'delete-permanent'
  | 'export-copy'
  | 'export-move'
  | 'google-photos';

export type BackgroundTaskStatus = 'running' | 'done' | 'partial' | 'error';

export interface BackgroundTaskFailedItem {
  id: string;
  name: string;
  error: string;
}

export interface BackgroundTaskItem {
  id: string;
  kind: BackgroundTaskKind;
  title: string;
  subtitle?: string;
  done: number;
  total: number;
  status: BackgroundTaskStatus;
  summaryMessage?: string;
  failedItems: BackgroundTaskFailedItem[];
  createdAtMs: number;
  completedAtMs?: number;
}

export interface BackgroundTaskCallbacks {
  onProgress: (done: number, total: number, subtitle?: string) => void;
  onChunkProcessed?: (processedIds: string[]) => void;
  onAuthExpired?: () => void;
}

export interface BackgroundJobOutcome {
  processedIds: string[];
  skippedCount: number;
  failedItems: BackgroundTaskFailedItem[];
  summaryMessage: string;
}

export interface BackgroundDeleteJobParams {
  folder: DriveFolder | null | undefined;
  files: DrivePhotoFile[];
  executionMode: 'trash' | 'permanent';
  accessToken: string | null | undefined;
  lang: AppLanguage;
}

export interface BackgroundTransferJobParams {
  folder: DriveFolder | null | undefined;
  files: DrivePhotoFile[];
  transferMode: 'copy' | 'move';
  destinationMode: 'subfolder' | 'external';
  cleanFolderName: string;
  targetDisplayLabel: string;
  useSubfolderInExternal: boolean;
  externalSafFolder: { id: string; name: string } | null;
  externalWebDirHandle: WebDirectoryHandleLike | null;
  selectedExternalDriveFolder: DriveFolder | null;
  fallbackDriveParent: { id: string; name: string };
  cachedTargetDriveFolderId: string | null;
  existingInTargetNames: Set<string>;
  skippedExistingCount: number;
  accessToken: string | null | undefined;
  lang: AppLanguage;
}

export interface BackgroundGooglePhotosJobParams {
  folder: DriveFolder | null | undefined;
  files: DrivePhotoFile[];
  photosAccessToken: string;
  driveAccessToken: string | null | undefined;
  targetMode: 'new-album' | 'existing-album' | 'library';
  newAlbumTitle: string;
  existingAlbumId: string;
  existingAlbumTitle?: string;
  convertRawToJpg: boolean;
  targetDisplayLabel: string;
  skippedExistingCount: number;
  lang: AppLanguage;
}

const LOCAL_EXPORTED_HISTORY_PREFIX = 'selectra_liked_exported_v1:';
const NATIVE_CHUNK_SIZE = 12;
const DRIVE_CONCURRENCY = 8;
const PHOTOS_UPLOAD_CONCURRENCY = 3;

export function normalizeExportNameKey(name: string): string {
  return name.trim().toLowerCase();
}

function buildHistoryBucketKey(
  folderId: string | undefined,
  destKey: string
): string {
  return `${LOCAL_EXPORTED_HISTORY_PREFIX}${folderId || 'default'}:${destKey
    .trim()
    .toLowerCase()}`;
}

export function loadExportedNamesHistory(
  folderId?: string,
  destKey = LIKED_SUBFOLDER_NAME
): Set<string> {
  if (!folderId || typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(
      buildHistoryBucketKey(folderId, destKey)
    );
    const legacyRaw =
      destKey.toLowerCase() === 'liked'
        ? window.localStorage.getItem(
            `${LOCAL_EXPORTED_HISTORY_PREFIX}${folderId}`
          )
        : null;
    const out = new Set<string>();
    for (const r of [raw, legacyRaw]) {
      if (!r) continue;
      const parsed = JSON.parse(r);
      if (!Array.isArray(parsed)) continue;
      for (const x of parsed) {
        if (typeof x === 'string' && x.trim().length > 0) {
          out.add(normalizeExportNameKey(x));
        }
      }
    }
    return out;
  } catch {
    return new Set();
  }
}

export function saveExportedNamesHistory(
  folderId: string | undefined,
  destKey: string,
  names: Iterable<string>
): void {
  if (!folderId || typeof window === 'undefined') return;
  try {
    const existing = loadExportedNamesHistory(folderId, destKey);
    for (const n of names) {
      const key = normalizeExportNameKey(n);
      if (key) existing.add(key);
    }
    const arr = Array.from(existing).slice(-5000);
    window.localStorage.setItem(
      buildHistoryBucketKey(folderId, destKey),
      JSON.stringify(arr)
    );
  } catch {
    // Ignore storage quota errors
  }
}

function formatFileNoun(count: number, lang: AppLanguage): string {
  if (lang === 'en') {
    return count === 1 ? 'file' : 'files';
  }
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (count === 1) return 'soubor';
  if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) {
    return 'soubory';
  }
  return 'souborů';
}

function formatCount(count: number, lang: AppLanguage): string {
  return count.toLocaleString(lang === 'en' ? 'en-US' : 'cs-CZ');
}

function isRetryableDriveError(err: unknown): boolean {
  if (err instanceof AuthExpiredError) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return /429|500|502|503|504|rate|quota|network|fetch/i.test(msg);
}

async function runWithTransientRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isRetryableDriveError(err)) throw err;
    await new Promise((r) => window.setTimeout(r, 450));
    return await fn();
  }
}

export async function runBackgroundDeleteJob(
  params: BackgroundDeleteJobParams,
  callbacks: BackgroundTaskCallbacks
): Promise<BackgroundJobOutcome> {
  const { folder, files, executionMode, accessToken, lang } = params;
  const isEn = lang === 'en';
  const total = files.length;
  const processedIds: string[] = [];
  const failedItems: BackgroundTaskFailedItem[] = [];
  let done = 0;

  const sourceKind = folder?.sourceKind || files[0]?.sourceKind || 'drive';
  const isAndroidSaf = sourceKind === 'android-saf';

  callbacks.onProgress(0, total);

  if (isAndroidSaf && window.FrameCullNative) {
    const uriToFile = new Map<string, DrivePhotoFile>();
    const uris: string[] = [];
    for (const f of files) {
      if (f.nativeUri) {
        uriToFile.set(f.nativeUri, f);
        uris.push(f.nativeUri);
      } else {
        failedItems.push({
          id: f.id,
          name: f.name,
          error: isEn ? 'Missing Android storage URI.' : 'Chybí Android URI souboru.',
        });
        done++;
      }
    }

    if (done > 0) {
      callbacks.onProgress(done, total);
    }

    const folderId = folder?.id || '';

    for (let i = 0; i < uris.length; i += NATIVE_CHUNK_SIZE) {
      const chunkUris = uris.slice(i, i + NATIVE_CHUNK_SIZE);
      try {
        let result: {
          succeeded: string[];
          failed: Array<{ uri: string; error: string }>;
        };
        if (executionMode === 'permanent') {
          if (!window.FrameCullNative.deleteFilesPermanently) {
            throw new Error(
              isEn
                ? 'This Android app version does not support permanent deletion.'
                : 'Tato verze Android aplikace nepodporuje trvalé smazání.'
            );
          }
          result = await window.FrameCullNative.deleteFilesPermanently(chunkUris);
        } else {
          if (!window.FrameCullNative.moveToSubfolderTrash) {
            throw new Error(
              isEn
                ? 'This Android app version does not support moving to Trash.'
                : 'Tato verze Android aplikace nepodporuje přesun do koše.'
            );
          }
          result = await window.FrameCullNative.moveToSubfolderTrash(
            folderId,
            chunkUris
          );
        }

        const chunkProcessedIds: string[] = [];
        for (const uri of result.succeeded) {
          const matched = uriToFile.get(uri);
          if (matched) {
            processedIds.push(matched.id);
            chunkProcessedIds.push(matched.id);
          }
        }
        for (const fail of result.failed) {
          const matched = uriToFile.get(fail.uri);
          if (matched) {
            failedItems.push({
              id: matched.id,
              name: matched.name,
              error: fail.error,
            });
          }
        }

        if (chunkProcessedIds.length > 0) {
          callbacks.onChunkProcessed?.(chunkProcessedIds);
        }
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : isEn
              ? 'Failed to delete files in local storage.'
              : 'Chyba při mazání souborů v lokálním úložišti.';
        for (const uri of chunkUris) {
          const matched = uriToFile.get(uri);
          if (matched) {
            failedItems.push({ id: matched.id, name: matched.name, error: msg });
          }
        }
      }

      done = Math.min(total, done + chunkUris.length);
      callbacks.onProgress(done, total);
    }
  } else {
    // Google Drive API with higher concurrency (8 parallel requests)
    if (!accessToken) {
      callbacks.onAuthExpired?.();
      throw new Error(
        isEn
          ? 'Google Drive session expired.'
          : 'Relace Google Disku vypršela.'
      );
    }

    for (let i = 0; i < files.length; i += DRIVE_CONCURRENCY) {
      const batch = files.slice(i, i + DRIVE_CONCURRENCY);
      const chunkProcessedIds: string[] = [];
      let authExpiredHit = false;

      await Promise.all(
        batch.map(async (file) => {
          try {
            await runWithTransientRetry(async () => {
              if (executionMode === 'permanent') {
                await deleteDriveFilePermanently(accessToken, file.id);
              } else {
                await trashDriveFile(accessToken, file.id);
              }
            });
            processedIds.push(file.id);
            chunkProcessedIds.push(file.id);
          } catch (err: unknown) {
            if (err instanceof AuthExpiredError) {
              authExpiredHit = true;
            }
            failedItems.push({
              id: file.id,
              name: file.name,
              error:
                err instanceof Error
                  ? err.message
                  : isEn
                    ? 'Delete error'
                    : 'Chyba mazání',
            });
          } finally {
            done++;
            callbacks.onProgress(done, total);
          }
        })
      );

      if (chunkProcessedIds.length > 0) {
        callbacks.onChunkProcessed?.(chunkProcessedIds);
      }

      if (authExpiredHit) {
        callbacks.onAuthExpired?.();
        break;
      }
    }
  }

  const count = processedIds.length;
  const noun = formatFileNoun(count, lang);
  const summaryMessage =
    count > 0
      ? executionMode === 'permanent'
        ? isEn
          ? `Permanently deleted ${formatCount(count, lang)} ${noun}.`
          : `Trvale smazáno: ${formatCount(count, lang)} ${noun}.`
        : isAndroidSaf
          ? isEn
            ? `Moved ${formatCount(count, lang)} ${noun} to "_Vyrazene".`
            : `Přesunuto do „_Vyrazene“: ${formatCount(count, lang)} ${noun}.`
          : isEn
            ? `Moved ${formatCount(count, lang)} ${noun} to Google Drive Trash.`
            : `Přesunuto do koše Google Disku: ${formatCount(count, lang)} ${noun}.`
      : isEn
        ? 'No files were deleted.'
        : 'Žádné soubory nebyly smazány.';

  return {
    processedIds,
    skippedCount: 0,
    failedItems,
    summaryMessage,
  };
}

export async function runBackgroundTransferJob(
  params: BackgroundTransferJobParams,
  callbacks: BackgroundTaskCallbacks
): Promise<BackgroundJobOutcome> {
  const {
    folder,
    files,
    transferMode,
    destinationMode,
    cleanFolderName,
    targetDisplayLabel,
    useSubfolderInExternal,
    externalSafFolder,
    externalWebDirHandle,
    selectedExternalDriveFolder,
    fallbackDriveParent,
    cachedTargetDriveFolderId,
    existingInTargetNames,
    skippedExistingCount,
    accessToken,
    lang,
  } = params;

  const isEn = lang === 'en';
  const total = files.length;
  const processedIds: string[] = [];
  const newlyExportedNames: string[] = [];
  const failedItems: BackgroundTaskFailedItem[] = [];
  let skippedRuntimeCount = 0;
  let done = 0;

  const sourceKind = folder?.sourceKind || files[0]?.sourceKind || 'drive';
  const isAndroidSaf = sourceKind === 'android-saf';

  callbacks.onProgress(0, total);

  if (destinationMode === 'external' && externalWebDirHandle) {
    const res = await exportPhotosToWebDirectoryHandle(
      externalWebDirHandle,
      useSubfolderInExternal ? cleanFolderName : null,
      files,
      (d, t) => callbacks.onProgress(d, t)
    );
    const failedNames = new Set(res.failed.map((fl) => fl.name));
    for (const f of files) {
      if (!failedNames.has(f.name)) {
        processedIds.push(f.id);
      }
    }
    for (const fl of res.failed) {
      const matched = files.find((f) => f.name === fl.name);
      failedItems.push({
        id: matched?.id || fl.name,
        name: fl.name,
        error: fl.error,
      });
    }
    const noun = formatFileNoun(processedIds.length, lang);
    return {
      processedIds,
      skippedCount: skippedExistingCount,
      failedItems,
      summaryMessage: isEn
        ? `Copied ${formatCount(processedIds.length, lang)} ${noun} to "${res.targetFolderLabel}".`
        : `Zkopírováno do složky „${res.targetFolderLabel}“: ${formatCount(processedIds.length, lang)} ${noun}.`,
    };
  }

  if (isAndroidSaf && window.FrameCullNative) {
    const uriToFile = new Map<string, DrivePhotoFile>();
    const uris: string[] = [];
    for (const f of files) {
      if (f.nativeUri) {
        uriToFile.set(f.nativeUri, f);
        uris.push(f.nativeUri);
      } else {
        failedItems.push({
          id: f.id,
          name: f.name,
          error: isEn ? 'Missing Android storage URI.' : 'Chybí Android URI souboru.',
        });
        done++;
      }
    }
    if (done > 0) callbacks.onProgress(done, total);

    const nativeOp =
      transferMode === 'move'
        ? window.FrameCullNative.moveToSubfolder
        : window.FrameCullNative.copyToSubfolder;

    if (!nativeOp) {
      throw new Error(
        isEn
          ? `This Android app version does not support writing to "${cleanFolderName}".`
          : `Tato verze Android aplikace nepodporuje zápis do složky „${cleanFolderName}“.`
      );
    }

    const targetFolderId =
      destinationMode === 'external' && externalSafFolder
        ? externalSafFolder.id
        : folder?.id || '';
    const targetSubfolderName =
      destinationMode === 'external' && !useSubfolderInExternal
        ? '.'
        : cleanFolderName;

    for (let i = 0; i < uris.length; i += NATIVE_CHUNK_SIZE) {
      const chunkUris = uris.slice(i, i + NATIVE_CHUNK_SIZE);
      try {
        const result = await nativeOp(
          targetFolderId,
          targetSubfolderName,
          chunkUris
        );
        const chunkProcessedIds: string[] = [];
        const chunkNames: string[] = [];
        for (const uri of result.succeeded) {
          const matched = uriToFile.get(uri);
          if (matched) {
            processedIds.push(matched.id);
            chunkProcessedIds.push(matched.id);
            newlyExportedNames.push(matched.name);
            chunkNames.push(matched.name);
          }
        }
        for (const fail of result.failed) {
          const matched = uriToFile.get(fail.uri);
          if (matched) {
            failedItems.push({
              id: matched.id,
              name: matched.name,
              error: fail.error,
            });
          }
        }
        if (chunkNames.length > 0) {
          saveExportedNamesHistory(targetFolderId, cleanFolderName, chunkNames);
        }
        if (chunkProcessedIds.length > 0 && transferMode === 'move') {
          callbacks.onChunkProcessed?.(chunkProcessedIds);
        }
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : isEn
              ? `Failed to write to "${cleanFolderName}" on device.`
              : `Chyba při zápisu do složky „${cleanFolderName}“ na zařízení.`;
        for (const uri of chunkUris) {
          const matched = uriToFile.get(uri);
          if (matched) {
            failedItems.push({ id: matched.id, name: matched.name, error: msg });
          }
        }
      }
      done = Math.min(total, done + chunkUris.length);
      callbacks.onProgress(done, total);
    }
  } else {
    // Google Drive API
    if (!accessToken || !folder) {
      callbacks.onAuthExpired?.();
      throw new Error(
        isEn ? 'Google Drive session expired.' : 'Relace Google Disku vypršela.'
      );
    }

    let targetDriveFolder: DriveFolder;
    if (cachedTargetDriveFolderId) {
      targetDriveFolder = {
        id: cachedTargetDriveFolderId,
        name: targetDisplayLabel,
      };
    } else if (destinationMode === 'subfolder') {
      targetDriveFolder = await findOrCreateDriveSubfolder(
        accessToken,
        folder.id,
        cleanFolderName
      );
    } else {
      const baseParent = selectedExternalDriveFolder || fallbackDriveParent;
      if (useSubfolderInExternal) {
        targetDriveFolder = await findOrCreateDriveSubfolder(
          accessToken,
          baseParent.id,
          cleanFolderName
        );
      } else {
        targetDriveFolder = { id: baseParent.id, name: baseParent.name };
      }
    }

    const liveExistingNames = new Set(existingInTargetNames);
    if (!cachedTargetDriveFolderId && targetDriveFolder.id) {
      const freshNames = await listDriveFolderFileNames(
        accessToken,
        targetDriveFolder.id
      );
      for (const n of freshNames) liveExistingNames.add(n);
    }

    for (let i = 0; i < files.length; i += DRIVE_CONCURRENCY) {
      const batch = files.slice(i, i + DRIVE_CONCURRENCY);
      const chunkProcessedIds: string[] = [];
      let authExpiredHit = false;

      await Promise.all(
        batch.map(async (file) => {
          const nameKey = normalizeExportNameKey(file.name);
          if (liveExistingNames.has(nameKey)) {
            skippedRuntimeCount++;
            done++;
            callbacks.onProgress(done, total);
            return;
          }
          liveExistingNames.add(nameKey);

          try {
            await runWithTransientRetry(async () => {
              if (transferMode === 'move') {
                const sourceParentId = file.parents?.[0] || folder.id;
                await moveDriveFileToFolder(
                  accessToken,
                  file.id,
                  sourceParentId,
                  targetDriveFolder.id
                );
              } else {
                await copyDriveFileToFolder(
                  accessToken,
                  file.id,
                  targetDriveFolder.id,
                  file.name
                );
              }
            });
            processedIds.push(file.id);
            chunkProcessedIds.push(file.id);
            newlyExportedNames.push(file.name);
          } catch (err: unknown) {
            if (err instanceof AuthExpiredError) {
              authExpiredHit = true;
            }
            failedItems.push({
              id: file.id,
              name: file.name,
              error:
                err instanceof Error
                  ? err.message
                  : isEn
                    ? 'Transfer error'
                    : 'Chyba přenosu',
            });
          } finally {
            done++;
            callbacks.onProgress(done, total);
          }
        })
      );

      if (chunkProcessedIds.length > 0 && transferMode === 'move') {
        callbacks.onChunkProcessed?.(chunkProcessedIds);
      }

      if (authExpiredHit) {
        callbacks.onAuthExpired?.();
        break;
      }
    }

    if (newlyExportedNames.length > 0) {
      saveExportedNamesHistory(
        folder.id,
        `${destinationMode}:${targetDisplayLabel}`,
        newlyExportedNames
      );
    }
  }

  const count = processedIds.length;
  const noun = formatFileNoun(count, lang);
  const summaryMessage =
    count > 0
      ? transferMode === 'move'
        ? isEn
          ? `Moved ${formatCount(count, lang)} ${noun} to "${targetDisplayLabel}".`
          : `Přesunuto do „${targetDisplayLabel}“: ${formatCount(count, lang)} ${noun}.`
        : isEn
          ? `Copied ${formatCount(count, lang)} ${noun} to "${targetDisplayLabel}".`
          : `Zkopírováno do „${targetDisplayLabel}“: ${formatCount(count, lang)} ${noun}.`
      : isEn
        ? 'No new files were transferred.'
        : 'Žádné nové soubory nebyly přeneseny.';

  return {
    processedIds,
    skippedCount: skippedExistingCount + skippedRuntimeCount,
    failedItems,
    summaryMessage,
  };
}

export async function runBackgroundGooglePhotosJob(
  params: BackgroundGooglePhotosJobParams,
  callbacks: BackgroundTaskCallbacks
): Promise<BackgroundJobOutcome> {
  const {
    folder,
    files,
    driveAccessToken,
    targetMode,
    newAlbumTitle,
    existingAlbumId,
    existingAlbumTitle,
    convertRawToJpg,
    targetDisplayLabel,
    skippedExistingCount,
    lang,
  } = params;

  const isEn = lang === 'en';
  const total = files.length;
  let currentPhotosToken = params.photosAccessToken;
  const processedIds: string[] = [];
  const newlyExportedNames: string[] = [];
  const failedItems: BackgroundTaskFailedItem[] = [];
  const historyKey = `google-photos:${targetDisplayLabel}`;
  let done = 0;

  callbacks.onProgress(0, total);

  const refreshPhotosTokenOnce = async (): Promise<string | null> => {
    try {
      const refreshed = await connectGooglePhotos({
        interactive: false,
        invalidateToken: currentPhotosToken,
      });
      if (refreshed?.accessToken) {
        currentPhotosToken = refreshed.accessToken;
        return refreshed.accessToken;
      }
    } catch {
      // Ignore silent refresh error
    }
    clearGooglePhotosSession();
    return null;
  };

  let targetAlbumId: string | null = null;
  let targetAlbumDisplay = isEn
    ? 'Google Photos library'
    : 'knihovny Google Fotek';

  if (targetMode === 'new-album') {
    const albumTitle =
      newAlbumTitle.trim() || folder?.name?.trim() || 'Selectra';
    try {
      const created = await createGooglePhotosAlbum(
        currentPhotosToken,
        albumTitle
      );
      targetAlbumId = created.id;
      targetAlbumDisplay = isEn
        ? `album "${created.title}"`
        : `alba „${created.title}“`;
    } catch (err: unknown) {
      if (err instanceof GooglePhotosApiError && err.isAuthError) {
        const refreshed = await refreshPhotosTokenOnce();
        if (!refreshed) throw err;
        const created = await createGooglePhotosAlbum(refreshed, albumTitle);
        targetAlbumId = created.id;
        targetAlbumDisplay = isEn
          ? `album "${created.title}"`
          : `alba „${created.title}“`;
      } else {
        throw err;
      }
    }
  } else if (targetMode === 'existing-album') {
    targetAlbumId = existingAlbumId;
    targetAlbumDisplay = existingAlbumTitle
      ? isEn
        ? `album "${existingAlbumTitle}"`
        : `alba „${existingAlbumTitle}“`
      : isEn
        ? 'selected album'
        : 'vybraného alba';
  }

  const pendingCommit: UploadedPhotoBatchItem[] = [];
  const flushCommitBatch = async () => {
    if (pendingCommit.length === 0) return;
    const batchToCommit = pendingCommit.splice(0, pendingCommit.length);
    try {
      const res = await commitUploadedPhotosToGooglePhotos({
        photosAccessToken: currentPhotosToken,
        items: batchToCommit,
        albumId: targetAlbumId,
      });
      processedIds.push(...res.succeededIds);
      newlyExportedNames.push(...res.succeededNames);
      for (const fl of res.failed) {
        failedItems.push({
          id: fl.file.id,
          name: fl.file.name,
          error: fl.error,
        });
      }
    } catch (commitErr: unknown) {
      if (commitErr instanceof GooglePhotosApiError && commitErr.isAuthError) {
        const refreshed = await refreshPhotosTokenOnce();
        if (refreshed) {
          const res = await commitUploadedPhotosToGooglePhotos({
            photosAccessToken: refreshed,
            items: batchToCommit,
            albumId: targetAlbumId,
          });
          processedIds.push(...res.succeededIds);
          newlyExportedNames.push(...res.succeededNames);
          for (const fl of res.failed) {
            failedItems.push({
              id: fl.file.id,
              name: fl.file.name,
              error: fl.error,
            });
          }
          return;
        }
      }
      const msg =
        commitErr instanceof Error
          ? commitErr.message
          : isEn
            ? 'Failed to save uploaded photos to Google Photos.'
            : 'Nepodařilo se uložit nahrané fotky do Google Fotek.';
      for (const item of batchToCommit) {
        failedItems.push({
          id: item.file.id,
          name: item.file.name,
          error: msg,
        });
      }
    }
  };

  let fatalApiDisabledError: string | null = null;

  for (let i = 0; i < files.length; i += PHOTOS_UPLOAD_CONCURRENCY) {
    if (fatalApiDisabledError) break;
    const batch = files.slice(i, i + PHOTOS_UPLOAD_CONCURRENCY);
    await Promise.all(
      batch.map(async (file) => {
        if (fatalApiDisabledError) return;
        try {
          const uploaded = await uploadSinglePhotoBytesToGooglePhotos({
            file,
            photosAccessToken: currentPhotosToken,
            driveAccessToken,
            convertRawToJpg,
          });
          pendingCommit.push({
            file,
            uploadToken: uploaded.uploadToken,
            uploadedFileName: uploaded.uploadedFileName,
          });
        } catch (err: unknown) {
          if (err instanceof GooglePhotosApiError && err.isApiDisabledError) {
            fatalApiDisabledError = err.message;
            failedItems.push({
              id: file.id,
              name: file.name,
              error: err.message,
            });
          } else if (err instanceof GooglePhotosApiError && err.isAuthError) {
            const refreshed = await refreshPhotosTokenOnce();
            if (refreshed) {
              try {
                const retry = await uploadSinglePhotoBytesToGooglePhotos({
                  file,
                  photosAccessToken: refreshed,
                  driveAccessToken,
                  convertRawToJpg,
                });
                pendingCommit.push({
                  file,
                  uploadToken: retry.uploadToken,
                  uploadedFileName: retry.uploadedFileName,
                });
              } catch (retryErr: unknown) {
                failedItems.push({
                  id: file.id,
                  name: file.name,
                  error:
                    retryErr instanceof Error
                      ? retryErr.message
                      : isEn
                        ? 'Upload error'
                        : 'Chyba nahrávání',
                });
              }
            } else {
              failedItems.push({
                id: file.id,
                name: file.name,
                error: err.message,
              });
            }
          } else {
            failedItems.push({
              id: file.id,
              name: file.name,
              error:
                err instanceof Error
                  ? err.message
                  : isEn
                    ? 'Upload error'
                    : 'Chyba nahrávání',
            });
          }
        } finally {
          done++;
          callbacks.onProgress(done, total);
        }
      })
    );

    if (pendingCommit.length >= 20) {
      await flushCommitBatch();
      if (newlyExportedNames.length > 0) {
        saveExportedNamesHistory(folder?.id, historyKey, newlyExportedNames);
      }
    }
  }

  await flushCommitBatch();

  if (newlyExportedNames.length > 0) {
    saveExportedNamesHistory(folder?.id, historyKey, newlyExportedNames);
  }

  const count = processedIds.length;
  const noun = formatFileNoun(count, lang);
  const summaryMessage =
    count > 0
      ? isEn
        ? `Uploaded ${formatCount(count, lang)} ${noun} to Google Photos (${targetAlbumDisplay}).`
        : `Nahráno do Google Fotek (${targetAlbumDisplay}): ${formatCount(count, lang)} ${noun}.`
      : fatalApiDisabledError
        ? fatalApiDisabledError
        : isEn
          ? 'No photos were uploaded to Google Photos.'
          : 'Žádné fotky nebyly nahrány do Google Fotek.';

  return {
    processedIds,
    skippedCount: skippedExistingCount,
    failedItems,
    summaryMessage,
  };
}
