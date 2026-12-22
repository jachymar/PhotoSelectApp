import React, {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowLeft,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Images,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  Usb,
  X,
} from 'lucide-react';
import { getFileStem } from '../lib/driveApi';
import {
  FolderResumeTarget,
  PersistedFolderSummary,
  WorkflowMode,
} from '../lib/cullPersistence';
import {
  GalleryAlbumInfo,
  GalleryMonthBucket,
  GalleryPhotoItem,
  LocalStorageRoot,
  LocalStreamStarter,
  hasAndroidNativeBridge,
  streamAndroidNativePickResult,
} from '../lib/localMedia';
import {
  formatMonthChipLabel,
  getLocalizedAlbumName,
  groupGalleryPhotosByDay,
} from '../lib/galleryUtils';
import { triggerHaptic } from '../lib/haptics';
import { useI18n } from '../lib/i18n';

interface LocalGalleryViewProps {
  mode: 'albums' | 'all-photos';
  localSummaries: Record<string, PersistedFolderSummary>;
  onStartLocalStream: (
    starter: LocalStreamStarter,
    mode: WorkflowMode,
    explicitTarget?: FolderResumeTarget
  ) => void;
  onFolderOpened?: () => void;
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
  onOpenInFoldersTab: (options: { path?: string; rootId?: string }) => void;
  onDrillStateChange?: (drilledIn: boolean) => void;
}

const PHOTOS_PAGE_SIZE = 120;
const THUMB_CONCURRENCY = 4;

interface GalleryThumbTarget {
  id: string;
  uri: string;
  isRaw: boolean;
}

interface GalleryPhotoTileProps {
  photo: GalleryPhotoItem;
  thumb?: string;
  failed?: boolean;
  albumBadgeLabel?: string;
  isOpening: boolean;
  disabled: boolean;
  onSelect: (photo: GalleryPhotoItem) => void;
}

const GalleryPhotoTile = React.memo<GalleryPhotoTileProps>(
  ({
    photo,
    thumb,
    failed,
    albumBadgeLabel,
    isOpening,
    disabled,
    onSelect,
  }) => {
    const ext = photo.fileExtension ? photo.fileExtension.toUpperCase() : 'IMG';
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => onSelect(photo)}
        aria-label={
          albumBadgeLabel ? `${photo.name} (${albumBadgeLabel})` : photo.name
        }
        className="group relative aspect-square rounded-lg sm:rounded-xl overflow-hidden bg-[#09090B] border border-zinc-800/75 hover:border-amber-500/75 active:scale-[0.97] transition-all text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-wait [content-visibility:auto] [contain-intrinsic-size:120px_120px]"
      >
        {thumb ? (
          <img
            src={thumb}
            alt={photo.name}
            loading="lazy"
            decoding="async"
            draggable={false}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-1 bg-zinc-900/85">
            <ImageIcon
              className={`w-5 h-5 ${
                failed ? 'text-zinc-500' : 'text-zinc-600 animate-pulse'
              }`}
              aria-hidden="true"
            />
            <span className="font-mono text-[10px] font-medium text-zinc-400">
              {ext}
            </span>
          </div>
        )}

        {photo.isRaw && (
          <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/70 backdrop-blur-[2px] border border-amber-400/35 font-mono text-[9px] font-semibold text-amber-300 leading-none pointer-events-none">
            {ext}
          </span>
        )}

        {albumBadgeLabel && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-1.5 pt-4 pb-1 pointer-events-none">
            <span className="block truncate text-[10px] font-medium text-zinc-100/95 leading-tight">
              {albumBadgeLabel}
            </span>
          </div>
        )}

        {isOpening && (
          <div className="absolute inset-0 bg-black/55 backdrop-blur-[1px] flex items-center justify-center">
            <Loader2
              className="w-5 h-5 text-amber-400 animate-spin"
              aria-hidden="true"
            />
          </div>
        )}
      </button>
    );
  }
);
GalleryPhotoTile.displayName = 'GalleryPhotoTile';

export const LocalGalleryView: React.FC<LocalGalleryViewProps> = ({
  mode,
  localSummaries,
  onStartLocalStream,
  onFolderOpened,
  onRegisterBackHandler,
  onOpenInFoldersTab,
  onDrillStateChange,
}) => {
  const { lang, t, formatNumber, plural } = useI18n();
  const isNative = hasAndroidNativeBridge();

  const [hasAllFilesAccess, setHasAllFilesAccess] = useState<boolean>(true);
  const [albums, setAlbums] = useState<GalleryAlbumInfo[]>([]);
  const [totalGalleryPhotos, setTotalGalleryPhotos] = useState(0);
  const [safRoots, setSafRoots] = useState<LocalStorageRoot[]>([]);
  const [loadingAlbums, setLoadingAlbums] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [requestingPermission, setRequestingPermission] = useState(false);
  const [attachingSaf, setAttachingSaf] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [albumSearch, setAlbumSearch] = useState('');
  const [openedAlbum, setOpenedAlbum] = useState<GalleryAlbumInfo | null>(null);
  const [tapMode, setTapMode] = useState<WorkflowMode>('select');

  const [photos, setPhotos] = useState<GalleryPhotoItem[]>([]);
  const [months, setMonths] = useState<GalleryMonthBucket[]>([]);
  const [activeMonthKey, setActiveMonthKey] = useState<string>('');
  const [totalCount, setTotalCount] = useState(0);
  const [filteredCount, setFilteredCount] = useState(0);
  const [nextOffset, setNextOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [loadingMorePhotos, setLoadingMorePhotos] = useState(false);

  const [openingId, setOpeningId] = useState<string | null>(null);
  const [openingPhotoId, setOpeningPhotoId] = useState<string | null>(null);

  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const [failedThumbs, setFailedThumbs] = useState<Record<string, boolean>>({});

  const albumsScrollYRef = useRef(0);
  const photosLoadSeqRef = useRef(0);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);

  // Persistent thumbnail worker pipeline across view/album switches
  const unmountedRef = useRef(false);
  const thumbCacheRef = useRef<Record<string, string>>({});
  const failedCacheRef = useRef<Record<string, boolean>>({});
  const inFlightIdsRef = useRef<Set<string>>(new Set());
  const queuedIdsRef = useRef<Set<string>>(new Set());
  const thumbQueueRef = useRef<GalleryThumbTarget[]>([]);
  const activeWorkersRef = useRef(0);
  const pendingThumbsRef = useRef<Record<string, string>>({});
  const pendingFailedRef = useRef<Record<string, boolean>>({});
  const flushTimerRef = useRef<number | null>(null);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
    };
  }, []);

  const scheduleThumbFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return;
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      if (unmountedRef.current) return;
      const tBatch = pendingThumbsRef.current;
      const fBatch = pendingFailedRef.current;
      const hasT = Object.keys(tBatch).length > 0;
      const hasF = Object.keys(fBatch).length > 0;
      if (hasT) pendingThumbsRef.current = {};
      if (hasF) pendingFailedRef.current = {};
      if (hasT || hasF) {
        startTransition(() => {
          if (hasT) setThumbUrls((prev) => ({ ...prev, ...tBatch }));
          if (hasF) setFailedThumbs((prev) => ({ ...prev, ...fBatch }));
        });
      }
    }, 50);
  }, []);

  const enqueueThumbs = useCallback(
    (targets: GalleryThumbTarget[]) => {
      if (!isNative || !window.FrameCullNative) return;
      let added = false;
      for (const target of targets) {
        if (
          !target.id ||
          !target.uri ||
          thumbCacheRef.current[target.id] ||
          failedCacheRef.current[target.id] ||
          inFlightIdsRef.current.has(target.id) ||
          queuedIdsRef.current.has(target.id)
        ) {
          continue;
        }
        queuedIdsRef.current.add(target.id);
        thumbQueueRef.current.push(target);
        added = true;
      }
      if (!added) return;

      const loadOne = async (item: GalleryThumbTarget) => {
        try {
          const bridge = window.FrameCullNative;
          if (!bridge) return;
          let url: string | null = null;
          if (item.isRaw && bridge.extractRawThumbnailUrl) {
            const res = await bridge.extractRawThumbnailUrl(item.uri);
            url = res?.url || null;
          } else if (!item.isRaw && bridge.getThumbnailUrl) {
            url = await bridge.getThumbnailUrl(item.uri);
          }
          if (unmountedRef.current) return;
          if (url) {
            thumbCacheRef.current[item.id] = url;
            pendingThumbsRef.current[item.id] = url;
          } else {
            failedCacheRef.current[item.id] = true;
            pendingFailedRef.current[item.id] = true;
          }
          scheduleThumbFlush();
        } catch {
          if (unmountedRef.current) return;
          failedCacheRef.current[item.id] = true;
          pendingFailedRef.current[item.id] = true;
          scheduleThumbFlush();
        }
      };

      const runWorker = async () => {
        activeWorkersRef.current += 1;
        try {
          while (!unmountedRef.current) {
            const next = thumbQueueRef.current.shift();
            if (!next) break;
            queuedIdsRef.current.delete(next.id);
            if (
              thumbCacheRef.current[next.id] ||
              failedCacheRef.current[next.id]
            ) {
              continue;
            }
            inFlightIdsRef.current.add(next.id);
            try {
              await loadOne(next);
            } finally {
              inFlightIdsRef.current.delete(next.id);
            }
          }
        } finally {
          activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
        }
      };

      while (
        activeWorkersRef.current < THUMB_CONCURRENCY &&
        thumbQueueRef.current.length > 0
      ) {
        void runWorker();
      }
    },
    [isNative, scheduleThumbFlush]
  );

  const loadAlbums = useCallback(
    async (forceRefresh = false) => {
      if (!isNative || !window.FrameCullNative?.listGalleryAlbums) {
        setLoadingAlbums(false);
        return;
      }
      if (forceRefresh) setRefreshing(true);
      else setLoadingAlbums(true);
      setError(null);
      try {
        const [albumsRes, rootsRes] = await Promise.all([
          window.FrameCullNative.listGalleryAlbums({ forceRefresh }),
          window.FrameCullNative.listStorageRoots
            ? window.FrameCullNative.listStorageRoots().catch(() => null)
            : Promise.resolve(null),
        ]);
        if (unmountedRef.current) return;
        setHasAllFilesAccess(Boolean(albumsRes.hasAllFilesAccess));
        setAlbums(albumsRes.albums);
        setTotalGalleryPhotos(albumsRes.totalPhotoCount);
        if (rootsRes) {
          setSafRoots(rootsRes.roots.filter((r) => r.kind === 'saf'));
        }
        // Keep openedAlbum metadata in sync after refresh
        setOpenedAlbum((prev) => {
          if (!prev) return null;
          return albumsRes.albums.find((a) => a.path === prev.path) || null;
        });
      } catch (err: unknown) {
        if (unmountedRef.current) return;
        setError(
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se načíst alba z lokálního úložiště.',
                'Failed to load gallery albums from local storage.'
              )
        );
      } finally {
        if (!unmountedRef.current) {
          setLoadingAlbums(false);
          setRefreshing(false);
        }
      }
    },
    [isNative, t]
  );

  const loadPhotosPage = useCallback(
    async (params: {
      albumPath?: string;
      monthKey?: string;
      offset: number;
      append: boolean;
      forceRefresh?: boolean;
    }) => {
      if (!isNative || !window.FrameCullNative?.listGalleryPhotos) return;
      const seq = params.append
        ? photosLoadSeqRef.current
        : ++photosLoadSeqRef.current;

      if (params.append) setLoadingMorePhotos(true);
      else setLoadingPhotos(true);
      setError(null);

      try {
        const res = await window.FrameCullNative.listGalleryPhotos({
          ...(params.albumPath ? { albumPath: params.albumPath } : {}),
          ...(params.monthKey ? { monthKey: params.monthKey } : {}),
          offset: params.offset,
          limit: PHOTOS_PAGE_SIZE,
          forceRefresh: Boolean(params.forceRefresh),
        });
        if (unmountedRef.current || photosLoadSeqRef.current !== seq) return;
        setHasAllFilesAccess(Boolean(res.hasAllFilesAccess));
        setTotalCount(res.totalCount);
        setFilteredCount(res.filteredCount);
        setMonths(res.months);
        setHasMore(res.hasMore);
        setNextOffset(res.nextOffset);
        setPhotos((prev) => (params.append ? [...prev, ...res.photos] : res.photos));
      } catch (err: unknown) {
        if (unmountedRef.current || photosLoadSeqRef.current !== seq) return;
        setError(
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se načíst fotografie.',
                'Failed to load photos.'
              )
        );
      } finally {
        if (!unmountedRef.current && photosLoadSeqRef.current === seq) {
          setLoadingPhotos(false);
          setLoadingMorePhotos(false);
        }
      }
    },
    [isNative, t]
  );

  // Initial load of albums (and SAF roots)
  useEffect(() => {
    void loadAlbums(false);
  }, [loadAlbums]);

  // Reset album drill-in / month chip cleanly when switching top-level mode
  useEffect(() => {
    setActiveMonthKey('');
    if (mode === 'all-photos') {
      setOpenedAlbum(null);
    }
  }, [mode]);

  // Load photos whenever viewing all-photos or an opened album
  const activeAlbumPath = mode === 'albums' ? openedAlbum?.path : undefined;
  const shouldShowPhotos = mode === 'all-photos' || Boolean(openedAlbum);

  useEffect(() => {
    if (!shouldShowPhotos || !hasAllFilesAccess) return;
    void loadPhotosPage({
      albumPath: activeAlbumPath,
      monthKey: activeMonthKey,
      offset: 0,
      append: false,
      forceRefresh: false,
    });
  }, [
    shouldShowPhotos,
    hasAllFilesAccess,
    activeAlbumPath,
    activeMonthKey,
    loadPhotosPage,
  ]);

  // Auto-recheck Android All-Files Access when returning from system Settings
  useEffect(() => {
    if (!isNative) return;
    const handleResumeCheck = () => {
      if (document.visibilityState === 'hidden') return;
      if (!window.FrameCullNative?.getStoragePermissionStatus) return;
      void window.FrameCullNative.getStoragePermissionStatus()
        .then((status) => {
          if (status.granted !== hasAllFilesAccess) {
            void loadAlbums(true);
          }
        })
        .catch(() => {
          // Ignore resume check failures
        });
    };
    window.addEventListener('focus', handleResumeCheck);
    document.addEventListener('visibilitychange', handleResumeCheck);
    return () => {
      window.removeEventListener('focus', handleResumeCheck);
      document.removeEventListener('visibilitychange', handleResumeCheck);
    };
  }, [hasAllFilesAccess, isNative, loadAlbums]);

  // Enqueue album cover thumbnails
  useEffect(() => {
    if (albums.length === 0) return;
    const targets: GalleryThumbTarget[] = [];
    for (const album of albums) {
      if (album.coverPhoto?.uri) {
        targets.push({
          id: album.coverPhoto.id,
          uri: album.coverPhoto.uri,
          isRaw: album.coverPhoto.isRaw,
        });
      }
    }
    enqueueThumbs(targets);
  }, [albums, enqueueThumbs]);

  // Enqueue visible grid photo thumbnails
  useEffect(() => {
    if (!shouldShowPhotos || photos.length === 0) return;
    enqueueThumbs(
      photos.map((p) => ({
        id: p.id,
        uri: p.uri,
        isRaw: p.isRaw,
      }))
    );
  }, [shouldShowPhotos, photos, enqueueThumbs]);

  // Infinite scroll for photos grid
  useEffect(() => {
    if (!shouldShowPhotos || !hasMore || loadingPhotos || loadingMorePhotos) {
      return;
    }
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        void loadPhotosPage({
          albumPath: activeAlbumPath,
          monthKey: activeMonthKey,
          offset: nextOffset,
          append: true,
        });
      },
      { rootMargin: '1200px 0px', threshold: 0 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    shouldShowPhotos,
    hasMore,
    loadingPhotos,
    loadingMorePhotos,
    loadPhotosPage,
    activeAlbumPath,
    activeMonthKey,
    nextOffset,
  ]);

  const handleCloseAlbum = useCallback(() => {
    setOpenedAlbum(null);
    setActiveMonthKey('');
    setPhotos([]);
    setMonths([]);
    const restoreY = albumsScrollYRef.current;
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: restoreY, behavior: 'auto' });
    });
  }, []);

  // Register Android system Back handler
  useEffect(() => {
    if (!onRegisterBackHandler) return;
    const handler = (): boolean => {
      if (activeMonthKey) {
        setActiveMonthKey('');
        return true;
      }
      if (mode === 'albums' && openedAlbum) {
        handleCloseAlbum();
        return true;
      }
      return false;
    };
    onRegisterBackHandler(handler);
    return () => {
      onRegisterBackHandler(null);
    };
  }, [onRegisterBackHandler, mode, openedAlbum, activeMonthKey, handleCloseAlbum]);

  useEffect(() => {
    if (!onDrillStateChange) return;
    onDrillStateChange(mode === 'albums' && Boolean(openedAlbum));
    return () => {
      onDrillStateChange(false);
    };
  }, [onDrillStateChange, mode, openedAlbum]);

  const handleRequestAllFiles = async () => {
    if (!window.FrameCullNative?.requestAllFilesAccess || requestingPermission) {
      return;
    }
    setRequestingPermission(true);
    setError(null);
    try {
      const res = await window.FrameCullNative.requestAllFilesAccess();
      if (res?.granted) {
        await loadAlbums(true);
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : t(
              'Nepodařilo se otevřít nastavení oprávnění.',
              'Could not open storage permission settings.'
            )
      );
    } finally {
      setRequestingPermission(false);
    }
  };

  const handleAttachSaf = async () => {
    if (!window.FrameCullNative?.attachSafRoot || attachingSaf) return;
    setAttachingSaf(true);
    setError(null);
    try {
      const mounted = await window.FrameCullNative.attachSafRoot();
      if (mounted) {
        onOpenInFoldersTab({ rootId: mounted.id });
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : t(
              'Nepodařilo se připojit externí složku úložiště.',
              'Could not attach external storage folder.'
            )
      );
    } finally {
      setAttachingSaf(false);
    }
  };

  const handleRefresh = useCallback(async () => {
    triggerHaptic('selection');
    await loadAlbums(true);
    if (shouldShowPhotos) {
      await loadPhotosPage({
        albumPath: activeAlbumPath,
        monthKey: activeMonthKey,
        offset: 0,
        append: false,
        forceRefresh: true,
      });
    }
  }, [
    loadAlbums,
    loadPhotosPage,
    shouldShowPhotos,
    activeAlbumPath,
    activeMonthKey,
  ]);

  const handleOpenAlbumQuickBrowse = (album: GalleryAlbumInfo) => {
    triggerHaptic('selection');
    albumsScrollYRef.current = window.scrollY || 0;
    setActiveMonthKey('');
    setPhotos([]);
    setMonths([]);
    setOpenedAlbum(album);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleLaunchAlbum = useCallback(
    async (
      album: GalleryAlbumInfo,
      workflowMode: WorkflowMode,
      targetPhoto?: GalleryPhotoItem
    ) => {
      if (openingId || !window.FrameCullNative?.openLocalDirectory) return;
      triggerHaptic('selection');
      setError(null);
      setOpeningId(album.id);
      if (targetPhoto) setOpeningPhotoId(targetPhoto.id);
      try {
        const displayName = getLocalizedAlbumName(
          album.name,
          album.relativePath,
          lang
        );
        const res = await window.FrameCullNative.openLocalDirectory({
          kind: 'file',
          path: album.path,
          folderName: displayName,
          folderPath: album.path,
          recursive: false,
        });
        if (!res || res.files.length === 0) {
          setError(
            t(
              `V albu „${displayName}“ nebyly nalezeny žádné podporované fotky.`,
              `No supported photos were found in "${displayName}".`
            )
          );
          return;
        }
        const explicitTarget: FolderResumeTarget | undefined = targetPhoto
          ? {
              shotId: targetPhoto.id,
              fileName: targetPhoto.name,
              stem: getFileStem(targetPhoto.name),
              updatedAtMs: Date.now(),
            }
          : undefined;
        onFolderOpened?.();
        onStartLocalStream(
          {
            folderName: res.folderName || displayName,
            launch: (onBatch, signal) =>
              streamAndroidNativePickResult(
                res,
                onBatch,
                signal,
                targetPhoto ? { priorityShotId: targetPhoto.id } : undefined
              ),
          },
          workflowMode,
          explicitTarget
        );
      } catch (err: unknown) {
        setError(
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se otevřít vybrané album.',
                'Failed to open the selected album.'
              )
        );
      } finally {
        setOpeningId(null);
        setOpeningPhotoId(null);
      }
    },
    [lang, onFolderOpened, onStartLocalStream, openingId, t]
  );

  const handleLaunchAllPhotos = useCallback(
    async (workflowMode: WorkflowMode, targetPhoto?: GalleryPhotoItem) => {
      if (openingId || !window.FrameCullNative?.openGalleryAllPhotos) return;
      triggerHaptic('selection');
      setError(null);
      setOpeningId('gallery-all');
      if (targetPhoto) setOpeningPhotoId(targetPhoto.id);
      try {
        const res = await window.FrameCullNative.openGalleryAllPhotos({
          ...(targetPhoto ? { anchorPhotoId: targetPhoto.id } : {}),
        });
        if (!res || res.files.length === 0) {
          setError(
            t(
              'V lokálním úložišti nebyly nalezeny žádné podporované fotky.',
              'No supported photos were found in local storage.'
            )
          );
          return;
        }
        const explicitTarget: FolderResumeTarget | undefined = targetPhoto
          ? {
              shotId: targetPhoto.id,
              fileName: targetPhoto.name,
              stem: getFileStem(targetPhoto.name),
              updatedAtMs: Date.now(),
            }
          : undefined;
        onFolderOpened?.();
        onStartLocalStream(
          {
            folderName: t('Všechny fotky', 'All Photos'),
            launch: (onBatch, signal) =>
              streamAndroidNativePickResult(
                res,
                onBatch,
                signal,
                targetPhoto ? { priorityShotId: targetPhoto.id } : undefined
              ),
          },
          workflowMode,
          explicitTarget
        );
      } catch (err: unknown) {
        setError(
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se otevřít všechny fotografie.',
                'Failed to open all photos.'
              )
        );
      } finally {
        setOpeningId(null);
        setOpeningPhotoId(null);
      }
    },
    [onFolderOpened, onStartLocalStream, openingId, t]
  );

  const filteredAlbums = useMemo(() => {
    const q = albumSearch.trim().toLowerCase();
    if (!q) return albums;
    return albums.filter((album) => {
      const loc = getLocalizedAlbumName(album.name, album.relativePath, lang);
      return (
        loc.toLowerCase().includes(q) ||
        album.name.toLowerCase().includes(q) ||
        album.relativePath.toLowerCase().includes(q)
      );
    });
  }, [albums, albumSearch, lang]);

  const dayGroups = useMemo(
    () => groupGalleryPhotosByDay(photos, Date.now(), lang),
    [photos, lang]
  );

  const currentYear = new Date().getFullYear();

  const renderTapModeToggle = () => (
    <div
      role="group"
      aria-label={t('Akce po klepnutí na fotku', 'Photo tap action')}
      className="inline-flex items-center gap-0.5 p-0.5 rounded-lg border border-zinc-800 bg-[#09090B] shrink-0"
    >
      <button
        type="button"
        onClick={() => setTapMode('select')}
        aria-pressed={tapMode === 'select'}
        className={`min-h-[32px] px-2 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
          tapMode === 'select'
            ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
            : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
        }`}
      >
        <Star className="w-3 h-3 fill-current shrink-0" aria-hidden="true" />
        <span>{t('Výběr', 'Select')}</span>
      </button>
      <button
        type="button"
        onClick={() => setTapMode('delete')}
        aria-pressed={tapMode === 'delete'}
        className={`min-h-[32px] px-2 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
          tapMode === 'delete'
            ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40'
            : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
        }`}
      >
        <Trash2 className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span>{t('Mazání', 'Delete')}</span>
      </button>
    </div>
  );

  const renderMonthBar = () => {
    if (months.length < 2) return null;
    return (
      <div
        role="tablist"
        aria-label={t('Filtr podle měsíce', 'Filter by month')}
        className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-thin"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeMonthKey === ''}
          onClick={() => setActiveMonthKey('')}
          className={`min-h-[34px] px-2.5 py-1 rounded-full border text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
            activeMonthKey === ''
              ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
              : 'border-zinc-800 bg-[#141417] text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
          }`}
        >
          {t('Vše', 'All')}
        </button>
        {months.map((m) => {
          const isActive = activeMonthKey === m.monthKey;
          return (
            <button
              key={m.monthKey}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveMonthKey(m.monthKey)}
              className={`min-h-[34px] px-2.5 py-1 rounded-full border text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer tabular-nums ${
                isActive
                  ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                  : 'border-zinc-800 bg-[#141417] text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
              }`}
            >
              {formatMonthChipLabel(m.year, m.month, currentYear, lang)}
              <span className="ml-1 text-[10px] opacity-70">
                {formatNumber(m.count)}
              </span>
            </button>
          );
        })}
      </div>
    );
  };

  // Native All-Files Permission Card
  if (isNative && !hasAllFilesAccess && !loadingAlbums) {
    return (
      <div className="space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
          >
            {error}
          </div>
        )}
        <div className="rounded-2xl border border-zinc-800 bg-[#141417] p-4 sm:p-6 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-400">
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="space-y-1 min-w-0">
              <h2 className="font-display text-base font-semibold text-zinc-100">
                {t(
                  'Povolte přístup k lokálnímu úložišti',
                  'Allow access to local storage'
                )}
              </h2>
              <p className="text-sm text-zinc-400 leading-relaxed">
                {t(
                  'Pro zobrazení galerie všech alb i časové osy fotek přímo v aplikaci povolte jednorázové oprávnění „Přístup ke všem souborům“. Případně můžete připojit USB / SD složku přes SAF.',
                  'Grant one-time All Files Access to browse your albums and full photo timeline directly inside the app. Alternatively, attach a USB / SD root via SAF.'
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleRequestAllFiles()}
              disabled={requestingPermission}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 text-zinc-950 hover:bg-amber-400 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              <HardDrive className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {requestingPermission
                  ? t('Otevírám nastavení…', 'Opening settings…')
                  : t(
                      'Povolit přístup ke všem souborům',
                      'Grant All Files Access'
                    )}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleAttachSaf()}
              disabled={attachingSaf}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-zinc-700 bg-[#09090B] text-zinc-200 hover:border-zinc-500 hover:text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Usb className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
              <span>
                {t('Připojit USB / SD (SAF)', 'Attach USB / SD (SAF)')}
              </span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Album Quick-Browse & All-Photos Timeline View
  if (shouldShowPhotos) {
    const isAlbumMode = mode === 'albums' && Boolean(openedAlbum);
    const activeAlbumSummary = openedAlbum
      ? localSummaries[openedAlbum.id]
      : localSummaries['gallery-all'];
    const localizedAlbumTitle = openedAlbum
      ? getLocalizedAlbumName(openedAlbum.name, openedAlbum.relativePath, lang)
      : t('Všechny fotky', 'All Photos');

    return (
      <section
        aria-label={localizedAlbumTitle}
        className="space-y-3 sm:space-y-4"
      >
        {/* Compact Top Bar */}
        <div className="rounded-xl sm:rounded-2xl border border-zinc-800 bg-[#141417] p-2.5 sm:p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {isAlbumMode && (
                <button
                  type="button"
                  onClick={handleCloseAlbum}
                  aria-label={t('Zpět na alba', 'Back to albums')}
                  className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border border-zinc-800 bg-[#09090B] text-zinc-200 hover:text-white hover:border-zinc-600 transition-colors shrink-0 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}
              <div className="min-w-0">
                <h2 className="font-display text-sm sm:text-lg font-semibold text-zinc-100 truncate leading-tight">
                  {localizedAlbumTitle}
                </h2>
                <p className="mt-0.5 text-[11px] sm:text-xs text-zinc-400 tabular-nums truncate">
                  {isAlbumMode && openedAlbum ? (
                    <>
                      {formatNumber(openedAlbum.photoCount)}{' '}
                      {plural(
                        openedAlbum.photoCount,
                        ['fotka', 'fotky', 'fotek'],
                        ['photo', 'photos']
                      )}
                      {openedAlbum.rawCount > 0
                        ? ` · ${formatNumber(openedAlbum.rawCount)} RAW`
                        : ''}
                      <span className="hidden sm:inline">
                        {' · '}
                        {openedAlbum.relativePath}
                      </span>
                    </>
                  ) : (
                    <>
                      {formatNumber(totalCount || totalGalleryPhotos)}{' '}
                      {plural(
                        totalCount || totalGalleryPhotos,
                        ['fotka', 'fotky', 'fotek'],
                        ['photo', 'photos']
                      )}
                      {albums.length > 0
                        ? ` · ${formatNumber(albums.length)} ${plural(
                            albums.length,
                            ['album', 'alba', 'alb'],
                            ['album', 'albums']
                          )}`
                        : ''}
                    </>
                  )}
                  {activeAlbumSummary &&
                  (activeAlbumSummary.keepCount > 0 ||
                    activeAlbumSummary.trashCount > 0)
                    ? ` · ★ ${formatNumber(activeAlbumSummary.keepCount)}${
                        activeAlbumSummary.trashCount > 0
                          ? ` · ${t('Smazat', 'Del')} ${formatNumber(
                              activeAlbumSummary.trashCount
                            )}`
                          : ''
                      }`
                    : ''}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isAlbumMode && openedAlbum && (
                <button
                  type="button"
                  onClick={() => onOpenInFoldersTab({ path: openedAlbum.path })}
                  title={t('Otevřít ve Složkách', 'Open in Folders')}
                  aria-label={t('Otevřít ve Složkách', 'Open in Folders')}
                  className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border border-zinc-800 bg-[#09090B] text-zinc-300 hover:text-white hover:border-zinc-600 transition-colors cursor-pointer"
                >
                  <FolderOpen className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleRefresh()}
                disabled={refreshing || loadingPhotos}
                title={t('Obnovit', 'Refresh')}
                aria-label={t('Obnovit galerii', 'Refresh gallery')}
                className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border border-zinc-800 bg-[#09090B] text-zinc-300 hover:text-white hover:border-zinc-600 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-4 h-4 ${
                    refreshing || loadingPhotos ? 'animate-spin' : ''
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Direct Launch Strip + Compact Tap Mode Toggle */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-zinc-800/80">
            <div className="grid grid-cols-2 sm:flex items-center gap-2">
              <button
                type="button"
                disabled={openingId !== null || (totalCount === 0 && !openedAlbum?.photoCount)}
                onClick={() =>
                  isAlbumMode && openedAlbum
                    ? void handleLaunchAlbum(openedAlbum, 'select')
                    : void handleLaunchAllPhotos('select')
                }
                className="min-h-[40px] px-3 sm:px-3.5 py-1.5 rounded-xl bg-amber-500 text-zinc-950 hover:bg-amber-400 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
              >
                <Star className="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-current shrink-0" aria-hidden="true" />
                <span>{t('Výběr', 'Select')}</span>
              </button>

              <button
                type="button"
                disabled={openingId !== null || (totalCount === 0 && !openedAlbum?.photoCount)}
                onClick={() =>
                  isAlbumMode && openedAlbum
                    ? void handleLaunchAlbum(openedAlbum, 'delete')
                    : void handleLaunchAllPhotos('delete')
                }
                className="min-h-[40px] px-3 sm:px-3.5 py-1.5 rounded-xl bg-rose-500 text-white hover:bg-rose-400 text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" aria-hidden="true" />
                <span>{t('Mazání', 'Delete')}</span>
              </button>
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-2">
              <span className="text-[11px] text-zinc-400 whitespace-nowrap">
                {t('Klepnutí:', 'Tap:')}
              </span>
              {renderTapModeToggle()}
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 flex items-center justify-between gap-3 text-xs text-rose-200"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="px-3 py-1.5 rounded-lg bg-zinc-900/80 text-zinc-100 hover:bg-zinc-800 font-medium cursor-pointer shrink-0"
            >
              {t('Zkusit znovu', 'Try again')}
            </button>
          </div>
        )}

        {renderMonthBar()}

        {/* Photos Timeline */}
        {loadingPhotos && photos.length === 0 ? (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-1.5 sm:gap-2">
            {Array.from({ length: 18 }).map((_, i) => (
              <div
                key={i}
                className="aspect-square rounded-lg sm:rounded-xl bg-zinc-900 border border-zinc-800/60 animate-pulse"
              />
            ))}
          </div>
        ) : dayGroups.length === 0 ? (
          <div className="rounded-2xl border border-zinc-800 bg-[#141417] p-8 text-center space-y-2">
            <Images className="w-8 h-8 text-zinc-600 mx-auto" aria-hidden="true" />
            <p className="text-sm font-medium text-zinc-300">
              {activeMonthKey
                ? t(
                    'Pro vybraný měsíc zde nejsou žádné fotky.',
                    'No photos found for the selected month.'
                  )
                : t(
                    'V lokálním úložišti nebyly nalezeny žádné fotky.',
                    'No photos found in local storage.'
                  )}
            </p>
            {activeMonthKey && (
              <button
                type="button"
                onClick={() => setActiveMonthKey('')}
                className="mt-2 min-h-[40px] px-4 py-1.5 rounded-xl border border-zinc-700 bg-[#09090B] text-xs font-medium text-zinc-200 hover:text-white cursor-pointer"
              >
                {t('Zobrazit všechny měsíce', 'Show all months')}
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {dayGroups.map((group) => (
              <div key={group.dayKey} className="space-y-2">
                <div className="flex items-baseline justify-between gap-2 px-0.5">
                  <h3 className="font-display text-xs sm:text-sm font-semibold text-zinc-200">
                    {group.label}
                  </h3>
                  <span className="text-[11px] text-zinc-500 tabular-nums">
                    {formatNumber(group.items.length)}
                  </span>
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-1.5 sm:gap-2 select-none">
                  {group.items.map((photo) => {
                    const albumLabel =
                      mode === 'all-photos'
                        ? getLocalizedAlbumName(
                            photo.albumName,
                            photo.albumRelativePath,
                            lang
                          )
                        : undefined;
                    return (
                      <GalleryPhotoTile
                        key={photo.id}
                        photo={photo}
                        thumb={thumbUrls[photo.id]}
                        failed={failedThumbs[photo.id]}
                        albumBadgeLabel={albumLabel}
                        isOpening={openingPhotoId === photo.id}
                        disabled={openingId !== null}
                        onSelect={(selected) =>
                          isAlbumMode && openedAlbum
                            ? void handleLaunchAlbum(openedAlbum, tapMode, selected)
                            : void handleLaunchAllPhotos(tapMode, selected)
                        }
                      />
                    );
                  })}
                </div>
              </div>
            ))}

            {hasMore && (
              <div
                ref={loadMoreSentinelRef}
                className="flex items-center justify-center py-4 text-xs text-zinc-400 gap-2"
              >
                {loadingMorePhotos && (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                    <span>
                      {t('Načítám další…', 'Loading more…')} (
                      {formatNumber(photos.length)} / {formatNumber(filteredCount)})
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </section>
    );
  }

  // Albums Grid View (default landing view inside Lokální úložiště)
  return (
    <section
      aria-label={t('Alba v galerii', 'Gallery albums')}
      className="space-y-2.5 sm:space-y-4"
    >
      {/* Toolbar: Search + Summary + Refresh + USB/SD */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-2.5">
        <div className="relative flex-1 sm:max-w-sm">
          <Search
            className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            value={albumSearch}
            onChange={(e) => setAlbumSearch(e.target.value)}
            placeholder={t('Hledat album…', 'Search album…')}
            className="w-full h-10 sm:h-11 pl-9 pr-9 rounded-xl bg-[#141417] border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
          />
          {albumSearch && (
            <button
              type="button"
              onClick={() => setAlbumSearch('')}
              aria-label={t('Vymazat hledání', 'Clear search')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2">
          {!loadingAlbums && (
            <span className="text-xs text-zinc-400 tabular-nums whitespace-nowrap">
              {formatNumber(albums.length)}{' '}
              {plural(albums.length, ['album', 'alba', 'alb'], ['album', 'albums'])}
              {' · '}
              {formatNumber(totalGalleryPhotos)}{' '}
              {plural(
                totalGalleryPhotos,
                ['fotka', 'fotky', 'fotek'],
                ['photo', 'photos']
              )}
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleAttachSaf()}
            disabled={attachingSaf}
            className="min-h-[40px] sm:min-h-[44px] px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl border border-zinc-800 bg-[#141417] text-zinc-200 hover:border-zinc-600 hover:text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Usb className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
            <span>USB / SD</span>
          </button>
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing || loadingAlbums}
            aria-label={t('Obnovit alba', 'Refresh albums')}
            title={t('Obnovit', 'Refresh')}
            className="min-h-[40px] min-w-[40px] sm:min-h-[44px] sm:min-w-[44px] inline-flex items-center justify-center rounded-xl border border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-600 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-4 h-4 ${
                refreshing || loadingAlbums ? 'animate-spin' : ''
              }`}
            />
          </button>
        </div>
      </div>

      {/* Attached SAF roots shortcut strip */}
      {safRoots.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {safRoots.map((root) => (
            <button
              key={root.id}
              type="button"
              onClick={() => onOpenInFoldersTab({ rootId: root.id })}
              className="min-h-[36px] px-2.5 py-1 rounded-xl border border-zinc-800 bg-[#141417] text-xs font-medium text-zinc-300 hover:border-amber-500/50 hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Usb className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
              <span className="truncate max-w-[180px]">{root.name}</span>
            </button>
          ))}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 flex items-center justify-between gap-3 text-xs text-rose-200"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadAlbums(true)}
            className="px-3 py-1.5 rounded-lg bg-zinc-900/80 text-zinc-100 hover:bg-zinc-800 font-medium cursor-pointer shrink-0"
          >
            {t('Zkusit znovu', 'Try again')}
          </button>
        </div>
      )}

      {loadingAlbums ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 sm:gap-3.5">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="rounded-2xl overflow-hidden border border-zinc-800 bg-[#141417] animate-pulse"
            >
              <div className="aspect-[4/3] bg-zinc-800/70" />
              <div className="p-1.5 sm:p-2.5 grid grid-cols-2 gap-1.5">
                <div className="h-8 sm:h-9 rounded-lg bg-zinc-800/60" />
                <div className="h-8 sm:h-9 rounded-lg bg-zinc-800/60" />
              </div>
            </div>
          ))}
        </div>
      ) : filteredAlbums.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800 bg-[#141417] p-8 text-center space-y-2">
          <Images className="w-8 h-8 text-zinc-600 mx-auto" aria-hidden="true" />
          <p className="text-sm font-medium text-zinc-300">
            {albumSearch
              ? t(
                  `Žádné album neodpovídá hledání „${albumSearch}“.`,
                  `No album matches "${albumSearch}".`
                )
              : t(
                  'V lokálním úložišti nebyla nalezena žádná alba s fotkami.',
                  'No photo albums were found in local storage.'
                )}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 sm:gap-3.5">
          {filteredAlbums.map((album) => {
            const cover = album.coverPhoto;
            const coverUrl = cover ? thumbUrls[cover.id] : undefined;
            const coverFailed = cover ? failedThumbs[cover.id] : false;
            const summary = localSummaries[album.id];
            const displayName = getLocalizedAlbumName(
              album.name,
              album.relativePath,
              lang
            );
            const isOpeningThis = openingId === album.id;

            return (
              <article
                key={album.id}
                className="group rounded-2xl overflow-hidden border border-zinc-800 bg-[#141417] flex flex-col transition-colors hover:border-zinc-700"
              >
                <button
                  type="button"
                  onClick={() => handleOpenAlbumQuickBrowse(album)}
                  className="relative aspect-[4/3] w-full overflow-hidden bg-[#09090B] text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-500"
                >
                  {coverUrl ? (
                    <img
                      src={coverUrl}
                      alt={displayName}
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-zinc-900">
                      <ImageIcon
                        className={`w-7 h-7 ${
                          coverFailed
                            ? 'text-zinc-600'
                            : 'text-zinc-700 animate-pulse'
                        }`}
                        aria-hidden="true"
                      />
                    </div>
                  )}

                  {/* Top Badges */}
                  <div className="absolute top-2 inset-x-2 flex items-start justify-between gap-1 pointer-events-none">
                    <div className="flex flex-wrap items-center gap-1">
                      {album.volumeType !== 'internal' && (
                        <span className="px-1.5 py-0.5 rounded-md bg-black/70 backdrop-blur-[2px] border border-zinc-500/40 text-[10px] font-semibold uppercase text-zinc-100 leading-none">
                          {album.volumeType === 'usb' ? 'USB' : 'SD'}
                        </span>
                      )}
                      {album.rawCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-md bg-black/70 backdrop-blur-[2px] border border-amber-400/40 text-[10px] font-mono font-semibold text-amber-300 leading-none">
                          RAW
                        </span>
                      )}
                    </div>
                    {summary && (summary.keepCount > 0 || summary.trashCount > 0) && (
                      <div className="flex items-center gap-1">
                        {summary.keepCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded-md bg-amber-500/90 text-zinc-950 text-[10px] font-bold tabular-nums leading-none">
                            ★ {formatNumber(summary.keepCount)}
                          </span>
                        )}
                        {summary.trashCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded-md bg-rose-500/90 text-white text-[10px] font-bold tabular-nums leading-none">
                            {formatNumber(summary.trashCount)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Bottom Album Title & Count Gradient */}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-2 pt-6 pb-1.5 sm:px-2.5 sm:pt-8 sm:pb-2 pointer-events-none">
                    <p className="font-display text-sm font-semibold text-white truncate leading-tight">
                      {displayName}
                    </p>
                    <p className="mt-0.5 text-[11px] text-zinc-200/90 tabular-nums truncate">
                      {formatNumber(album.photoCount)}{' '}
                      {plural(
                        album.photoCount,
                        ['fotka', 'fotky', 'fotek'],
                        ['photo', 'photos']
                      )}
                      {album.relativePath ? ` · ${album.relativePath}` : ''}
                    </p>
                  </div>

                  {isOpeningThis && (
                    <div className="absolute inset-0 bg-black/55 backdrop-blur-[1px] flex items-center justify-center">
                      <Loader2 className="w-6 h-6 text-amber-400 animate-spin" />
                    </div>
                  )}
                </button>

                {/* Direct standalone Select / Delete actions */}
                <div className="p-1.5 sm:p-2 grid grid-cols-2 gap-1.5 border-t border-zinc-800/80">
                  <button
                    type="button"
                    disabled={openingId !== null}
                    onClick={() => void handleLaunchAlbum(album, 'select')}
                    className="min-h-[38px] sm:min-h-[40px] px-2 py-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20 text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <Star className="w-3.5 h-3.5 fill-current shrink-0" aria-hidden="true" />
                    <span>{t('Výběr', 'Select')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={openingId !== null}
                    onClick={() => void handleLaunchAlbum(album, 'delete')}
                    className="min-h-[38px] sm:min-h-[40px] px-2 py-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20 text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{t('Mazání', 'Delete')}</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
