import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  Folder,
  HardDrive,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { DriveFolder, resolveDriveFolderPath } from '../lib/driveApi';
import {
  FolderResumeTarget,
  PersistedFolderSummary,
  WorkflowMode,
} from '../lib/cullPersistence';
import {
  LocalStreamStarter,
  NativePersistedFolderInfo,
  hasAndroidNativeBridge,
  streamAndroidNativePickResult,
} from '../lib/localMedia';
import { FolderWorkflowActivity } from '../lib/localPersistence';
import { resolveMeaningfulFolderPath } from '../lib/folderPath';
import { triggerHaptic } from '../lib/haptics';
import { useI18n } from '../lib/i18n';

interface InProgressWorkflowHubProps {
  mode: WorkflowMode;
  activeFolder: DriveFolder | null;
  activePhotosCount: number;
  pickedCount: number;
  trashCount: number;
  hasDriveToken: boolean;
  accessToken?: string | null;
  localFolderSummaries: Record<string, PersistedFolderSummary>;
  driveFolderSummaries: Record<string, PersistedFolderSummary>;
  cachedFolderPaths?: Record<string, string>;
  workflowActivities: Record<string, FolderWorkflowActivity>;
  onFolderPathResolved?: (folderId: string, folderPath: string) => void;
  onResumeActiveFolder: (mode: WorkflowMode) => void;
  onSelectDriveFolder: (
    folder: DriveFolder,
    mode: WorkflowMode,
    explicitTarget?: FolderResumeTarget
  ) => void;
  onStartLocalStream: (
    starter: LocalStreamStarter,
    mode: WorkflowMode,
    explicitTarget?: FolderResumeTarget
  ) => void;
  onOpenFinishSelection: () => void;
  onOpenFinishTrash: () => void;
  onRemoveInProgressFolder: (params: {
    folderId: string;
    folderName: string;
    source: 'local' | 'drive';
    mode: WorkflowMode;
    hasOtherModeProgress: boolean;
  }) => Promise<void>;
  onNavigatePhone: () => void;
  onNavigateDrive: () => void;
}

interface WorkflowFolderItem {
  folderId: string;
  folderName: string;
  folderPath?: string;
  source: 'local' | 'drive';
  keepCount: number;
  trashCount: number;
  lastShotName?: string;
  updatedAtMs: number;
  sortTs: number;
  hasOtherModeProgress: boolean;
  nativeFolder?: NativePersistedFolderInfo;
}

export const InProgressWorkflowHub: React.FC<InProgressWorkflowHubProps> = ({
  mode,
  activeFolder,
  activePhotosCount,
  pickedCount,
  trashCount,
  hasDriveToken,
  accessToken = null,
  localFolderSummaries,
  driveFolderSummaries,
  cachedFolderPaths = {},
  workflowActivities,
  onFolderPathResolved,
  onResumeActiveFolder,
  onSelectDriveFolder,
  onStartLocalStream,
  onOpenFinishSelection,
  onOpenFinishTrash,
  onRemoveInProgressFolder,
  onNavigatePhone,
  onNavigateDrive,
}) => {
  const { lang, t, locale, formatNumber, plural } = useI18n();
  const [nativeFolders, setNativeFolders] = useState<
    Record<string, NativePersistedFolderInfo>
  >({});
  const [resolvedDrivePaths, setResolvedDrivePaths] = useState<
    Record<string, string>
  >({});
  const attemptedDrivePathIdsRef = useRef<Set<string>>(new Set());
  const [reopeningId, setReopeningId] = useState<string | null>(null);
  const [reopenNotice, setReopenNotice] = useState<string | null>(null);

  const isDeleteMode = mode === 'delete';

  const refreshNativeFolders = useCallback(async () => {
    if (!window.FrameCullNative?.listPersistedFolders) return;
    try {
      const persistedNative =
        await window.FrameCullNative.listPersistedFolders();
      const map: Record<string, NativePersistedFolderInfo> = {};
      for (const item of persistedNative) {
        if (item?.folderId) {
          map[item.folderId] = item;
        }
      }
      setNativeFolders(map);
    } catch {
      // Ignore native listing errors
    }
  }, []);

  useEffect(() => {
    void refreshNativeFolders();
  }, [
    refreshNativeFolders,
    activeFolder?.id,
    pickedCount,
    trashCount,
    localFolderSummaries,
  ]);

  useEffect(() => {
    setReopenNotice(null);
  }, [mode]);

  const items = useMemo<WorkflowFolderItem[]>(() => {
    const candidates = new Map<
      string,
      {
        folderId: string;
        folderName: string;
        folderPath?: string;
        source: 'local' | 'drive';
        keepCount: number;
        trashCount: number;
        lastShotName?: string;
        updatedAtMs: number;
        hasSavedSummary: boolean;
        nativeFolder?: NativePersistedFolderInfo;
      }
    >();

    // 1. Local summaries + native persisted folders
    const allLocalIds = new Set<string>([
      ...Object.keys(localFolderSummaries),
      ...Object.keys(nativeFolders),
    ]);
    for (const id of allLocalIds) {
      if (
        driveFolderSummaries[id] &&
        !nativeFolders[id] &&
        !id.startsWith('local-') &&
        !id.startsWith('saf-') &&
        !id.startsWith('saf:') &&
        !id.startsWith('fs-') &&
        !id.startsWith('fs:')
      ) {
        continue;
      }
      const summary = localFolderSummaries[id];
      const nativeRec = nativeFolders[id];
      const folderName =
        summary?.folderName ||
        nativeRec?.folderName ||
        t('Lokální složka', 'Local folder');
      const folderPath = resolveMeaningfulFolderPath({
        folderName,
        explicitPath: summary?.folderPath,
        nativePath: nativeRec?.folderPath,
        nativeDocId: nativeRec?.docId,
        nativeTreeUri: nativeRec?.treeUri,
        cachedPath: cachedFolderPaths[id],
        lang,
      });
      const updatedAtMs = Math.max(
        summary?.updatedAtMs || 0,
        nativeRec?.updatedAtMs || 0
      );
      candidates.set(id, {
        folderId: id,
        folderName,
        folderPath,
        source: 'local',
        keepCount: summary?.keepCount || 0,
        trashCount: summary?.trashCount || 0,
        lastShotName: summary?.lastShotName,
        updatedAtMs,
        hasSavedSummary: Boolean(summary),
        nativeFolder: nativeRec,
      });
    }

    // 2. Drive summaries
    for (const [id, driveSum] of Object.entries(driveFolderSummaries)) {
      if (!driveSum) continue;
      const folderName =
        driveSum.folderName ||
        t('Složka na Google Drive', 'Google Drive folder');
      const folderPath = resolveMeaningfulFolderPath({
        folderName,
        explicitPath: driveSum.folderPath || resolvedDrivePaths[id],
        cachedPath: cachedFolderPaths[id],
        lang,
      });
      candidates.set(id, {
        folderId: id,
        folderName,
        folderPath,
        source: 'drive',
        keepCount: driveSum.keepCount || 0,
        trashCount: driveSum.trashCount || 0,
        lastShotName: driveSum.lastShotName,
        updatedAtMs: driveSum.updatedAtMs || 0,
        hasSavedSummary: true,
      });
    }

    // 3. Ensure currently loaded activeFolder is represented with fresh counts
    if (activeFolder) {
      const isLocal = Boolean(
        activeFolder.sourceKind && activeFolder.sourceKind !== 'drive'
      );
      const existing = candidates.get(activeFolder.id);
      const nativeRec = existing?.nativeFolder ?? nativeFolders[activeFolder.id];
      const folderName = activeFolder.name || existing?.folderName || 'Složka';
      const folderPath = resolveMeaningfulFolderPath({
        folderName,
        explicitPath:
          activeFolder.folderPath ||
          existing?.folderPath ||
          resolvedDrivePaths[activeFolder.id],
        nativePath: nativeRec?.folderPath,
        nativeDocId: nativeRec?.docId,
        nativeTreeUri: nativeRec?.treeUri,
        cachedPath: cachedFolderPaths[activeFolder.id],
        lang,
      });
      candidates.set(activeFolder.id, {
        folderId: activeFolder.id,
        folderName,
        folderPath,
        source: isLocal ? 'local' : 'drive',
        keepCount: Math.max(pickedCount, existing?.keepCount || 0),
        trashCount: Math.max(trashCount, existing?.trashCount || 0),
        lastShotName: existing?.lastShotName,
        updatedAtMs: Math.max(existing?.updatedAtMs || 0, Date.now()),
        hasSavedSummary: existing?.hasSavedSummary ?? false,
        nativeFolder: nativeRec,
      });
    }

    const filtered: WorkflowFolderItem[] = [];
    for (const c of candidates.values()) {
      const activity = workflowActivities[c.folderId];
      const hasSelectActivity = Boolean(activity?.select);
      const hasDeleteActivity = Boolean(activity?.delete);
      const hasAnyActivity = hasSelectActivity || hasDeleteActivity;

      const belongsInSelect =
        c.keepCount > 0 ||
        hasSelectActivity ||
        (!hasAnyActivity &&
          c.trashCount === 0 &&
          c.hasSavedSummary &&
          (Boolean(c.lastShotName) || c.updatedAtMs > 0));

      const belongsInDelete = c.trashCount > 0 || hasDeleteActivity;

      const include = isDeleteMode ? belongsInDelete : belongsInSelect;
      if (!include) continue;

      const modeTs = isDeleteMode
        ? activity?.delete || 0
        : activity?.select || 0;
      filtered.push({
        folderId: c.folderId,
        folderName: c.folderName,
        folderPath: c.folderPath,
        source: c.source,
        keepCount: c.keepCount,
        trashCount: c.trashCount,
        lastShotName: c.lastShotName,
        updatedAtMs: c.updatedAtMs,
        sortTs: Math.max(modeTs, c.updatedAtMs || 0),
        hasOtherModeProgress: isDeleteMode ? belongsInSelect : belongsInDelete,
        nativeFolder: c.nativeFolder,
      });
    }

    return filtered.sort((a, b) => b.sortTs - a.sortTs);
  }, [
    localFolderSummaries,
    nativeFolders,
    driveFolderSummaries,
    activeFolder,
    pickedCount,
    trashCount,
    workflowActivities,
    cachedFolderPaths,
    resolvedDrivePaths,
    isDeleteMode,
    lang,
    t,
  ]);

  // Resolve full parent path on-the-fly for legacy Google Drive folders that lack a stored path
  useEffect(() => {
    if (!accessToken) return;
    const missingDriveItems = items.filter(
      (item) =>
        item.source === 'drive' &&
        !item.folderPath &&
        !attemptedDrivePathIdsRef.current.has(item.folderId)
    );
    if (missingDriveItems.length === 0) return;

    const controller = new AbortController();
    let cancelled = false;

    for (const item of missingDriveItems) {
      attemptedDrivePathIdsRef.current.add(item.folderId);
    }

    void (async () => {
      for (const item of missingDriveItems) {
        if (cancelled || controller.signal.aborted) break;
        const resolved = await resolveDriveFolderPath(
          accessToken,
          item.folderId,
          controller.signal
        );
        if (cancelled || controller.signal.aborted || !resolved) continue;
        setResolvedDrivePaths((prev) =>
          prev[item.folderId] === resolved
            ? prev
            : { ...prev, [item.folderId]: resolved }
        );
        onFolderPathResolved?.(item.folderId, resolved);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [accessToken, items, onFolderPathResolved]);

  const handleOpenItem = async (item: WorkflowFolderItem) => {
    if (reopeningId) return;
    setReopenNotice(null);
    triggerHaptic('selection');

    if (
      activeFolder &&
      activeFolder.id === item.folderId &&
      activePhotosCount > 0
    ) {
      onResumeActiveFolder(mode);
      return;
    }

    if (item.source === 'drive') {
      if (!hasDriveToken) {
        onNavigateDrive();
        return;
      }
      onSelectDriveFolder(
        {
          id: item.folderId,
          name: item.folderName,
          folderPath: item.folderPath,
          sourceKind: 'drive',
        },
        mode
      );
      return;
    }

    if (
      hasAndroidNativeBridge() &&
      window.FrameCullNative?.openPersistedDirectoryTree &&
      (item.nativeFolder ||
        item.folderId.startsWith('fs-') ||
        item.folderId.startsWith('fs:') ||
        item.folderId.startsWith('saf-') ||
        item.folderId.startsWith('saf:') ||
        item.folderId.startsWith('shared-') ||
        item.folderId === 'gallery-all')
    ) {
      setReopeningId(item.folderId);
      try {
        const res = await window.FrameCullNative.openPersistedDirectoryTree(
          item.folderId
        );
        if (res) {
          if (!res.folderPath && item.folderPath) {
            res.folderPath = item.folderPath;
          }
          onStartLocalStream(
            {
              folderName: res.folderName || item.folderName,
              launch: (onBatch, signal) =>
                streamAndroidNativePickResult(res, onBatch, signal),
            },
            mode
          );
          return;
        }
      } catch {
        // Fall through to helpful notice below
      } finally {
        setReopeningId(null);
      }
    }

    setReopenNotice(
      t(
        `Složku „${item.folderName}“ otevřete znovu v kartě Úložiště — uložený postup i označené fotky se automaticky obnoví.`,
        `Re-open "${item.folderName}" from the Storage tab — your saved progress and marks will be restored automatically.`
      )
    );
  };

  const handleRemoveItem = async (
    e: React.MouseEvent,
    item: WorkflowFolderItem
  ) => {
    e.stopPropagation();
    await onRemoveInProgressFolder({
      folderId: item.folderId,
      folderName: item.folderName,
      source: item.source,
      mode,
      hasOtherModeProgress: item.hasOtherModeProgress,
    });
    await refreshNativeFolders();
  };

  const formatShortDate = (ms: number) => {
    if (!ms) return '';
    try {
      return new Date(ms).toLocaleDateString(locale, {
        day: 'numeric',
        month: 'short',
      });
    } catch {
      return '';
    }
  };

  return (
    <main className="mx-auto max-w-6xl px-3 sm:px-6 lg:px-8 pt-3.5 sm:pt-5 pb-24 md:pb-12 space-y-4 sm:space-y-6">
      {/* Page Header */}
      <div className="pb-3.5 sm:pb-5 border-b border-zinc-800/80 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-xl sm:text-3xl font-bold tracking-tight text-zinc-50 [text-wrap:balance]">
            {isDeleteMode
              ? t('Rozpracované mazání', 'In-Progress Deletion')
              : t('Rozpracovaný výběr', 'In-Progress Selection')}
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            {isDeleteMode
              ? t(
                  'Složky z lokálního úložiště i Google Drive, ve kterých máte rozpracované mazání.',
                  'Folders from local storage and Google Drive where you have deletion in progress.'
                )
              : t(
                  'Složky z lokálního úložiště i Google Drive, ve kterých máte rozpracovaný výběr.',
                  'Folders from local storage and Google Drive where you have selection in progress.'
                )}
          </p>
        </div>

        <div
          className={`hidden sm:flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
            isDeleteMode
              ? 'bg-rose-500/10 text-rose-400'
              : 'bg-amber-500/10 text-amber-400'
          }`}
        >
          {isDeleteMode ? (
            <Trash2 className="w-5 h-5" aria-hidden="true" />
          ) : (
            <Star className="w-5 h-5 fill-current" aria-hidden="true" />
          )}
        </div>
      </div>

      {reopenNotice && (
        <p
          role="status"
          className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 leading-relaxed"
        >
          {reopenNotice}
        </p>
      )}

      {/* In-progress Folders List */}
      <section
        aria-label={
          isDeleteMode
            ? t('Rozpracované složky k mazání', 'In-progress deletion folders')
            : t('Rozpracované složky k výběru', 'In-progress selection folders')
        }
        className="space-y-3"
      >
        <div className="flex items-baseline justify-between px-0.5 gap-2">
          <h2 className="font-display text-base sm:text-lg font-semibold text-zinc-100">
            {t('Rozpracované složky', 'In-Progress Folders')}
          </h2>
          {items.length > 0 && (
            <span className="text-xs text-zinc-500 tabular-nums shrink-0">
              {formatNumber(items.length)}{' '}
              {plural(
                items.length,
                ['složka', 'složky', 'složek'],
                ['folder', 'folders']
              )}
            </span>
          )}
        </div>

        {items.length === 0 ? (
          <div className="rounded-2xl border border-zinc-800 bg-[#141417] p-4 sm:p-8 space-y-4 sm:space-y-5">
            <div className="space-y-1.5 max-w-xl">
              <p className="font-display text-base sm:text-lg font-semibold text-zinc-100">
                {isDeleteMode
                  ? t(
                      'Zatím nemáte žádné rozpracované mazání',
                      'No folders in progress for deletion yet'
                    )
                  : t(
                      'Zatím nemáte žádný rozpracovaný výběr',
                      'No folders in progress for selection yet'
                    )}
              </p>
              <p className="text-sm text-zinc-400 leading-relaxed">
                {isDeleteMode
                  ? t(
                      'Vyberte složku v Lokálním úložišti nebo na Google Drive a spusťte Mazání. Jakmile složku otevřete, zobrazí se zde pro rychlé pokračování.',
                      'Open any folder from Local Storage or Google Drive in Delete mode. It will appear here so you can resume anytime.'
                    )
                  : t(
                      'Vyberte složku v Lokálním úložišti nebo na Google Drive a spusťte Výběr (nebo klepněte na konkrétní fotku). Rozpracovaná složka se pak zobrazí zde.',
                      'Open any folder from Local Storage or Google Drive in Select mode (or tap a specific photo). Your in-progress folder will appear here.'
                    )}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5">
              <button
                type="button"
                onClick={onNavigatePhone}
                className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl bg-amber-500 text-zinc-950 hover:bg-amber-400 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer"
              >
                <HardDrive className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{t('Lokální úložiště', 'Local Storage')}</span>
              </button>
              <button
                type="button"
                onClick={onNavigateDrive}
                className="w-full sm:w-auto min-h-[44px] px-4 py-2 rounded-xl border border-zinc-700 bg-[#09090B] text-zinc-100 hover:border-zinc-500 hover:bg-zinc-900 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Cloud
                  className="w-4 h-4 text-sky-300 shrink-0"
                  aria-hidden="true"
                />
                <span>Google Drive</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-zinc-800 bg-[#141417] overflow-hidden">
            <ul className="divide-y divide-zinc-800/80">
              {items.map((item) => {
                const isReopening = reopeningId === item.folderId;
                const isCurrentlyActive =
                  activeFolder?.id === item.folderId && activePhotosCount > 0;
                const isDriveItem = item.source === 'drive';

                const metaParts: string[] = [
                  isDriveItem
                    ? 'Google Drive'
                    : t('Lokální úložiště', 'Local Storage'),
                ];
                if (isCurrentlyActive) {
                  metaParts.push(t('Načteno', 'Loaded'));
                }
                if (isDeleteMode) {
                  if (item.trashCount > 0) {
                    metaParts.push(
                      `${t('Ke smazání', 'To delete')} ${formatNumber(item.trashCount)}`
                    );
                  } else {
                    metaParts.push(
                      t('Připraveno k pokračování', 'Ready to resume')
                    );
                  }
                } else {
                  if (item.keepCount > 0) {
                    metaParts.push(
                      `${t('Vybráno', 'Picked')} ★ ${formatNumber(item.keepCount)}`
                    );
                  } else {
                    metaParts.push(
                      t('Připraveno k pokračování', 'Ready to resume')
                    );
                  }
                }
                if (item.lastShotName) {
                  metaParts.push(item.lastShotName);
                } else if (item.sortTs) {
                  const formattedDate = formatShortDate(item.sortTs);
                  if (formattedDate) metaParts.push(formattedDate);
                }

                return (
                  <li
                    key={`${item.source}:${item.folderId}`}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 px-3 sm:px-4 py-3 sm:py-3.5 hover:bg-zinc-800/35 transition-colors"
                  >
                    <button
                      type="button"
                      disabled={isReopening}
                      onClick={() => void handleOpenItem(item)}
                      className="flex items-start gap-3 sm:gap-3.5 min-w-0 flex-1 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-500 rounded-lg disabled:opacity-60"
                    >
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl mt-0.5 ${
                          isDriveItem
                            ? 'bg-sky-500/10 text-sky-300'
                            : 'bg-zinc-800/90 text-zinc-200'
                        }`}
                      >
                        {isDriveItem ? (
                          <Cloud className="w-5 h-5" aria-hidden="true" />
                        ) : (
                          <Folder className="w-5 h-5" aria-hidden="true" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-zinc-100 break-words sm:truncate">
                          {item.folderName}
                        </p>
                        {item.folderPath && (
                          <p
                            title={item.folderPath}
                            className="text-xs text-zinc-400 leading-snug break-words mt-0.5"
                          >
                            {item.folderPath}
                          </p>
                        )}
                        <p
                          className={`tabular-nums leading-snug sm:truncate ${
                            item.folderPath
                              ? 'text-[11px] text-zinc-500 mt-1'
                              : 'text-xs text-zinc-400 mt-0.5'
                          }`}
                        >
                          {metaParts.join(' · ')}
                        </p>
                      </div>
                    </button>

                    <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto sm:self-auto shrink-0">
                      {!isDeleteMode && isCurrentlyActive && pickedCount > 0 && (
                        <button
                          type="button"
                          onClick={onOpenFinishSelection}
                          className="flex-1 sm:flex-none min-h-[42px] sm:min-h-[40px] px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20 text-xs font-semibold inline-flex items-center justify-center transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums"
                        >
                          {t(
                            `Uložit výběr (${pickedCount})`,
                            `Save picks (${pickedCount})`
                          )}
                        </button>
                      )}

                      {isDeleteMode && isCurrentlyActive && trashCount > 0 && (
                        <button
                          type="button"
                          onClick={onOpenFinishTrash}
                          className="flex-1 sm:flex-none min-h-[42px] sm:min-h-[40px] px-3 py-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20 text-xs font-semibold inline-flex items-center justify-center transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums"
                        >
                          {t(
                            `Dokončit mazání (${trashCount})`,
                            `Finish deleting (${trashCount})`
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleOpenItem(item)}
                        disabled={isReopening}
                        className={`flex-1 sm:flex-none min-h-[42px] sm:min-h-[40px] px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                          isDeleteMode
                            ? 'bg-rose-500 text-white hover:bg-rose-400'
                            : 'bg-amber-500 text-zinc-950 hover:bg-amber-400'
                        }`}
                      >
                        {isDeleteMode ? (
                          <Trash2
                            className="w-3.5 h-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        ) : (
                          <Star
                            className="w-3.5 h-3.5 fill-current shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span>
                          {isReopening
                            ? t('Otevírám…', 'Opening…')
                            : t('Pokračovat', 'Resume')}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => void handleRemoveItem(e, item)}
                        aria-label={t(
                          `Odebrat složku ${item.folderName} z rozpracovaných`,
                          `Remove ${item.folderName} from in-progress`
                        )}
                        title={t('Odebrat z rozpracovaných', 'Remove from list')}
                        className="min-h-[42px] min-w-[42px] sm:min-h-[40px] sm:min-w-[40px] inline-flex items-center justify-center rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800/70 transition-colors shrink-0 cursor-pointer"
                      >
                        <X className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      {/* Quick Jump to Open Another Folder */}
      {items.length > 0 && (
        <section
          aria-label={t('Otevřít další složku', 'Open another folder')}
          className="rounded-2xl border border-zinc-800/80 bg-[#141417]/60 px-3 sm:px-4 py-3 sm:py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3"
        >
          <p className="text-xs text-zinc-400">
            {t(
              'Chcete začít pracovat na nové složce?',
              'Want to start working on a new folder?'
            )}
          </p>
          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto shrink-0">
            <button
              type="button"
              onClick={onNavigatePhone}
              className="w-full sm:w-auto min-h-[42px] sm:min-h-[40px] px-3.5 py-1.5 rounded-xl border border-zinc-700 bg-[#09090B] text-zinc-200 hover:border-zinc-500 hover:text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <HardDrive
                className="w-3.5 h-3.5 text-amber-400 shrink-0"
                aria-hidden="true"
              />
              <span>{t('Lokální úložiště', 'Local Storage')}</span>
            </button>
            <button
              type="button"
              onClick={onNavigateDrive}
              className="w-full sm:w-auto min-h-[42px] sm:min-h-[40px] px-3.5 py-1.5 rounded-xl border border-zinc-700 bg-[#09090B] text-zinc-200 hover:border-zinc-500 hover:text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Cloud
                className="w-3.5 h-3.5 text-sky-300 shrink-0"
                aria-hidden="true"
              />
              <span>Google Drive</span>
            </button>
          </div>
        </section>
      )}
    </main>
  );
};
