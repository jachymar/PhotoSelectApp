import React, { useCallback, useState } from 'react';
import { Folder, HardDrive, Images, LayoutGrid } from 'lucide-react';
import {
  FolderResumeTarget,
  PersistedFolderSummary,
  WorkflowMode,
} from '../lib/cullPersistence';
import { LocalStreamStarter, hasAndroidNativeBridge } from '../lib/localMedia';
import { LocalFolderExplorer } from './LocalFolderExplorer';
import { LocalGalleryView } from './LocalGalleryView';
import { useI18n } from '../lib/i18n';

type LocalStorageViewMode = 'albums' | 'all-photos' | 'folders';

const LOCAL_VIEW_MODE_STORAGE_KEY = 'selectra_local_view_mode_v1';

function readInitialViewMode(isNative: boolean): LocalStorageViewMode {
  if (!isNative) return 'folders';
  try {
    const saved = window.localStorage.getItem(LOCAL_VIEW_MODE_STORAGE_KEY);
    if (saved === 'albums' || saved === 'all-photos' || saved === 'folders') {
      return saved;
    }
  } catch {
    // Ignore storage read errors
  }
  return 'albums';
}

interface PhoneStorageHubProps {
  localSummaries: Record<string, PersistedFolderSummary>;
  onStartLocalStream: (
    starter: LocalStreamStarter,
    mode: WorkflowMode,
    explicitTarget?: FolderResumeTarget
  ) => void;
  onFolderOpened?: () => void;
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
}

export const PhoneStorageHub: React.FC<PhoneStorageHubProps> = ({
  localSummaries,
  onStartLocalStream,
  onFolderOpened,
  onRegisterBackHandler,
}) => {
  const { t } = useI18n();
  const isNative = hasAndroidNativeBridge();

  const [viewMode, setViewMode] = useState<LocalStorageViewMode>(() =>
    readInitialViewMode(isNative)
  );
  const [isChildDrilledIn, setIsChildDrilledIn] = useState(false);
  const [folderJumpTarget, setFolderJumpTarget] = useState<{
    path?: string;
    rootId?: string;
  } | null>(null);

  const handleChangeViewMode = useCallback((next: LocalStorageViewMode) => {
    setViewMode(next);
    setIsChildDrilledIn(false);
    try {
      window.localStorage.setItem(LOCAL_VIEW_MODE_STORAGE_KEY, next);
    } catch {
      // Ignore storage write errors
    }
  }, []);

  const handleOpenInFoldersTab = useCallback(
    (options: { path?: string; rootId?: string }) => {
      setFolderJumpTarget(options);
      handleChangeViewMode('folders');
    },
    [handleChangeViewMode]
  );

  const handleInitialTargetConsumed = useCallback(() => {
    setFolderJumpTarget(null);
  }, []);

  return (
    <main className="mx-auto max-w-6xl px-3 sm:px-6 lg:px-8 pt-2.5 sm:pt-5 pb-20 md:pb-12 space-y-3 sm:space-y-4 px-safe">
      {/* Top Header (hidden on phones when drilled into an album or subfolder) */}
      <div
        className={`${
          isChildDrilledIn ? 'hidden md:block ' : ''
        }pb-2.5 sm:pb-4 border-b border-zinc-800/80 space-y-2.5 sm:space-y-3.5`}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-lg sm:text-3xl font-bold tracking-tight text-zinc-50 [text-wrap:balance]">
              {t('Lokální úložiště', 'Local Storage')}
            </h1>
            <p className="hidden sm:block mt-1 text-sm text-zinc-400">
              {isNative
                ? t(
                    'Galerie alb, všechny fotky na jedné časové ose i přímé složky úložiště, SD karet a USB.',
                    'Gallery albums, all photos timeline, and direct device, SD card, and USB folders.'
                  )
                : t(
                    'Vestavěný průzkumník úložiště zařízení, SD karet i USB disků.',
                    'Built-in explorer for device storage, SD cards, and USB drives.'
                  )}
            </p>
          </div>
          <div className="hidden sm:flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-400">
            <HardDrive className="w-5 h-5" aria-hidden="true" />
          </div>
        </div>

        {/* 3-Tab Gallery / Timeline / Folders Switcher */}
        {isNative && (
          <div
            role="tablist"
            aria-label={t(
              'Režim zobrazení lokálního úložiště',
              'Local storage view mode'
            )}
            className="grid grid-cols-3 gap-1 p-1 rounded-xl border border-zinc-800 bg-[#141417] w-full sm:w-auto sm:inline-grid"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'albums'}
              onClick={() => handleChangeViewMode('albums')}
              className={`min-h-[38px] px-2.5 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                viewMode === 'albums'
                  ? 'bg-amber-500/15 text-amber-200 border border-amber-500/45'
                  : 'text-zinc-400 hover:text-zinc-100 border border-transparent'
              }`}
            >
              <LayoutGrid className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{t('Alba', 'Albums')}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'all-photos'}
              onClick={() => handleChangeViewMode('all-photos')}
              className={`min-h-[38px] px-2.5 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                viewMode === 'all-photos'
                  ? 'bg-amber-500/15 text-amber-200 border border-amber-500/45'
                  : 'text-zinc-400 hover:text-zinc-100 border border-transparent'
              }`}
            >
              <Images className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="sm:hidden">{t('Vše', 'All')}</span>
              <span className="hidden sm:inline">
                {t('Všechny fotky', 'All Photos')}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'folders'}
              onClick={() => handleChangeViewMode('folders')}
              className={`min-h-[38px] px-2.5 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                viewMode === 'folders'
                  ? 'bg-amber-500/15 text-amber-200 border border-amber-500/45'
                  : 'text-zinc-400 hover:text-zinc-100 border border-transparent'
              }`}
            >
              <Folder className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{t('Složky', 'Folders')}</span>
            </button>
          </div>
        )}
      </div>

      {isNative && (viewMode === 'albums' || viewMode === 'all-photos') ? (
        <LocalGalleryView
          mode={viewMode}
          localSummaries={localSummaries}
          onStartLocalStream={onStartLocalStream}
          onFolderOpened={onFolderOpened}
          onRegisterBackHandler={onRegisterBackHandler}
          onOpenInFoldersTab={handleOpenInFoldersTab}
          onDrillStateChange={setIsChildDrilledIn}
        />
      ) : (
        <LocalFolderExplorer
          localSummaries={localSummaries}
          initialDirectoryPath={folderJumpTarget?.path ?? null}
          initialRootId={folderJumpTarget?.rootId ?? null}
          onInitialTargetConsumed={handleInitialTargetConsumed}
          onStartLocalStream={onStartLocalStream}
          onFolderOpened={onFolderOpened}
          onRegisterBackHandler={onRegisterBackHandler}
          onDrillStateChange={setIsChildDrilledIn}
        />
      )}
    </main>
  );
};
