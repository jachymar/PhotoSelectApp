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
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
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
import { getFileStem, isSupportedPhoto } from '../lib/driveApi';
import {
  FolderResumeTarget,
  PersistedFolderSummary,
  WorkflowMode,
} from '../lib/cullPersistence';
import {
  LocalDirectoryListing,
  LocalPreviewPhotoItem,
  LocalStorageRoot,
  LocalStreamStarter,
  LocalSubfolderEntry,
  hasAndroidNativeBridge,
  streamAndroidNativePickResult,
  supportsWebDirectoryPicker,
} from '../lib/localMedia';
import {
  attachWebDirectoryRoot,
  attachWebVirtualRootFromFileList,
  createWebDirectoryStreamStarter,
  listWebDirectory,
  listWebStorageRoots,
  removeWebStorageRoot,
} from '../lib/webLocalExplorer';
import { triggerHaptic } from '../lib/haptics';
import { buildBreadcrumbPath } from '../lib/folderPath';
import { useI18n } from '../lib/i18n';

interface BreadcrumbNode {
  label: string;
  kind: LocalStorageRoot['kind'];
  path?: string;
  treeId?: string;
  docId?: string;
  relPathParts?: string[];
}

interface LocalFolderExplorerProps {
  localSummaries: Record<string, PersistedFolderSummary>;
  fixedMode?: WorkflowMode;
  initialDirectoryPath?: string | null;
  initialRootId?: string | null;
  onInitialTargetConsumed?: () => void;
  onStartLocalStream: (
    starter: LocalStreamStarter,
    mode: WorkflowMode,
    explicitTarget?: FolderResumeTarget
  ) => void;
  onFolderOpened?: () => void;
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
  onDrillStateChange?: (drilledIn: boolean) => void;
}

const PREVIEW_PAGE_SIZE = 24;
const THUMB_CONCURRENCY = 3;

interface LocalPhotoPreviewTileProps {
  photo: LocalPreviewPhotoItem;
  thumb?: string;
  failed?: boolean;
  raw: boolean;
  ext: string;
  isOpening: boolean;
  disabled: boolean;
  onSelectPhoto: (photo: LocalPreviewPhotoItem) => void;
}

const LocalPhotoPreviewTile = React.memo<LocalPhotoPreviewTileProps>(
  ({ photo, thumb, failed, raw, ext, isOpening, disabled, onSelectPhoto }) => {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => onSelectPhoto(photo)}
        aria-label={photo.name}
        className="group relative aspect-square rounded-xl overflow-hidden bg-[#09090B] border border-zinc-800/80 hover:border-amber-500/70 active:scale-[0.98] transition-all text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-500 disabled:cursor-wait [content-visibility:auto] [contain-intrinsic-size:120px_120px]"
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
          <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 px-2 text-center bg-zinc-900/80">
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
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-2 pt-4 pb-1.5 flex items-center justify-between gap-1 text-[10px] text-zinc-200 pointer-events-none">
          <span className="truncate">{photo.name}</span>
          {raw && (
            <span className="font-mono text-[9px] text-amber-300 shrink-0">
              {ext}
            </span>
          )}
        </div>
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
LocalPhotoPreviewTile.displayName = 'LocalPhotoPreviewTile';

function getPhotoExtUpper(item: LocalPreviewPhotoItem): string {
  if (item.fileExtension) return item.fileExtension.toUpperCase();
  const dot = item.name.lastIndexOf('.');
  if (dot >= 0 && dot + 1 < item.name.length) {
    return item.name.slice(dot + 1).toUpperCase();
  }
  return 'IMG';
}

function isPhotoRaw(item: LocalPreviewPhotoItem): boolean {
  if (typeof item.isRaw === 'boolean') return item.isRaw;
  return isSupportedPhoto({ name: item.name, mimeType: item.mimeType }).isRaw;
}

function isRunningInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function isMobileWebBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod/i.test(ua)) return true;
  if (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) {
    return true;
  }
  return false;
}

export const LocalFolderExplorer: React.FC<LocalFolderExplorerProps> = ({
  localSummaries,
  fixedMode,
  initialDirectoryPath,
  initialRootId,
  onInitialTargetConsumed,
  onStartLocalStream,
  onFolderOpened,
  onRegisterBackHandler,
  onDrillStateChange,
}) => {
  const { t, formatNumber, plural } = useI18n();
  const isNative = hasAndroidNativeBridge();

  const [hasAllFilesAccess, setHasAllFilesAccess] = useState<boolean>(!isNative);
  const [roots, setRoots] = useState<LocalStorageRoot[]>([]);
  const [shortcuts, setShortcuts] = useState<LocalStorageRoot[]>([]);
  const [activeRoot, setActiveRoot] = useState<LocalStorageRoot | null>(null);
  const activeRootRef = useRef<LocalStorageRoot | null>(null);
  activeRootRef.current = activeRoot;
  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbNode[]>([]);
  const [listing, setListing] = useState<LocalDirectoryListing | null>(null);

  const [loadingRoots, setLoadingRoots] = useState(true);
  const [loadingDir, setLoadingDir] = useState(false);
  const [requestingPermission, setRequestingPermission] = useState(false);
  const [attachingRoot, setAttachingRoot] = useState(false);
  const [openingTargetId, setOpeningTargetId] = useState<string | null>(null);
  const [openingPhotoId, setOpeningPhotoId] = useState<string | null>(null);
  const [explorerError, setExplorerError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [visiblePreviewCount, setVisiblePreviewCount] =
    useState(PREVIEW_PAGE_SIZE);
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const [failedThumbs, setFailedThumbs] = useState<Record<string, boolean>>({});

  const dirLoadSeqRef = useRef(0);
  const blobUrlsRef = useRef<string[]>([]);
  const fallbackWebDirInputRef = useRef<HTMLInputElement>(null);
  const fallbackWebFilesInputRef = useRef<HTMLInputElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const mobileWeb = !isNative && isMobileWebBrowser();

  // Stable non-restarting concurrent thumbnail worker pipeline refs
  const thumbLoaderEpochRef = useRef(0);
  const thumbCacheRef = useRef<Record<string, string>>({});
  const failedCacheRef = useRef<Record<string, boolean>>({});
  const inFlightIdsRef = useRef<Set<string>>(new Set());
  const queuedIdsRef = useRef<Set<string>>(new Set());
  const thumbQueueRef = useRef<LocalPreviewPhotoItem[]>([]);
  const activeWorkersRef = useRef(0);
  const pendingThumbUpdatesRef = useRef<Record<string, string>>({});
  const pendingFailedUpdatesRef = useRef<Record<string, boolean>>({});
  const flushTimerRef = useRef<number | null>(null);

  const revokeAllBlobUrls = useCallback(() => {
    for (const url of blobUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore cleanup errors
      }
    }
    blobUrlsRef.current = [];
  }, []);

  const resetThumbPipeline = useCallback(() => {
    thumbLoaderEpochRef.current += 1;
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    thumbCacheRef.current = {};
    failedCacheRef.current = {};
    inFlightIdsRef.current.clear();
    queuedIdsRef.current.clear();
    thumbQueueRef.current = [];
    pendingThumbUpdatesRef.current = {};
    pendingFailedUpdatesRef.current = {};
    activeWorkersRef.current = 0;
    setThumbUrls({});
    setFailedThumbs({});
    revokeAllBlobUrls();
  }, [revokeAllBlobUrls]);

  useEffect(() => {
    return () => {
      thumbLoaderEpochRef.current += 1;
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      revokeAllBlobUrls();
    };
  }, [revokeAllBlobUrls]);

  const loadDirectoryNode = useCallback(
    async (root: LocalStorageRoot, node: BreadcrumbNode) => {
      const seq = ++dirLoadSeqRef.current;
      setLoadingDir(true);
      setExplorerError(null);
      setVisiblePreviewCount(PREVIEW_PAGE_SIZE);
      resetThumbPipeline();

      try {
        let nextListing: LocalDirectoryListing;
        if (
          (node.kind === 'file' || node.kind === 'saf') &&
          window.FrameCullNative?.listLocalDirectory
        ) {
          nextListing = await window.FrameCullNative.listLocalDirectory({
            kind: node.kind,
            path: node.path,
            treeId: node.treeId,
            docId: node.docId,
          });
        } else {
          nextListing = await listWebDirectory(root, node.relPathParts || []);
        }
        if (dirLoadSeqRef.current !== seq) return;
        setListing(nextListing);
      } catch (err: unknown) {
        if (dirLoadSeqRef.current !== seq) return;
        setListing(null);
        setExplorerError(
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se načíst obsah této složky.',
                'Could not load contents of this folder.'
              )
        );
      } finally {
        if (dirLoadSeqRef.current === seq) {
          setLoadingDir(false);
        }
      }
    },
    [resetThumbPipeline, t]
  );

  const selectRootAndOpen = useCallback(
    (root: LocalStorageRoot, initialTrail?: BreadcrumbNode[]) => {
      setActiveRoot(root);
      setSearchQuery('');
      const trail: BreadcrumbNode[] =
        initialTrail && initialTrail.length > 0
          ? initialTrail
          : [
              {
                label: root.name,
                kind: root.kind,
                path: root.path,
                treeId: root.treeId,
                docId: root.docId,
                relPathParts: [],
              },
            ];
      setBreadcrumbs(trail);
      void loadDirectoryNode(root, trail[trail.length - 1]);
    },
    [loadDirectoryNode]
  );

  const refreshRoots = useCallback(
    async (preferRootId?: string) => {
      setLoadingRoots(true);
      setExplorerError(null);
      try {
        if (isNative && window.FrameCullNative?.listStorageRoots) {
          const res = await window.FrameCullNative.listStorageRoots();
          setHasAllFilesAccess(Boolean(res.hasAllFilesAccess));
          setRoots(res.roots);
          setShortcuts(res.shortcuts);

          if (res.roots.length > 0) {
            const preferred = preferRootId
              ? res.roots.find((r) => r.id === preferRootId)
              : null;
            const prevRoot = activeRootRef.current;
            const keepExisting =
              !preferred && prevRoot
                ? res.roots.find((r) => r.id === prevRoot.id)
                : null;
            const target = preferred || keepExisting || res.roots[0];
            setActiveRoot(target);
            if (!keepExisting || preferred) {
              const startNode: BreadcrumbNode = {
                label: target.name,
                kind: target.kind,
                path: target.path,
                treeId: target.treeId,
                docId: target.docId,
                relPathParts: [],
              };
              setBreadcrumbs([startNode]);
              void loadDirectoryNode(target, startNode);
            }
          } else {
            setActiveRoot(null);
            setBreadcrumbs([]);
            setListing(null);
          }
        } else {
          setHasAllFilesAccess(true);
          const webRoots = await listWebStorageRoots();
          setRoots(webRoots);
          setShortcuts([]);
          if (webRoots.length > 0) {
            const preferred = preferRootId
              ? webRoots.find((r) => r.id === preferRootId)
              : null;
            const prevRoot = activeRootRef.current;
            const keepExisting =
              !preferred && prevRoot
                ? webRoots.find((r) => r.id === prevRoot.id)
                : null;
            const target = preferred || keepExisting || webRoots[0];
            setActiveRoot(target);
            if (!keepExisting || preferred) {
              const startNode: BreadcrumbNode = {
                label: target.name,
                kind: target.kind,
                path: target.path,
                relPathParts: [],
              };
              setBreadcrumbs([startNode]);
              void loadDirectoryNode(target, startNode);
            }
          } else {
            setActiveRoot(null);
            setBreadcrumbs([]);
            setListing(null);
          }
        }
      } catch (err: unknown) {
        setExplorerError(
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se načíst seznam úložišť.',
                'Could not load storage volumes.'
              )
        );
      } finally {
        setLoadingRoots(false);
      }
    },
    [isNative, loadDirectoryNode, t]
  );

  useEffect(() => {
    void refreshRoots();
  }, [refreshRoots]);

  useEffect(() => {
    if (loadingRoots || (!initialDirectoryPath && !initialRootId)) return;
    if (initialRootId) {
      const targetRoot = roots.find((r) => r.id === initialRootId);
      if (targetRoot) {
        selectRootAndOpen(targetRoot);
        onInitialTargetConsumed?.();
        return;
      }
    }
    if (initialDirectoryPath) {
      const normTarget = initialDirectoryPath.replace(/\/+$/, '');
      const matchingRoot =
        roots.find((r) => {
          if (!r.path) return false;
          const rp = r.path.replace(/\/+$/, '');
          return normTarget === rp || normTarget.startsWith(`${rp}/`);
        }) ||
        roots.find((r) => r.volumeType === 'internal') ||
        roots[0];
      if (matchingRoot) {
        const rootPath = (matchingRoot.path || '').replace(/\/+$/, '');
        const trail: BreadcrumbNode[] = [];
        if (rootPath && normTarget.startsWith(`${rootPath}/`)) {
          trail.push({
            label: matchingRoot.name,
            kind: matchingRoot.kind,
            path: rootPath,
          });
          const relParts = normTarget
            .slice(rootPath.length + 1)
            .split('/')
            .filter(Boolean);
          let acc = rootPath;
          for (const part of relParts) {
            acc = `${acc}/${part}`;
            trail.push({
              label: part,
              kind: matchingRoot.kind,
              path: acc,
            });
          }
        } else {
          const dirName =
            normTarget.split('/').filter(Boolean).pop() || matchingRoot.name;
          trail.push({
            label: dirName,
            kind: matchingRoot.kind,
            path: normTarget,
          });
        }
        selectRootAndOpen(matchingRoot, trail);
        onInitialTargetConsumed?.();
      }
    }
  }, [
    loadingRoots,
    initialDirectoryPath,
    initialRootId,
    roots,
    selectRootAndOpen,
    onInitialTargetConsumed,
  ]);

  // Auto-recheck Android All-Files Access when user returns from system Settings
  useEffect(() => {
    if (!isNative) return;
    const handleResumeCheck = () => {
      if (document.visibilityState === 'hidden') return;
      if (!window.FrameCullNative?.getStoragePermissionStatus) return;
      void window.FrameCullNative.getStoragePermissionStatus()
        .then((status) => {
          if (status.granted !== hasAllFilesAccess) {
            void refreshRoots();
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
  }, [hasAllFilesAccess, isNative, refreshRoots]);

  const visiblePhotos = useMemo(() => {
    if (!listing?.photos) return [];
    return listing.photos.slice(0, visiblePreviewCount);
  }, [listing?.photos, visiblePreviewCount]);

  const totalPreviewPhotos = listing?.photos.length ?? 0;
  const hasMorePreviews = visiblePreviewCount < totalPreviewPhotos;

  // Seamless automatic infinite scroll: preloads next batch ~1100px before reaching bottom
  useEffect(() => {
    if (!hasMorePreviews || loadingDir) return;
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    let rafId: number | null = null;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (rafId !== null) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          startTransition(() => {
            setVisiblePreviewCount((curr) =>
              Math.min(totalPreviewPhotos, curr + PREVIEW_PAGE_SIZE)
            );
          });
        });
      },
      {
        rootMargin: '1100px 0px',
        threshold: 0,
      }
    );

    observer.observe(sentinel);
    return () => {
      observer.disconnect();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [hasMorePreviews, loadingDir, totalPreviewPhotos, visiblePreviewCount]);

  const scheduleThumbStateFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return;
    const epoch = thumbLoaderEpochRef.current;
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      if (thumbLoaderEpochRef.current !== epoch) return;

      const thumbBatch = pendingThumbUpdatesRef.current;
      const failedBatch = pendingFailedUpdatesRef.current;
      const hasThumbs = Object.keys(thumbBatch).length > 0;
      const hasFailed = Object.keys(failedBatch).length > 0;

      if (hasThumbs) {
        pendingThumbUpdatesRef.current = {};
      }
      if (hasFailed) {
        pendingFailedUpdatesRef.current = {};
      }

      if (hasThumbs || hasFailed) {
        startTransition(() => {
          if (hasThumbs) {
            setThumbUrls((prev) => ({ ...prev, ...thumbBatch }));
          }
          if (hasFailed) {
            setFailedThumbs((prev) => ({ ...prev, ...failedBatch }));
          }
        });
      }
    }, 55);
  }, []);

  const pumpThumbWorkers = useCallback(() => {
    const epoch = thumbLoaderEpochRef.current;

    const loadOne = async (photo: LocalPreviewPhotoItem) => {
      try {
        if (photo.localFile) {
          if (isPhotoRaw(photo)) {
            if (thumbLoaderEpochRef.current === epoch) {
              failedCacheRef.current[photo.id] = true;
              pendingFailedUpdatesRef.current[photo.id] = true;
              scheduleThumbStateFlush();
            }
            return;
          }
          const objectUrl = URL.createObjectURL(photo.localFile);
          if (thumbLoaderEpochRef.current !== epoch) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
          blobUrlsRef.current.push(objectUrl);
          thumbCacheRef.current[photo.id] = objectUrl;
          pendingThumbUpdatesRef.current[photo.id] = objectUrl;
          scheduleThumbStateFlush();
          return;
        }

        if (!photo.uri || !window.FrameCullNative) {
          if (thumbLoaderEpochRef.current === epoch) {
            failedCacheRef.current[photo.id] = true;
            pendingFailedUpdatesRef.current[photo.id] = true;
            scheduleThumbStateFlush();
          }
          return;
        }

        const raw = isPhotoRaw(photo);
        let url: string | null = null;
        if (raw && window.FrameCullNative.extractRawThumbnailUrl) {
          const extracted = await window.FrameCullNative.extractRawThumbnailUrl(
            photo.uri
          );
          url = extracted?.url || null;
        } else if (!raw && window.FrameCullNative.getThumbnailUrl) {
          url = await window.FrameCullNative.getThumbnailUrl(photo.uri);
        }

        if (thumbLoaderEpochRef.current !== epoch) return;
        if (url) {
          thumbCacheRef.current[photo.id] = url;
          pendingThumbUpdatesRef.current[photo.id] = url;
        } else {
          failedCacheRef.current[photo.id] = true;
          pendingFailedUpdatesRef.current[photo.id] = true;
        }
        scheduleThumbStateFlush();
      } catch {
        if (thumbLoaderEpochRef.current === epoch) {
          failedCacheRef.current[photo.id] = true;
          pendingFailedUpdatesRef.current[photo.id] = true;
          scheduleThumbStateFlush();
        }
      }
    };

    const runWorker = async () => {
      activeWorkersRef.current += 1;
      try {
        while (thumbLoaderEpochRef.current === epoch) {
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
        if (thumbLoaderEpochRef.current === epoch) {
          activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
        }
      }
    };

    while (
      activeWorkersRef.current < THUMB_CONCURRENCY &&
      thumbQueueRef.current.length > 0
    ) {
      void runWorker();
    }
  }, [scheduleThumbStateFlush]);

  // Enqueue newly visible photos without ever cancelling in-flight thumbnail workers
  useEffect(() => {
    if (!visiblePhotos.length) return;
    let enqueuedAny = false;
    for (const photo of visiblePhotos) {
      if (
        thumbCacheRef.current[photo.id] ||
        failedCacheRef.current[photo.id] ||
        inFlightIdsRef.current.has(photo.id) ||
        queuedIdsRef.current.has(photo.id)
      ) {
        continue;
      }
      queuedIdsRef.current.add(photo.id);
      thumbQueueRef.current.push(photo);
      enqueuedAny = true;
    }
    if (enqueuedAny) {
      pumpThumbWorkers();
    }
  }, [visiblePhotos, pumpThumbWorkers]);

  const handleRequestAllFiles = async () => {
    if (!window.FrameCullNative?.requestAllFilesAccess || requestingPermission) {
      return;
    }
    setRequestingPermission(true);
    setExplorerError(null);
    try {
      const res = await window.FrameCullNative.requestAllFilesAccess();
      if (res?.granted) {
        await refreshRoots();
      }
    } catch (err: unknown) {
      setExplorerError(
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

  const triggerFallbackWebPicker = useCallback(
    (preferFlatFiles = false) => {
      const targetInput =
        preferFlatFiles || mobileWeb
          ? fallbackWebFilesInputRef.current
          : fallbackWebDirInputRef.current;
      if (targetInput) {
        targetInput.value = '';
        targetInput.click();
      }
    },
    [mobileWeb]
  );

  const handleAttachExternalRoot = () => {
    if (attachingRoot) return;
    setExplorerError(null);

    if (isNative && window.FrameCullNative?.attachSafRoot) {
      setAttachingRoot(true);
      void window.FrameCullNative.attachSafRoot()
        .then(async (mounted) => {
          if (mounted) {
            await refreshRoots(mounted.id);
          }
        })
        .catch((err: unknown) => {
          setExplorerError(
            err instanceof Error
              ? err.message
              : t(
                  'Nepodařilo se připojit externí složku úložiště.',
                  'Could not attach external storage folder.'
                )
          );
        })
        .finally(() => {
          setAttachingRoot(false);
        });
      return;
    }

    // In cross-origin iframes (e.g. preview frames), mobile browsers, or browsers
    // without showDirectoryPicker, invoke the native <input> synchronously inside
    // the click event so browser user-activation is always preserved.
    if (mobileWeb || isRunningInIframe() || !supportsWebDirectoryPicker()) {
      triggerFallbackWebPicker(mobileWeb);
      return;
    }

    setAttachingRoot(true);
    void attachWebDirectoryRoot()
      .then(async (mounted) => {
        if (mounted) {
          await refreshRoots(mounted.id);
        }
      })
      .catch((err: unknown) => {
        if (
          err instanceof DOMException &&
          (err.name === 'SecurityError' || err.name === 'NotAllowedError')
        ) {
          triggerFallbackWebPicker(false);
          return;
        }
        setExplorerError(
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se připojit složku úložiště.',
                'Could not attach storage folder.'
              )
        );
      })
      .finally(() => {
        setAttachingRoot(false);
      });
  };

  const handleWebFallbackDirChange = (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const arr = Array.from(files);
    e.target.value = '';
    setExplorerError(null);
    const mounted = attachWebVirtualRootFromFileList(arr);
    if (mounted) {
      void refreshRoots(mounted.id);
    } else {
      setExplorerError(
        t(
          'Vybraná složka neobsahuje žádné podporované soubory.',
          'The selected folder contains no supported files.'
        )
      );
    }
  };

  const handleRemoveRoot = async (
    e: React.MouseEvent,
    root: LocalStorageRoot
  ) => {
    e.stopPropagation();
    setExplorerError(null);
    try {
      if (root.kind === 'saf' && window.FrameCullNative?.removeSafRoot) {
        await window.FrameCullNative.removeSafRoot(root.treeId || root.id);
      } else if (root.kind === 'web-handle' || root.kind === 'web-virtual') {
        await removeWebStorageRoot(root.id);
      }
      await refreshRoots();
    } catch (err: unknown) {
      setExplorerError(
        err instanceof Error
          ? err.message
          : t(
              'Nepodařilo se odebrat uložené úložiště.',
              'Failed to remove the saved storage root.'
            )
      );
    }
  };

  const handleShortcutClick = (shortcut: LocalStorageRoot) => {
    const internalRoot =
      roots.find((r) => r.volumeType === 'internal') || roots[0] || shortcut;
    const trail: BreadcrumbNode[] =
      internalRoot.path && shortcut.path && shortcut.path !== internalRoot.path
        ? [
            {
              label: internalRoot.name,
              kind: internalRoot.kind,
              path: internalRoot.path,
            },
            {
              label: shortcut.name,
              kind: shortcut.kind,
              path: shortcut.path,
            },
          ]
        : [
            {
              label: shortcut.name,
              kind: shortcut.kind,
              path: shortcut.path,
            },
          ];
    selectRootAndOpen(internalRoot, trail);
  };

  const handleEnterSubfolder = (sub: LocalSubfolderEntry) => {
    if (!activeRoot) return;
    setSearchQuery('');
    const nextNode: BreadcrumbNode = {
      label: sub.name,
      kind: activeRoot.kind,
      path: sub.path,
      treeId: sub.treeId || activeRoot.treeId,
      docId: sub.docId,
      relPathParts: sub.relPathParts,
    };
    const nextTrail = [...breadcrumbs, nextNode];
    setBreadcrumbs(nextTrail);
    void loadDirectoryNode(activeRoot, nextNode);
  };

  const handleBreadcrumbClick = (index: number) => {
    if (!activeRoot) return;
    const nextTrail = breadcrumbs.slice(0, index + 1);
    if (nextTrail.length === 0) return;
    setSearchQuery('');
    setBreadcrumbs(nextTrail);
    void loadDirectoryNode(activeRoot, nextTrail[nextTrail.length - 1]);
  };

  const handleGoUp = () => {
    if (!activeRoot) return;
    if (breadcrumbs.length > 1) {
      handleBreadcrumbClick(breadcrumbs.length - 2);
      return;
    }
    if (listing?.canGoUp && listing.parentPath && activeRoot.kind === 'file') {
      const parentName =
        listing.parentPath.split('/').filter(Boolean).pop() ||
        t('Lokální úložiště', 'Local Storage');
      const upNode: BreadcrumbNode = {
        label: parentName,
        kind: 'file',
        path: listing.parentPath,
      };
      setBreadcrumbs([upNode]);
      void loadDirectoryNode(activeRoot, upNode);
    }
  };

  const handleGoUpRef = useRef(handleGoUp);
  handleGoUpRef.current = handleGoUp;

  useEffect(() => {
    if (!onRegisterBackHandler) return;
    const handler = (): boolean => {
      if (breadcrumbs.length > 1 || listing?.canGoUp) {
        handleGoUpRef.current();
        return true;
      }
      return false;
    };
    onRegisterBackHandler(handler);
    return () => {
      onRegisterBackHandler(null);
    };
  }, [onRegisterBackHandler, breadcrumbs.length, listing?.canGoUp]);

  useEffect(() => {
    if (!onDrillStateChange) return;
    onDrillStateChange(breadcrumbs.length > 1);
    return () => {
      onDrillStateChange(false);
    };
  }, [onDrillStateChange, breadcrumbs.length]);

  const handleRefreshCurrent = () => {
    if (!activeRoot || breadcrumbs.length === 0) {
      void refreshRoots();
      return;
    }
    void loadDirectoryNode(activeRoot, breadcrumbs[breadcrumbs.length - 1]);
  };

  const breadcrumbLabels = useMemo(() => {
    if (!activeRoot) return [];
    return breadcrumbs.map((crumb, idx) =>
      idx === 0 && activeRoot.volumeType === 'internal'
        ? t('Interní úložiště', 'Internal Storage')
        : crumb.label
    );
  }, [activeRoot, breadcrumbs, t]);

  const currentBreadcrumbPath = useMemo(
    () => buildBreadcrumbPath(breadcrumbLabels),
    [breadcrumbLabels]
  );

  const handleLaunchFolder = useCallback(
    async (
      target: {
        id: string;
        name: string;
        kind: LocalStorageRoot['kind'];
        path?: string;
        folderPath?: string;
        treeId?: string;
        docId?: string;
        relPathParts?: string[];
      },
      mode: WorkflowMode,
      explicitTarget?: FolderResumeTarget
    ) => {
      if (openingTargetId) return;
      setExplorerError(null);
      setOpeningTargetId(target.id);
      try {
        if (
          (target.kind === 'file' || target.kind === 'saf') &&
          window.FrameCullNative?.openLocalDirectory
        ) {
          const explicitFolderPath = target.folderPath || target.path;
          const res = await window.FrameCullNative.openLocalDirectory({
            kind: target.kind,
            path: target.path,
            treeId: target.treeId,
            docId: target.docId,
            folderName: target.name,
            folderPath: explicitFolderPath,
          });
          if (!res) return;
          if (!res.folderPath && explicitFolderPath) {
            res.folderPath = explicitFolderPath;
          }
          if (res.files.length === 0) {
            setExplorerError(
              t(
                `Ve složce „${target.name}“ nebyly nalezeny žádné podporované fotky ani RAW soubory.`,
                `No supported photos or RAW files were found in "${target.name}".`
              )
            );
            return;
          }
          onFolderOpened?.();
          onStartLocalStream(
            {
              folderName: res.folderName || target.name,
              launch: (onBatch, signal) =>
                streamAndroidNativePickResult(
                  res,
                  onBatch,
                  signal,
                  explicitTarget?.shotId
                    ? { priorityShotId: explicitTarget.shotId }
                    : undefined
                ),
            },
            mode,
            explicitTarget
          );
          return;
        }

        if (!activeRoot) return;
        const starter = await createWebDirectoryStreamStarter(
          activeRoot,
          target.relPathParts || [],
          target.name
        );
        onFolderOpened?.();
        onStartLocalStream(starter, mode, explicitTarget);
      } catch (err: unknown) {
        setExplorerError(
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se otevřít vybranou složku.',
                'Could not open the selected folder.'
              )
        );
      } finally {
        setOpeningTargetId(null);
        setOpeningPhotoId(null);
      }
    },
    [activeRoot, onFolderOpened, onStartLocalStream, openingTargetId, t]
  );

  const handleOpenPhotoInSelection = useCallback(
    (photo: LocalPreviewPhotoItem) => {
      if (!listing || !activeRoot || openingTargetId) return;
      const node =
        breadcrumbs.length > 0 ? breadcrumbs[breadcrumbs.length - 1] : null;
      triggerHaptic('selection');
      setOpeningPhotoId(photo.id);
      const explicitTarget: FolderResumeTarget = {
        shotId: photo.id,
        fileName: photo.name,
        stem: getFileStem(photo.name),
        updatedAtMs: Date.now(),
      };
      void handleLaunchFolder(
        {
          id: listing.folderId,
          name: listing.name,
          kind: listing.kind,
          path: listing.path,
          folderPath: listing.path || currentBreadcrumbPath,
          treeId: listing.treeId || activeRoot.treeId,
          docId: listing.docId,
          relPathParts: node?.relPathParts,
        },
        fixedMode ?? 'select',
        explicitTarget
      );
    },
    [
      activeRoot,
      breadcrumbs,
      currentBreadcrumbPath,
      fixedMode,
      handleLaunchFolder,
      listing,
      openingTargetId,
    ]
  );

  const filteredSubfolders = useMemo(() => {
    if (!listing?.subfolders) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return listing.subfolders;
    return listing.subfolders.filter((sub) =>
      sub.name.toLowerCase().includes(q)
    );
  }, [listing?.subfolders, searchQuery]);

  const currentNode =
    breadcrumbs.length > 0 ? breadcrumbs[breadcrumbs.length - 1] : null;

  const currentRawCount = useMemo(() => {
    if (!listing?.photos) return 0;
    return listing.photos.reduce(
      (acc, item) => acc + (isPhotoRaw(item) ? 1 : 0),
      0
    );
  }, [listing?.photos]);

  const currentSummary = listing?.folderId
    ? localSummaries[listing.folderId]
    : undefined;

  const canOpenCurrentFolder = Boolean(
    listing &&
      (listing.photos.length > 0 ||
        listing.subfolders.some((s) => (s.photoCount ?? 1) > 0))
  );

  const getRootDisplayLabel = (root: LocalStorageRoot) => {
    if (root.volumeType === 'internal') {
      return t('Interní úložiště', 'Internal Storage');
    }
    return root.name;
  };

  return (
    <section
      aria-label={t(
        'Průzkumník lokálního úložiště',
        'Local Storage Folder Explorer'
      )}
      className="space-y-4"
    >
      <input
        ref={fallbackWebDirInputRef}
        type="file"
        multiple
        {...({
          webkitdirectory: '',
          directory: '',
        } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={handleWebFallbackDirChange}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
      />
      <input
        ref={fallbackWebFilesInputRef}
        type="file"
        multiple
        accept="image/*,.cr3,.cr2,.crw,.nef,.nrw,.arw,.sr2,.srf,.dng,.raf,.orf,.rw2,.pef,.raw,.rwl,.iiq,.3fr"
        onChange={handleWebFallbackDirChange}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
      />

      {/* Section Title + Mount External USB/SD or Web Root Action (hidden on native Android to avoid duplicate header) */}
      {!isNative && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-lg sm:text-xl font-semibold tracking-tight text-zinc-100">
              {t('Průzkumník složek', 'Folder Explorer')}
            </h2>
            <p className="mt-0.5 text-xs sm:text-sm text-zinc-400">
              {t(
                'Procházejte strukturu složek přímo v aplikaci a spusťte Výběr nebo Mazání v libovolné složce.',
                'Browse your folder structure directly in the app and start Select or Delete in any folder.'
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={handleAttachExternalRoot}
            disabled={attachingRoot}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-zinc-700 bg-[#141417] text-zinc-200 hover:border-zinc-500 hover:text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-amber-500"
          >
            <FolderPlus
              className="w-4 h-4 text-amber-400 shrink-0"
              aria-hidden="true"
            />
            <span>
              {attachingRoot
                ? t('Připojuji…', 'Attaching…')
                : mobileWeb
                  ? t('Přidat soubory', 'Add files')
                  : t('Připojit složku', 'Attach folder')}
            </span>
          </button>
        </div>
      )}

      {/* Top-Level Error Banner (always visible even before any root is attached) */}
      {explorerError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-rose-200"
        >
          <span>{explorerError}</span>
          <button
            type="button"
            onClick={handleRefreshCurrent}
            className="px-3 py-1.5 rounded-lg bg-zinc-900/80 text-zinc-100 hover:bg-zinc-800 font-medium cursor-pointer whitespace-nowrap"
          >
            {t('Zkusit znovu', 'Try again')}
          </button>
        </div>
      )}

      {/* Android One-Time All-Files Permission Card (disappears immediately once granted) */}
      {isNative && !hasAllFilesAccess && !loadingRoots && (
        <div className="rounded-2xl border border-zinc-800 bg-[#141417] p-3.5 sm:p-6 space-y-3.5 sm:space-y-4">
          <div className="flex items-start gap-3 sm:gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-400">
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="space-y-1 min-w-0">
              <h3 className="font-display text-base font-semibold text-zinc-100">
                {t(
                  'Povolte přístup k lokálnímu úložišti',
                  'Allow access to local storage'
                )}
              </h3>
              <p className="text-sm text-zinc-400 leading-relaxed">
                {t(
                  'Pro zobrazení celé struktury složek (DCIM, Pictures, SD karta) přímo v aplikaci bez otevírání systémového průzkumníku povolte jednorázové oprávnění „Přístup ke všem souborům“. Případně můžete níže připojit konkrétní USB / SD složku přes SAF.',
                  'To browse your full folder tree (DCIM, Pictures, SD card) directly inside the app without opening the system picker, grant one-time All Files Access. Alternatively, attach a specific USB / SD root below.'
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 sm:gap-2.5">
            <button
              type="button"
              onClick={() => void handleRequestAllFiles()}
              disabled={requestingPermission}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 text-zinc-950 hover:bg-amber-400 text-sm font-semibold inline-flex items-center justify-center gap-2 text-center transition-colors whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-amber-500"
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
              onClick={handleAttachExternalRoot}
              disabled={attachingRoot}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-zinc-700 bg-[#09090B] text-zinc-200 hover:border-zinc-500 hover:text-white text-sm font-medium inline-flex items-center justify-center gap-2 text-center transition-colors whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Usb className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
              <span>
                {t('Připojit USB / SD (SAF)', 'Attach USB / SD (SAF)')}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Storage Volumes & Quick Shortcuts Bar (shown at root only so subfolder browsing stays clean) */}
      {breadcrumbs.length <= 1 && (roots.length > 0 || shortcuts.length > 0 || isNative) && (
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {/* Volume Root Switchers */}
          {roots.length > 0 && (
            <div
              role="tablist"
              aria-label={t('Dostupná úložiště', 'Available storage volumes')}
              className="flex flex-wrap items-center gap-1 p-1 rounded-xl border border-zinc-800 bg-[#141417]"
            >
              {roots.map((root) => {
                const isSelected = activeRoot?.id === root.id;
                const isRemovableRoot =
                  root.kind === 'saf' ||
                  root.kind === 'web-handle' ||
                  root.kind === 'web-virtual';
                return (
                  <div key={root.id} className="inline-flex items-center max-w-full">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isSelected}
                      onClick={() => selectRootAndOpen(root)}
                      className={`min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 text-left transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        isSelected
                          ? 'bg-zinc-800 text-zinc-100'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {root.volumeType === 'usb' || root.volumeType === 'saf' ? (
                        <Usb className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <HardDrive
                          className="w-3.5 h-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate max-w-[150px] sm:max-w-[180px]">
                        {getRootDisplayLabel(root)}
                      </span>
                    </button>
                    {isRemovableRoot && (
                      <button
                        type="button"
                        onClick={(e) => void handleRemoveRoot(e, root)}
                        aria-label={t(
                          `Odpojit ${root.name}`,
                          `Disconnect ${root.name}`
                        )}
                        title={t('Odpojit úložiště', 'Disconnect storage')}
                        className="min-h-[34px] min-w-[28px] inline-flex items-center justify-center rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800/80 transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {isNative && (
            <button
              type="button"
              onClick={handleAttachExternalRoot}
              disabled={attachingRoot}
              className="min-h-[38px] px-2.5 sm:px-3 py-1.5 rounded-xl border border-zinc-800 bg-[#141417] text-zinc-200 hover:border-zinc-600 hover:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Usb className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
              <span>
                {attachingRoot ? t('Připojuji…', 'Attaching…') : 'USB / SD'}
              </span>
            </button>
          )}

          {/* Quick Shortcuts (DCIM, Pictures, Download, Documents) */}
          {shortcuts.length > 0 && (
            <div
              aria-label={t('Rychlé složky', 'Quick folders')}
              className="flex flex-wrap items-center gap-1.5"
            >
              {shortcuts.map((sc) => {
                const isActivePath =
                  listing?.kind === 'file' && listing.path === sc.path;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => handleShortcutClick(sc)}
                    className={`min-h-[36px] px-2.5 sm:px-3 py-1 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isActivePath
                        ? 'border-amber-500/50 bg-amber-500/10 text-amber-200'
                        : 'border-zinc-800 bg-[#141417] text-zinc-300 hover:border-zinc-700 hover:text-white'
                    }`}
                  >
                    <Folder className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{sc.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Web Empty State when no root folder has been mounted yet */}
      {!isNative && !loadingRoots && roots.length === 0 && (
        <div className="rounded-2xl border border-zinc-800 bg-[#141417] p-6 sm:p-8 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-400">
              <FolderOpen className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h3 className="font-display text-base font-semibold text-zinc-100">
                {t(
                  'Připojte kořenovou složku lokálního úložiště',
                  'Attach a local storage root folder'
                )}
              </h3>
              <p className="text-sm text-zinc-400 leading-relaxed max-w-2xl">
                {t(
                  'V webovém prohlížeči nejprve jednorázově připojte složku (např. Fotky, DCIM nebo SD kartu). Poté můžete v aplikaci volně procházet celou její strukturu podsložek včetně náhledů snímků.',
                  'In a web browser, attach a top-level folder once (such as Photos, DCIM, or an SD card). You can then browse its full subfolder tree and photo previews right inside the app.'
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleAttachExternalRoot}
              disabled={attachingRoot}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 text-zinc-950 hover:bg-amber-400 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-amber-500"
            >
              <FolderPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {attachingRoot
                  ? t('Připojuji složku…', 'Attaching folder…')
                  : mobileWeb
                    ? t('Vybrat fotky ze zařízení', 'Choose photos from device')
                    : t('Připojit kořenovou složku', 'Attach root folder')}
              </span>
            </button>

            {!mobileWeb && (
              <button
                type="button"
                onClick={() => triggerFallbackWebPicker(true)}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-zinc-700 bg-[#09090B] text-zinc-200 hover:border-zinc-500 hover:text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Images className="w-4 h-4 text-zinc-400 shrink-0" aria-hidden="true" />
                <span>{t('Vybrat soubory', 'Choose files')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Folder Browser Canvas (when a root is active) */}
      {activeRoot && (
        <div className="space-y-2.5 sm:space-y-4">
          {/* Toolbar: Back + Breadcrumbs + Subfolder Filter + Refresh */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 sm:gap-3">
            <nav
              aria-label={t('Cesta v lokálním úložišti', 'Local storage path')}
              className="flex flex-wrap items-center gap-1 text-sm min-h-[38px] sm:min-h-[40px]"
            >
              {(breadcrumbs.length > 1 || listing?.canGoUp) && (
                <button
                  type="button"
                  onClick={handleGoUp}
                  className="mr-1 inline-flex items-center justify-center min-h-[38px] min-w-[38px] sm:min-h-[40px] sm:min-w-[40px] rounded-xl border border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700 transition-colors cursor-pointer"
                  aria-label={t('Zpět o úroveň výš', 'Go up one level')}
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}

              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                const display =
                  idx === 0 && activeRoot.volumeType === 'internal'
                    ? t('Interní úložiště', 'Internal Storage')
                    : crumb.label;
                return (
                  <React.Fragment key={`${crumb.label}-${idx}`}>
                    {idx > 0 && (
                      <ChevronRight
                        className="w-4 h-4 text-zinc-600 shrink-0"
                        aria-hidden="true"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => handleBreadcrumbClick(idx)}
                      disabled={isLast}
                      className={`min-h-[34px] sm:min-h-[36px] px-2 py-1 rounded-lg transition-colors text-left break-words sm:truncate sm:max-w-[200px] ${
                        isLast
                          ? 'font-semibold text-zinc-100 cursor-default'
                          : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/60 cursor-pointer'
                      }`}
                    >
                      {display}
                    </button>
                  </React.Fragment>
                );
              })}
            </nav>

            <div className="flex items-center gap-2">
              <div className="relative flex-1 sm:w-64">
                <Search
                  className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('Filtrovat podsložky…', 'Filter subfolders…')}
                  className="w-full h-9 sm:h-10 pl-9 pr-14 rounded-xl bg-[#141417] border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
                  >
                    {t('Zrušit', 'Clear')}
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={handleRefreshCurrent}
                disabled={loadingDir}
                className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] sm:min-h-[40px] sm:min-w-[40px] rounded-xl border border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700 transition-colors cursor-pointer disabled:opacity-50"
                aria-label={t('Obnovit obsah složky', 'Refresh folder contents')}
                title={t('Obnovit', 'Refresh')}
              >
                <RefreshCw
                  className={`w-4 h-4 ${loadingDir ? 'animate-spin' : ''}`}
                />
              </button>
            </div>
          </div>

          {/* Current Folder Action Bar */}
          {listing && currentNode && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4 rounded-2xl border border-zinc-800 bg-[#141417] p-2.5 sm:p-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="hidden sm:flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-400">
                  <Images className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-zinc-100 truncate">
                    <span className="hidden sm:inline">
                      {t('Aktuální složka', 'Current folder')}:{' '}
                    </span>
                    {breadcrumbs.length === 1 &&
                    activeRoot.volumeType === 'internal'
                      ? t('Interní úložiště', 'Internal Storage')
                      : listing.name}
                  </p>
                  <p className="text-xs text-zinc-400 tabular-nums leading-snug truncate mt-0.5">
                    {listing.photos.length > 0 ? (
                      <>
                        {formatNumber(listing.photos.length)}{' '}
                        {plural(
                          listing.photos.length,
                          ['fotka', 'fotky', 'fotek'],
                          ['photo', 'photos']
                        )}
                        {currentRawCount > 0
                          ? ` · ${formatNumber(currentRawCount)} RAW`
                          : ''}
                      </>
                    ) : (
                      t(
                        'Žádné fotky přímo zde',
                        'No photos directly in this folder'
                      )
                    )}
                    {listing.subfolders.length > 0
                      ? ` · ${formatNumber(listing.subfolders.length)} ${plural(
                          listing.subfolders.length,
                          ['podsložka', 'podsložky', 'podsložek'],
                          ['subfolder', 'subfolders']
                        )}`
                      : ''}
                    {currentSummary &&
                    (currentSummary.keepCount > 0 ||
                      currentSummary.trashCount > 0)
                      ? ` · ★ ${formatNumber(currentSummary.keepCount)}${
                          currentSummary.trashCount > 0
                            ? ` · ${t('Smazat', 'Del')} ${formatNumber(
                                currentSummary.trashCount
                              )}`
                            : ''
                        }`
                      : ''}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto shrink-0">
                {(!fixedMode || fixedMode === 'select') && (
                  <button
                    type="button"
                    disabled={
                      !canOpenCurrentFolder || openingTargetId !== null
                    }
                    onClick={() =>
                      void handleLaunchFolder(
                        {
                          id: listing.folderId,
                          name: listing.name,
                          kind: listing.kind,
                          path: listing.path,
                          folderPath: listing.path || currentBreadcrumbPath,
                          treeId: listing.treeId || activeRoot.treeId,
                          docId: listing.docId,
                          relPathParts: currentNode.relPathParts,
                        },
                        'select'
                      )
                    }
                    className={`w-full sm:w-auto min-h-[42px] sm:min-h-[44px] px-3 sm:px-4 py-2 rounded-xl bg-amber-500 text-zinc-950 hover:bg-amber-400 font-semibold text-sm inline-flex items-center justify-center gap-1.5 text-center transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      fixedMode === 'select' ? 'col-span-2 sm:col-span-1' : ''
                    }`}
                  >
                    <Star
                      className="w-4 h-4 fill-current shrink-0"
                      aria-hidden="true"
                    />
                    <span>
                      {openingTargetId === listing.folderId ? (
                        t('Načítám…', 'Loading…')
                      ) : (
                        <>
                          {t('Výběr', 'Select')}
                          <span className="hidden sm:inline">
                            {' '}
                            {t('v této složce', 'in folder')}
                          </span>
                        </>
                      )}
                    </span>
                  </button>
                )}

                {(!fixedMode || fixedMode === 'delete') && (
                  <button
                    type="button"
                    disabled={
                      !canOpenCurrentFolder || openingTargetId !== null
                    }
                    onClick={() =>
                      void handleLaunchFolder(
                        {
                          id: listing.folderId,
                          name: listing.name,
                          kind: listing.kind,
                          path: listing.path,
                          folderPath: listing.path || currentBreadcrumbPath,
                          treeId: listing.treeId || activeRoot.treeId,
                          docId: listing.docId,
                          relPathParts: currentNode.relPathParts,
                        },
                        'delete'
                      )
                    }
                    className={`w-full sm:w-auto min-h-[42px] sm:min-h-[44px] px-3 sm:px-4 py-2 rounded-xl bg-rose-500 text-white hover:bg-rose-400 font-semibold text-sm inline-flex items-center justify-center gap-1.5 text-center transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      fixedMode === 'delete' ? 'col-span-2 sm:col-span-1' : ''
                    }`}
                  >
                    <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      {openingTargetId === listing.folderId ? (
                        t('Načítám…', 'Loading…')
                      ) : (
                        <>
                          {t('Mazání', 'Delete')}
                          <span className="hidden sm:inline">
                            {' '}
                            {t('v této složce', 'in folder')}
                          </span>
                        </>
                      )}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Subfolders List */}
          <div className="rounded-2xl border border-zinc-800 bg-[#141417] overflow-hidden">
            {loadingDir ? (
              <div className="divide-y divide-zinc-800/70">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between px-2.5 sm:px-4 py-2.5 animate-pulse"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-zinc-800" />
                      <div className="space-y-1.5">
                        <div className="h-4 w-40 rounded bg-zinc-800" />
                        <div className="h-3 w-24 rounded bg-zinc-800/70" />
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="h-10 w-10 sm:w-20 rounded-lg bg-zinc-800" />
                      <div className="h-10 w-10 sm:w-20 rounded-lg bg-zinc-800" />
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredSubfolders.length === 0 ? (
              <div className="p-6 sm:p-8 text-center space-y-1.5">
                <p className="text-sm font-medium text-zinc-300">
                  {searchQuery
                    ? t(
                        `Žádné podsložky neodpovídají filtru „${searchQuery}“.`,
                        `No subfolders match "${searchQuery}".`
                      )
                    : t(
                        'V této složce nejsou žádné další podsložky.',
                        'There are no subfolders in this folder.'
                      )}
                </p>
                {listing && listing.photos.length > 0 && !searchQuery && (
                  <p className="text-xs text-zinc-500 hidden sm:block">
                    {t(
                      'Níže vidíte náhled fotek v této složce. Klepnutím na konkrétní fotku otevřete výběr přímo na ní, nebo použijte tlačítka výše.',
                      'See the photo previews below. Tap any photo to open selection at that shot, or use the buttons above.'
                    )}
                  </p>
                )}
              </div>
            ) : (
              <ul className="divide-y divide-zinc-800/70">
                {filteredSubfolders.map((sub) => {
                  const summary = localSummaries[sub.id];
                  const isOpeningThis = openingTargetId === sub.id;
                  const metaParts: string[] = [];
                  if (typeof sub.photoCount === 'number') {
                    metaParts.push(
                      `${formatNumber(sub.photoCount)} ${plural(
                        sub.photoCount,
                        ['fotka', 'fotky', 'fotek'],
                        ['photo', 'photos']
                      )}`
                    );
                  }
                  if (
                    typeof sub.subfolderCount === 'number' &&
                    sub.subfolderCount > 0
                  ) {
                    metaParts.push(
                      `${formatNumber(sub.subfolderCount)} ${plural(
                        sub.subfolderCount,
                        ['podsložka', 'podsložky', 'podsložek'],
                        ['subfolder', 'subfolders']
                      )}`
                    );
                  }
                  if (summary && summary.keepCount > 0) {
                    metaParts.push(`★ ${formatNumber(summary.keepCount)}`);
                  }
                  if (summary && summary.trashCount > 0) {
                    metaParts.push(
                      `${t('Smazat', 'Del')} ${formatNumber(
                        summary.trashCount
                      )}`
                    );
                  }
                  const hasKnownPhotos =
                    sub.photoCount === undefined ||
                    sub.photoCount > 0 ||
                    (sub.subfolderCount ?? 0) > 0;

                  return (
                    <li
                      key={sub.id}
                      className="flex items-center justify-between gap-2 px-2.5 sm:px-4 py-2 sm:py-2.5 hover:bg-zinc-800/35 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => handleEnterSubfolder(sub)}
                        className="flex items-center gap-2.5 sm:gap-3.5 min-w-0 flex-1 text-left cursor-pointer min-h-[40px] focus-visible:outline-2 focus-visible:outline-amber-500 rounded-lg"
                      >
                        <div className="flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-xl bg-zinc-800/80 text-zinc-200">
                          <Folder className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-zinc-100 truncate">
                            {sub.name}
                          </p>
                          <p className="text-xs text-zinc-400 tabular-nums truncate mt-0.5">
                            {metaParts.length > 0
                              ? metaParts.join(' · ')
                              : t('Otevřít složku', 'Open folder')}
                          </p>
                        </div>
                        <ChevronRight
                          className="w-4 h-4 text-zinc-600 shrink-0 sm:hidden"
                          aria-hidden="true"
                        />
                      </button>

                      {hasKnownPhotos && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          {(!fixedMode || fixedMode === 'select') && (
                            <button
                              type="button"
                              disabled={openingTargetId !== null}
                              aria-label={t(
                                `Výběr ve složce ${sub.name}`,
                                `Select in folder ${sub.name}`
                              )}
                              title={t('Výběr', 'Select')}
                              onClick={() =>
                                void handleLaunchFolder(
                                  {
                                    id: sub.id,
                                    name: sub.name,
                                    kind: activeRoot.kind,
                                    path: sub.path,
                                    folderPath:
                                      sub.path ||
                                      buildBreadcrumbPath(
                                        breadcrumbLabels,
                                        sub.name
                                      ),
                                    treeId: sub.treeId || activeRoot.treeId,
                                    docId: sub.docId,
                                    relPathParts: sub.relPathParts,
                                  },
                                  'select'
                                )
                              }
                              className="min-h-[40px] min-w-[40px] px-2.5 sm:px-3 py-1.5 text-xs font-semibold rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20 inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                            >
                              {isOpeningThis ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                              ) : (
                                <Star
                                  className="w-3.5 h-3.5 fill-current shrink-0"
                                  aria-hidden="true"
                                />
                              )}
                              <span className="hidden sm:inline">
                                {isOpeningThis
                                  ? t('Načítám…', 'Loading…')
                                  : t('Výběr', 'Select')}
                              </span>
                            </button>
                          )}

                          {(!fixedMode || fixedMode === 'delete') && (
                            <button
                              type="button"
                              disabled={openingTargetId !== null}
                              aria-label={t(
                                `Mazání ve složce ${sub.name}`,
                                `Delete in folder ${sub.name}`
                              )}
                              title={t('Mazání', 'Delete')}
                              onClick={() =>
                                void handleLaunchFolder(
                                  {
                                    id: sub.id,
                                    name: sub.name,
                                    kind: activeRoot.kind,
                                    path: sub.path,
                                    folderPath:
                                      sub.path ||
                                      buildBreadcrumbPath(
                                        breadcrumbLabels,
                                        sub.name
                                      ),
                                    treeId: sub.treeId || activeRoot.treeId,
                                    docId: sub.docId,
                                    relPathParts: sub.relPathParts,
                                  },
                                  'delete'
                                )
                              }
                              className="min-h-[40px] min-w-[40px] px-2.5 sm:px-3 py-1.5 text-xs font-semibold rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20 inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                            >
                              <Trash2
                                className="w-3.5 h-3.5 shrink-0"
                                aria-hidden="true"
                              />
                              <span className="hidden sm:inline">
                                {t('Mazání', 'Delete')}
                              </span>
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Interactive Photo Preview Grid with Seamless Automatic Infinite Scroll */}
          {!loadingDir && listing && listing.photos.length > 0 && (
            <div className="rounded-2xl border border-zinc-800 bg-[#141417] p-2.5 sm:p-5 space-y-2.5 sm:space-y-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-display text-sm sm:text-base font-semibold text-zinc-100">
                  {t('Fotky v této složce', 'Photos in this folder')}
                </h3>
                <p className="text-xs text-zinc-400 tabular-nums">
                  {formatNumber(listing.photos.length)}{' '}
                  {plural(
                    listing.photos.length,
                    ['snímek', 'snímky', 'snímků'],
                    ['photo', 'photos']
                  )}
                  <span className="hidden sm:inline">
                    {' '}
                    ·{' '}
                    {t(
                      'klepnutím na fotku otevřete výběr přímo na ní',
                      'tap any photo to open selection at that shot'
                    )}
                  </span>
                </p>
              </div>

              <div
                aria-label={t(
                  'Fotografie v aktuální složce',
                  'Photos in current folder'
                )}
                className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2 select-none"
              >
                {visiblePhotos.map((photo) => (
                  <LocalPhotoPreviewTile
                    key={photo.id}
                    photo={photo}
                    thumb={thumbUrls[photo.id]}
                    failed={failedThumbs[photo.id]}
                    raw={isPhotoRaw(photo)}
                    ext={getPhotoExtUpper(photo)}
                    isOpening={openingPhotoId === photo.id}
                    disabled={openingTargetId !== null}
                    onSelectPhoto={handleOpenPhotoInSelection}
                  />
                ))}
              </div>

              {hasMorePreviews && (
                <div
                  ref={loadMoreSentinelRef}
                  aria-hidden="true"
                  className="h-2 w-full"
                />
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
