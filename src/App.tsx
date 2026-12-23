import {
  Suspense,
  lazy,
  useEffect,
  useState,
  useCallback,
  useRef,
  startTransition,
} from 'react';
import {
  AppAuthUser,
  clearAccessToken,
  getRememberedGoogleEmail,
  googleSignIn,
  initAuth,
  logout,
  trySilentNativeDriveRefresh,
} from './lib/auth';
import {
  AuthExpiredError,
  DriveFolder,
  DrivePhotoFile,
  getFileStem,
  resolveDriveFolderPath,
  streamPhotosInFolder,
} from './lib/driveApi';
import {
  readCachedFolderPaths,
  removeCachedFolderPath,
  writeCachedFolderPath,
} from './lib/folderPath';
import { clearMediaCache } from './lib/rawParser';
import { runCacheExpirySweep } from './lib/previewCacheDb';
import { markInteractionActive } from './lib/interactionGate';
import {
  LocalStreamStarter,
  NativePickResult,
  streamAndroidNativePickResult,
} from './lib/localMedia';
import { ManualLockedSeries } from './lib/burstGrouping';
import {
  CalibrationMode,
  GlobalCalibrationState,
  appendContinuousCalibrationFeedback,
  readFilmstripSeriesEnabled,
  readGlobalCalibrationState,
  writeFilmstripSeriesEnabled,
  writeGlobalCalibrationState,
} from './lib/appSettings';
import {
  CustomVisualCalibration,
  SimilaritySensitivity,
  VisualCalibrationExample,
} from './lib/visualSimilarity';
import {
  FolderWorkflowActivity,
  clearFolderWorkflowActivity,
  loadAllLocalFolderSummaries,
  loadLocalFolderSession,
  loadLocalManualSeries,
  pickNewerResumeTarget,
  readAllFolderWorkflowActivities,
  readLocalResumePosition,
  recordFolderWorkflowActivity,
  removeSavedLocalFolderEntry,
  resetLocalFolderByScope,
  saveLocalManualSeries,
} from './lib/localPersistence';
import {
  FolderResumeTarget,
  PersistedDecisionEntry,
  PersistedFolderSummary,
  ShardEntriesMap,
  WorkflowMode,
  applyPartialResetToEntries,
  loadAllFolderSummaries,
  loadFolderDecisions,
  loadFolderManualSeries,
  loadGlobalCalibrationPreference,
  resetDriveFolderByScope,
  saveFolderManualSeries,
  saveGlobalCalibrationPreference,
  testFirestoreConnection,
} from './lib/cullPersistence';
import { UpdateCheckResult, checkForAppUpdate } from './lib/appUpdater';
import { isCapacitorNativeApp } from './lib/androidNativeBridge';
import { AppView, Header } from './components/Header';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MobileBottomNav } from './components/MobileBottomNav';
import { PhoneStorageHub } from './components/PhoneStorageHub';
import type {
  ExportDestinationMode,
  ExportSelectionKind,
  LikedTransferMode,
} from './components/FinishSelectionModal';
import type { TrashExecutionMode } from './components/FinishTrashModal';

const FolderBrowser = lazy(() =>
  import('./components/FolderBrowser').then((m) => ({
    default: m.FolderBrowser,
  }))
);
const InProgressWorkflowHub = lazy(() =>
  import('./components/InProgressWorkflowHub').then((m) => ({
    default: m.InProgressWorkflowHub,
  }))
);
const AppMenuView = lazy(() =>
  import('./components/AppMenuView').then((m) => ({
    default: m.AppMenuView,
  }))
);
const SwipeStudio = lazy(() =>
  import('./components/SwipeStudio').then((m) => ({
    default: m.SwipeStudio,
  }))
);
const FinishSelectionModal = lazy(() =>
  import('./components/FinishSelectionModal').then((m) => ({
    default: m.FinishSelectionModal,
  }))
);
const FinishTrashModal = lazy(() =>
  import('./components/FinishTrashModal').then((m) => ({
    default: m.FinishTrashModal,
  }))
);
import {
  BackgroundGooglePhotosJobParams,
  BackgroundTaskItem,
  BackgroundTaskKind,
  BackgroundTransferJobParams,
  buildNativeDeleteJobSpec,
  buildNativeGooglePhotosJobSpec,
  buildNativeTransferJobSpec,
  isBackgroundTaskActive,
  mapNativeRecordToBackgroundTask,
  runBackgroundDeleteJob,
  runBackgroundGooglePhotosJob,
  runBackgroundTransferJob,
} from './lib/backgroundTasks';
import { getCachedGooglePhotosSession } from './lib/googlePhotosApi';
import { OfflineIndicator } from './components/OfflineIndicator';
import { useI18n } from './lib/i18n';
import {
  Bell,
  CloudUpload,
  FolderOutput,
  Loader2,
  Trash2,
} from 'lucide-react';

export default function App() {
  const { lang, isEn, t, formatNumber, plural } = useI18n();
  const [authResolved, setAuthResolved] = useState(false);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [user, setUser] = useState<AppAuthUser | null>(null);
  const [rememberedEmail, setRememberedEmail] = useState<string | null>(() =>
    getRememberedGoogleEmail()
  );
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [latestUpdateCheck, setLatestUpdateCheck] =
    useState<UpdateCheckResult | null>(null);

  const [view, setView] = useState<AppView>('phone');
  const [isStudioOpen, setIsStudioOpen] = useState(false);
  const [studioLaunchSeq, setStudioLaunchSeq] = useState(0);
  const viewRef = useRef<AppView>(view);
  viewRef.current = view;
  const studioReturnViewRef = useRef<AppView>('phone');

  const [workflowActivities, setWorkflowActivities] = useState<
    Record<string, FolderWorkflowActivity>
  >(() => readAllFolderWorkflowActivities());
  const [folderPathsCache, setFolderPathsCache] = useState<
    Record<string, string>
  >(() => readCachedFolderPaths());
  const folderPathsCacheRef = useRef<Record<string, string>>(folderPathsCache);
  folderPathsCacheRef.current = folderPathsCache;

  const [activeFolder, setActiveFolder] = useState<DriveFolder | null>(null);
  const [folderPhotos, setFolderPhotos] = useState<DrivePhotoFile[]>([]);
  const [isLoadingPhotos, setIsLoadingPhotos] = useState(false);
  const [isImportingSharedMedia, setIsImportingSharedMedia] = useState(false);
  const [isLoadingMorePhotos, setIsLoadingMorePhotos] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [loadingFolderId, setLoadingFolderId] = useState<string | null>(null);
  const [folderLoadError, setFolderLoadError] = useState<string | null>(null);
  const sharedConsumeInFlightRef = useRef(false);

  const [movedOutIds, setMovedOutIds] = useState<Set<string>>(new Set());
  const [lastActionSummary, setLastActionSummary] = useState<string | null>(
    null
  );

  // Cloud-persisted folder progress summaries & active folder decisions
  const [folderSummaries, setFolderSummaries] = useState<
    Record<string, PersistedFolderSummary>
  >({});
  const [localFolderSummaries, setLocalFolderSummaries] = useState<
    Record<string, PersistedFolderSummary>
  >({});
  const [activeFolderDecisions, setActiveFolderDecisions] = useState<
    Record<string, PersistedDecisionEntry>
  >({});
  const [activeFolderShardMap, setActiveFolderShardMap] =
    useState<ShardEntriesMap>({});
  const [activeFolderResumeTarget, setActiveFolderResumeTarget] =
    useState<FolderResumeTarget | null>(null);
  const [activeFolderManualSeries, setActiveFolderManualSeries] = useState<
    ManualLockedSeries[]
  >([]);
  const [isDecisionsLoaded, setIsDecisionsLoaded] = useState(false);
  const decisionsLoadSeqRef = useRef(0);

  // Global app settings: filmstrip series default ON ('Zapnuto') + cross-folder learned series calibration
  const [filmstripSeriesEnabled, setFilmstripSeriesEnabled] = useState<boolean>(
    () => readFilmstripSeriesEnabled()
  );
  const [globalCalibrationState, setGlobalCalibrationState] =
    useState<GlobalCalibrationState>(() => readGlobalCalibrationState());
  const globalCalibrationRef = useRef(globalCalibrationState);
  globalCalibrationRef.current = globalCalibrationState;

  // Synced queues from SwipeStudio
  const [pickedFilesQueue, setPickedFilesQueue] = useState<DrivePhotoFile[]>(
    []
  );
  const [pickedShotCount, setPickedShotCount] = useState(0);
  const [pickedThumbs, setPickedThumbs] = useState<Record<string, string>>({});

  const [trashFilesQueue, setTrashFilesQueue] = useState<DrivePhotoFile[]>([]);
  const [trashShotCount, setTrashShotCount] = useState(0);

  // Finish Selection modal state (Výběr -> Liked / Google Photos / Kept export)
  const [finishState, setFinishState] = useState<{
    isOpen: boolean;
    files: DrivePhotoFile[];
    shotCount: number;
    thumbnails: Record<string, string>;
    initialDestinationMode?: ExportDestinationMode;
    selectionKind?: ExportSelectionKind;
  }>({
    isOpen: false,
    files: [],
    shotCount: 0,
    thumbnails: {},
    initialDestinationMode: 'subfolder',
    selectionKind: 'picked',
  });

  // Non-blocking background tasks (delete / copy / move / Google Photos upload)
  const [backgroundTasks, setBackgroundTasks] = useState<BackgroundTaskItem[]>(
    []
  );
  const backgroundTasksRef = useRef<BackgroundTaskItem[]>(backgroundTasks);
  backgroundTasksRef.current = backgroundTasks;
  const notificationPermissionRequestedRef = useRef(false);

  // Instant tap-outside-to-dismiss confirmation screen when a background job starts
  const [bgStartedNotice, setBgStartedNotice] = useState<{
    kind: BackgroundTaskKind;
    title: string;
    subtitle?: string;
    count: number;
    queued?: boolean;
    queuePosition?: number;
  } | null>(null);

  // Finish Trash modal state (Mazání)
  const [finishTrashState, setFinishTrashState] = useState<{
    isOpen: boolean;
    files: DrivePhotoFile[];
    shotCount: number;
    thumbnails: Record<string, string>;
  }>({
    isOpen: false,
    files: [],
    shotCount: 0,
    thumbnails: {},
  });

  const navigateToView = useCallback((nextView: AppView) => {
    markInteractionActive(320);
    setView((prev) => {
      if (prev !== nextView) {
        try {
          window.history.pushState({ appView: nextView }, '');
        } catch {
          // Ignore history restrictions in sandboxed environments
        }
      }
      return nextView;
    });
  }, []);

  const navigateToTab = useCallback(
    (nextView: AppView) => {
      setIsStudioOpen(false);
      navigateToView(nextView);
    },
    [navigateToView]
  );

  const openStudio = useCallback(
    (mode: WorkflowMode, returnView?: AppView) => {
      const fallbackReturn = viewRef.current;
      studioReturnViewRef.current = returnView ?? fallbackReturn;
      setStudioLaunchSeq((seq) => seq + 1);
      setIsStudioOpen(true);
      navigateToView(mode);
    },
    [navigateToView]
  );

  const recordWorkflowActivity = useCallback(
    (folderId: string, mode: WorkflowMode) => {
      if (!folderId) return;
      setWorkflowActivities(recordFolderWorkflowActivity(folderId, mode));
    },
    []
  );

  const rememberFolderPath = useCallback(
    (folderId: string, folderPath?: string | null) => {
      if (!folderId || !folderPath || !folderPath.trim()) return;
      const next = writeCachedFolderPath(folderId, folderPath);
      folderPathsCacheRef.current = next;
      setFolderPathsCache(next);
    },
    []
  );

  const refreshLocalSummaries = useCallback(async () => {
    const summaries = await loadAllLocalFolderSummaries();
    setLocalFolderSummaries(summaries);
  }, []);

  const activeFolderRef = useRef<DriveFolder | null>(null);
  activeFolderRef.current = activeFolder;

  // Progressive folder stream cancellation & resume tracking
  const folderStreamAbortRef = useRef<AbortController | null>(null);
  const resumeStateRef = useRef<{
    folderId: string;
    nextPageToken?: string;
    pageNumber: number;
  } | null>(null);

  const abortFolderStream = useCallback(() => {
    if (folderStreamAbortRef.current) {
      folderStreamAbortRef.current.abort();
      folderStreamAbortRef.current = null;
    }
  }, []);

  const studioBackHandlerRef = useRef<(() => boolean) | null>(null);
  const handleRegisterStudioBackHandler = useCallback(
    (handler: (() => boolean) | null) => {
      studioBackHandlerRef.current = handler;
    },
    []
  );

  const browserBackHandlerRef = useRef<(() => boolean) | null>(null);
  const handleRegisterBrowserBackHandler = useCallback(
    (handler: (() => boolean) | null) => {
      browserBackHandlerRef.current = handler;
    },
    []
  );

  // Android Hardware / System Edge-Back gesture support — NEVER closes the app
  useEffect(() => {
    const handleSystemBack = () => {
      if (bgStartedNotice) {
        setBgStartedNotice(null);
        return;
      }
      if (finishState.isOpen) {
        setFinishState({
          isOpen: false,
          files: [],
          shotCount: 0,
          thumbnails: {},
        });
        return;
      }
      if (finishTrashState.isOpen) {
        setFinishTrashState({
          isOpen: false,
          files: [],
          shotCount: 0,
          thumbnails: {},
        });
        return;
      }
      if (studioBackHandlerRef.current && studioBackHandlerRef.current()) {
        return;
      }
      if (isStudioOpen && (view === 'select' || view === 'delete')) {
        setIsStudioOpen(false);
        setView(studioReturnViewRef.current);
        void refreshLocalSummaries();
        return;
      }
      if (
        (view === 'phone' || view === 'drive') &&
        browserBackHandlerRef.current &&
        browserBackHandlerRef.current()
      ) {
        return;
      }
      if (view !== 'phone') {
        setView('phone');
      }
      // At root ('phone'), stay inside the app and never close it.
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && bgStartedNotice) {
        setBgStartedNotice(null);
      }
    };

    window.addEventListener('selectraHardwareBack', handleSystemBack);
    window.addEventListener('popstate', handleSystemBack);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('selectraHardwareBack', handleSystemBack);
      window.removeEventListener('popstate', handleSystemBack);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    bgStartedNotice,
    finishState.isOpen,
    finishTrashState.isOpen,
    isStudioOpen,
    refreshLocalSummaries,
    view,
  ]);

  useEffect(() => {
    if (isStudioOpen) return;
    if (view !== 'phone' && view !== 'select' && view !== 'delete') return;
    let cancelled = false;
    void loadAllLocalFolderSummaries().then((summaries) => {
      if (!cancelled) {
        setLocalFolderSummaries(summaries);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [view, isStudioOpen, activeFolder?.id, pickedShotCount, trashShotCount]);

  useEffect(() => {
    let cancelled = false;
    const isNativeApp = isCapacitorNativeApp();
    let lastUpdateSyncAtMs = 0;
    const AUTO_SYNC_INTERVAL_MS = 15 * 60 * 1000;

    const runAutoUpdateSync = () => {
      if (cancelled || !isNativeApp) return;
      const now = Date.now();
      if (now - lastUpdateSyncAtMs < AUTO_SYNC_INTERVAL_MS) return;
      lastUpdateSyncAtMs = now;
      void checkForAppUpdate().then((res) => {
        if (!cancelled) {
          setLatestUpdateCheck(res);
        }
      });
    };

    const sweepTimer = window.setTimeout(() => {
      if (!cancelled) {
        void runCacheExpirySweep();
      }
    }, 9500);

    const updateTimer = isNativeApp
      ? window.setTimeout(() => {
          runAutoUpdateSync();
        }, 2500)
      : null;

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        runAutoUpdateSync();
      }
    };

    if (isNativeApp) {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      cancelled = true;
      window.clearTimeout(sweepTimer);
      if (updateTimer !== null) {
        window.clearTimeout(updateTimer);
      }
      if (isNativeApp) {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, []);

  useEffect(() => {
    const pingTimer = window.setTimeout(() => {
      void testFirestoreConnection();
    }, 1800);
    const syncUserCloudState = (uid: string) => {
      loadAllFolderSummaries(uid)
        .then((summaries) => setFolderSummaries(summaries))
        .catch(() => {
          // Structured error already logged by handleFirestoreError
        });
      loadGlobalCalibrationPreference(uid)
        .then((cloudCal) => {
          const localCal = globalCalibrationRef.current;
          const localHasData =
            Boolean(localCal.calibration) ||
            localCal.examples.length > 0 ||
            localCal.calibrationMode !== 'auto' ||
            localCal.manualThresholdPct !== 65;
          if (cloudCal) {
            const cloudHasData =
              Boolean(cloudCal.calibration) ||
              cloudCal.examples.length > 0 ||
              cloudCal.calibrationMode !== 'auto' ||
              cloudCal.manualThresholdPct !== 65;
            if (
              cloudHasData &&
              (!localHasData || cloudCal.updatedAtMs > localCal.updatedAtMs)
            ) {
              writeGlobalCalibrationState(cloudCal);
              setGlobalCalibrationState(cloudCal);
            } else if (
              localHasData &&
              localCal.updatedAtMs > cloudCal.updatedAtMs
            ) {
              void saveGlobalCalibrationPreference(uid, localCal).catch(
                () => {}
              );
            }
          } else if (localHasData) {
            void saveGlobalCalibrationPreference(uid, localCal).catch(
              () => {}
            );
          }
        })
        .catch(() => {
          // Non-fatal calibration sync error
        });
    };

    const unsubscribe = initAuth(
      (loggedUser, token) => {
        setUser(loggedUser);
        setRememberedEmail(loggedUser.email || getRememberedGoogleEmail());
        setAccessToken(token);
        setNeedsAuth(false);
        setAuthError(null);
        setAuthResolved(true);
        if (loggedUser.isFirebaseSynced) {
          syncUserCloudState(loggedUser.uid);
        }
      },
      (loggedUser) => {
        setUser(loggedUser);
        setRememberedEmail(loggedUser.email || getRememberedGoogleEmail());
        setAccessToken(null);
        setNeedsAuth(false);
        setAuthResolved(true);
        if (loggedUser.isFirebaseSynced) {
          syncUserCloudState(loggedUser.uid);
        }
      },
      () => {
        setUser(null);
        setAccessToken(null);
        setNeedsAuth(true);
        setAuthResolved(true);
        setFolderSummaries({});
        const current = activeFolderRef.current;
        if (current && (!current.sourceKind || current.sourceKind === 'drive')) {
          abortFolderStream();
          setActiveFolder(null);
          setFolderPhotos([]);
          setIsStudioOpen(false);
          setView((prev) =>
            prev === 'select' || prev === 'delete' ? 'drive' : prev
          );
        }
      }
    );
    return () => {
      window.clearTimeout(pingTimer);
      unsubscribe();
      abortFolderStream();
    };
  }, [abortFolderStream]);

  const performGoogleSignIn = useCallback(
    async (forceAccountSelect = false, navigateToDriveAfter = false) => {
      setIsSigningIn(true);
      setAuthError(null);
      try {
        const result = await googleSignIn({
          forceAccountSelect,
          loginHint: forceAccountSelect
            ? null
            : user?.email ?? rememberedEmail ?? undefined,
        });
        if (result) {
          setUser(result.user);
          setRememberedEmail(result.user.email || getRememberedGoogleEmail());
          setAccessToken(result.accessToken);
          setNeedsAuth(false);
          setAuthResolved(true);
          if (navigateToDriveAfter) {
            navigateToView('drive');
          }
          if (result.user.isFirebaseSynced) {
            loadAllFolderSummaries(result.user.uid)
              .then((summaries) => setFolderSummaries(summaries))
              .catch(() => {
                // Structured error already logged by handleFirestoreError
              });
          }
        }
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : t(
                'Přihlášení se nezdařilo. Zkuste to prosím znovu.',
                'Sign-in failed. Please try again.'
              );
        setAuthError(msg);
      } finally {
        setIsSigningIn(false);
      }
    },
    [user?.email, rememberedEmail, navigateToView, t]
  );

  const handleSignIn = useCallback(() => {
    void performGoogleSignIn(false, false);
  }, [performGoogleSignIn]);

  const handleSwitchGoogleAccount = useCallback(() => {
    void performGoogleSignIn(true, false);
  }, [performGoogleSignIn]);

  const handleSignOut = useCallback(async () => {
    const current = activeFolderRef.current;
    const isCurrentDrive =
      current && (!current.sourceKind || current.sourceKind === 'drive');
    if (isCurrentDrive) {
      abortFolderStream();
      clearMediaCache();
    }
    await logout();
    setUser(null);
    setRememberedEmail(null);
    setAccessToken(null);
    setNeedsAuth(true);
    setAuthResolved(true);
    setAuthError(null);
    setFolderSummaries({});

    if (isCurrentDrive) {
      setIsStudioOpen(false);
      setActiveFolder(null);
      setFolderPhotos([]);
      setMovedOutIds(new Set());
      setPickedFilesQueue([]);
      setPickedShotCount(0);
      setPickedThumbs({});
      setTrashFilesQueue([]);
      setTrashShotCount(0);
      setLastActionSummary(null);
      setIsLoadingMorePhotos(false);
      setLoadMoreError(null);
      setActiveFolderDecisions({});
      setActiveFolderShardMap({});
      setActiveFolderResumeTarget(null);
      setActiveFolderManualSeries([]);
      setIsDecisionsLoaded(false);
      resumeStateRef.current = null;
    }
  }, [abortFolderStream]);

  // Proactively silently refresh the native Android Google Drive OAuth token every 40 minutes
  // (and on reconnect/resume after >35 min) so culling 600+ photos never hits an expired 1-hour token.
  const lastDriveTokenRefreshAtRef = useRef<number>(Date.now());
  useEffect(() => {
    if (!accessToken) return;
    lastDriveTokenRefreshAtRef.current = Date.now();
    if (!window.FrameCullNative?.silentRefreshDriveToken) return;

    let cancelled = false;
    const maybeSilentRefresh = async (force: boolean) => {
      if (cancelled) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }
      const elapsed = Date.now() - lastDriveTokenRefreshAtRef.current;
      if (!force && elapsed < 35 * 60 * 1000) return;

      const refreshed = await trySilentNativeDriveRefresh(false);
      if (cancelled) return;
      if (refreshed?.accessToken) {
        lastDriveTokenRefreshAtRef.current = Date.now();
        if (refreshed.user) {
          setUser(refreshed.user);
        }
        setAccessToken((prev) =>
          prev === refreshed.accessToken ? prev : refreshed.accessToken
        );
        setNeedsAuth(false);
        setAuthError(null);
      }
    };

    const intervalId = window.setInterval(() => {
      void maybeSilentRefresh(true);
    }, 40 * 60 * 1000);

    const onOnline = () => {
      void maybeSilentRefresh(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void maybeSilentRefresh(false);
      }
    };

    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [accessToken]);

  const handleAuthExpired = useCallback(() => {
    void (async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        // Never wipe session or kick the user out of the studio while offline
        return;
      }

      const refreshed = await trySilentNativeDriveRefresh(true);
      if (refreshed?.accessToken) {
        lastDriveTokenRefreshAtRef.current = Date.now();
        if (refreshed.user) {
          setUser(refreshed.user);
        }
        setAccessToken(refreshed.accessToken);
        setNeedsAuth(false);
        setAuthError(null);
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }

      const current = activeFolderRef.current;
      const isCurrentDrive =
        !current?.sourceKind || current.sourceKind === 'drive';
      if (isCurrentDrive) {
        abortFolderStream();
        setIsLoadingPhotos(false);
        setIsLoadingMorePhotos(false);
        setIsStudioOpen(false);
        setView('drive');
      }
      clearAccessToken();
      setAccessToken(null);
      setAuthError(
        t(
          'Platnost přihlášení k Google Drive po hodině vypršela. Klepnutím obnovíte přístup bez ztráty rozpracovaných složek.',
          'Google Drive session expired after an hour. Tap to reconnect without losing your in-progress folders.'
        )
      );
    })();
  }, [abortFolderStream, t]);

  const startStreamFrom = useCallback(
    async (
      folder: DriveFolder,
      targetMode: WorkflowMode,
      startPageToken?: string,
      startPageNumber = 0,
      returnView?: AppView
    ) => {
      if (!accessToken) {
        handleAuthExpired();
        return;
      }

      abortFolderStream();
      const controller = new AbortController();
      folderStreamAbortRef.current = controller;

      const isInitial = startPageNumber === 0;
      if (isInitial) {
        markInteractionActive(380);
        setIsLoadingPhotos(true);
        setLoadingFolderId(folder.id);
        setFolderLoadError(null);
        setLastActionSummary(null);
        clearMediaCache();
      } else {
        setIsLoadingMorePhotos(true);
        setLoadMoreError(null);
      }

      let openedStudio = !isInitial;
      let pendingStreamBatch: DrivePhotoFile[] = [];
      let batchFlushTimer: number | null = null;

      const flushStreamBatch = () => {
        if (batchFlushTimer !== null) {
          window.clearTimeout(batchFlushTimer);
          batchFlushTimer = null;
        }
        if (pendingStreamBatch.length === 0) return;
        const toCommit = pendingStreamBatch;
        pendingStreamBatch = [];
        startTransition(() => {
          setFolderPhotos((prev) => [...prev, ...toCommit]);
        });
      };

      try {
        await streamPhotosInFolder(
          accessToken,
          folder.id,
          (batch, meta) => {
            if (controller.signal.aborted) return;

            resumeStateRef.current = {
              folderId: folder.id,
              nextPageToken: meta.nextPageToken,
              pageNumber: meta.pageNumber,
            };

            if (isInitial && meta.pageNumber === 1) {
              setActiveFolder({ ...folder, sourceKind: 'drive' });
              setFolderPhotos(batch);
              setMovedOutIds(new Set());
              setPickedFilesQueue([]);
              setPickedShotCount(0);
              setPickedThumbs({});
              setTrashFilesQueue([]);
              setTrashShotCount(0);
              setIsLoadingPhotos(false);
              setLoadingFolderId(null);
              setIsLoadingMorePhotos(meta.hasMore);
              recordWorkflowActivity(folder.id, targetMode);
              openStudio(targetMode, returnView ?? 'drive');
              openedStudio = true;
            } else {
              if (batch.length > 0) {
                pendingStreamBatch.push(...batch);
                if (!meta.hasMore || pendingStreamBatch.length >= 400) {
                  flushStreamBatch();
                } else if (batchFlushTimer === null) {
                  batchFlushTimer = window.setTimeout(() => {
                    batchFlushTimer = null;
                    if (!controller.signal.aborted) {
                      flushStreamBatch();
                    }
                  }, 180);
                }
              }
              if (!meta.hasMore) {
                flushStreamBatch();
              }
              setIsLoadingMorePhotos(meta.hasMore);
            }
          },
          {
            signal: controller.signal,
            startPageToken,
            startPageNumber,
          }
        );

        if (!controller.signal.aborted) {
          flushStreamBatch();
          setIsLoadingMorePhotos(false);
          if (!openedStudio) {
            setActiveFolder({ ...folder, sourceKind: 'drive' });
            setFolderPhotos([]);
            setMovedOutIds(new Set());
            setPickedFilesQueue([]);
            setPickedShotCount(0);
            setPickedThumbs({});
            setTrashFilesQueue([]);
            setTrashShotCount(0);
            recordWorkflowActivity(folder.id, targetMode);
            openStudio(targetMode, returnView ?? 'drive');
          }
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        flushStreamBatch();
        if (err instanceof AuthExpiredError) {
          handleAuthExpired();
          return;
        }
        const msg =
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se načíst fotografie ze složky.',
                'Could not load photos from this folder.'
              );
        if (!openedStudio) {
          setFolderLoadError(msg);
        } else {
          setLoadMoreError(msg);
        }
        setIsLoadingMorePhotos(false);
      } finally {
        if (batchFlushTimer !== null) {
          window.clearTimeout(batchFlushTimer);
          batchFlushTimer = null;
        }
        if (!controller.signal.aborted) {
          setIsLoadingPhotos(false);
          setLoadingFolderId(null);
        }
      }
    },
    [
      accessToken,
      abortFolderStream,
      handleAuthExpired,
      openStudio,
      recordWorkflowActivity,
      t,
    ]
  );

  const handleSelectFolder = useCallback(
    (
      folder: DriveFolder,
      mode: WorkflowMode,
      explicitTarget?: FolderResumeTarget
    ) => {
      markInteractionActive(380);
      const returnView = viewRef.current;

      const knownPath =
        folder.folderPath ||
        folderSummaries[folder.id]?.folderPath ||
        folderPathsCacheRef.current[folder.id];
      const enrichedFolder: DriveFolder = knownPath
        ? { ...folder, folderPath: knownPath }
        : folder;
      if (knownPath) {
        rememberFolderPath(folder.id, knownPath);
      } else if (accessToken) {
        void resolveDriveFolderPath(accessToken, folder.id)
          .then((resolvedPath) => {
            if (!resolvedPath) return;
            rememberFolderPath(folder.id, resolvedPath);
            setActiveFolder((prev) =>
              prev && prev.id === folder.id && !prev.folderPath
                ? { ...prev, folderPath: resolvedPath }
                : prev
            );
            setFolderSummaries((prev) => {
              const existing = prev[folder.id];
              if (!existing || existing.folderPath) return prev;
              return {
                ...prev,
                [folder.id]: { ...existing, folderPath: resolvedPath },
              };
            });
          })
          .catch(() => {
            // Non-fatal path lookup failure
          });
      }

      if (
        activeFolder &&
        activeFolder.id === folder.id &&
        (!activeFolder.sourceKind || activeFolder.sourceKind === 'drive') &&
        folderPhotos.length > 0 &&
        !isLoadingPhotos
      ) {
        if (knownPath && !activeFolder.folderPath) {
          setActiveFolder((prev) =>
            prev && prev.id === folder.id
              ? { ...prev, folderPath: knownPath }
              : prev
          );
        }
        if (explicitTarget) {
          setActiveFolderResumeTarget(explicitTarget);
        } else {
          const latestPos = readLocalResumePosition(folder.id);
          if (latestPos) {
            setActiveFolderResumeTarget((prev) =>
              pickNewerResumeTarget(prev, latestPos)
            );
          }
        }
        recordWorkflowActivity(folder.id, mode);
        openStudio(mode, returnView);
        return;
      }

      resumeStateRef.current = null;
      setLoadMoreError(null);
      setActiveFolderDecisions({});
      setActiveFolderShardMap({});
      setActiveFolderManualSeries([]);
      setIsDecisionsLoaded(false);

      const localPos = readLocalResumePosition(folder.id);
      const summary = folderSummaries[folder.id];
      const summaryPos: FolderResumeTarget | null =
        summary && (summary.lastShotId || summary.lastShotName)
          ? {
              shotId: summary.lastShotId,
              fileName: summary.lastShotName,
              stem: summary.lastShotName
                ? getFileStem(summary.lastShotName)
                : undefined,
              updatedAtMs: summary.updatedAtMs || 0,
            }
          : null;
      const initialResume =
        explicitTarget ?? pickNewerResumeTarget(localPos, summaryPos);
      setActiveFolderResumeTarget(initialResume);

      const mergeManualLists = (
        a: ManualLockedSeries[],
        b: ManualLockedSeries[]
      ): ManualLockedSeries[] => {
        const byId = new Map<string, ManualLockedSeries>();
        for (const item of [...a, ...b]) {
          const prev = byId.get(item.id);
          if (!prev || (item.updatedAtMs || 0) >= (prev.updatedAtMs || 0)) {
            byId.set(item.id, item);
          }
        }
        return Array.from(byId.values());
      };

      const loadSeq = ++decisionsLoadSeqRef.current;
      if (user?.uid && user.isFirebaseSynced) {
        Promise.all([
          loadFolderDecisions(user.uid, folder.id),
          loadFolderManualSeries(user.uid, folder.id).catch(() => []),
          loadLocalManualSeries(folder.id).catch(() => []),
        ])
          .then(
            ([
              {
                entries,
                shardMap,
                lastShotId,
                lastShotName,
                folderUpdatedAtMs,
              },
              cloudManual,
              localManual,
            ]) => {
              if (decisionsLoadSeqRef.current !== loadSeq) return;
              if (!explicitTarget) {
                const cloudPos: FolderResumeTarget | null =
                  lastShotId || lastShotName
                    ? {
                        shotId: lastShotId,
                        fileName: lastShotName,
                        stem: lastShotName
                          ? getFileStem(lastShotName)
                          : undefined,
                        updatedAtMs: folderUpdatedAtMs || 0,
                      }
                    : null;
                setActiveFolderResumeTarget(
                  pickNewerResumeTarget(initialResume, cloudPos)
                );
              }
              setActiveFolderDecisions(entries);
              setActiveFolderShardMap(shardMap);
              setActiveFolderManualSeries(
                mergeManualLists(localManual, cloudManual)
              );
              setIsDecisionsLoaded(true);
            }
          )
          .catch(() => {
            if (decisionsLoadSeqRef.current !== loadSeq) return;
            setIsDecisionsLoaded(true);
          });
      } else {
        loadLocalFolderSession(folder.id)
          .then((session) => {
            if (decisionsLoadSeqRef.current !== loadSeq) return;
            if (!explicitTarget) {
              const idbPos: FolderResumeTarget | null =
                session.lastShotId || session.lastShotName
                  ? {
                      shotId: session.lastShotId,
                      fileName: session.lastShotName,
                      stem: session.lastShotName
                        ? getFileStem(session.lastShotName)
                        : undefined,
                      updatedAtMs: session.updatedAtMs || 0,
                    }
                  : null;
              setActiveFolderResumeTarget(
                pickNewerResumeTarget(initialResume, idbPos)
              );
            }
            setActiveFolderDecisions(session.entries);
            setActiveFolderShardMap({});
            setActiveFolderManualSeries(session.manualSeries || []);
            setIsDecisionsLoaded(true);
          })
          .catch(() => {
            if (decisionsLoadSeqRef.current !== loadSeq) return;
            setIsDecisionsLoaded(true);
          });
      }

      void startStreamFrom(enrichedFolder, mode, undefined, 0, returnView);
    },
    [
      accessToken,
      activeFolder,
      folderPhotos.length,
      isLoadingPhotos,
      openStudio,
      recordWorkflowActivity,
      rememberFolderPath,
      startStreamFrom,
      user?.uid,
      user?.isFirebaseSynced,
      folderSummaries,
    ]
  );

  const handleStartLocalStream = useCallback(
    async (
      starter: LocalStreamStarter,
      mode: WorkflowMode,
      explicitTarget?: FolderResumeTarget
    ) => {
      markInteractionActive(380);
      const returnView = viewRef.current;
      abortFolderStream();
      const controller = new AbortController();
      folderStreamAbortRef.current = controller;

      clearMediaCache();
      resumeStateRef.current = null;
      setIsLoadingPhotos(true);
      setIsLoadingMorePhotos(false);
      setLoadingFolderId(null);
      setFolderLoadError(null);
      setLoadMoreError(null);
      setLastActionSummary(null);

      let openedStudio = false;
      let pendingStreamBatch: DrivePhotoFile[] = [];
      let batchFlushTimer: number | null = null;

      const flushStreamBatch = () => {
        if (batchFlushTimer !== null) {
          window.clearTimeout(batchFlushTimer);
          batchFlushTimer = null;
        }
        if (pendingStreamBatch.length === 0) return;
        const toCommit = pendingStreamBatch;
        pendingStreamBatch = [];
        startTransition(() => {
          setFolderPhotos((prev) => [...prev, ...toCommit]);
        });
      };

      try {
        await starter.launch((folder, batch, meta) => {
          if (controller.signal.aborted) return;

          if (meta.pageNumber === 1) {
            setActiveFolderDecisions({});
            setActiveFolderShardMap({});
            setActiveFolderManualSeries([]);
            setIsDecisionsLoaded(false);

            const localPos = readLocalResumePosition(folder.id);
            setActiveFolderResumeTarget(explicitTarget ?? localPos);

            const loadSeq = ++decisionsLoadSeqRef.current;
            loadLocalFolderSession(folder.id)
              .then((session) => {
                if (decisionsLoadSeqRef.current !== loadSeq) return;
                if (!explicitTarget) {
                  const idbPos: FolderResumeTarget | null =
                    session.lastShotId || session.lastShotName
                      ? {
                          shotId: session.lastShotId,
                          fileName: session.lastShotName,
                          stem: session.lastShotName
                            ? getFileStem(session.lastShotName)
                            : undefined,
                          updatedAtMs: session.updatedAtMs || 0,
                        }
                      : null;
                  setActiveFolderResumeTarget(
                    pickNewerResumeTarget(localPos, idbPos)
                  );
                }
                setActiveFolderDecisions(session.entries);
                setActiveFolderShardMap({});
                setActiveFolderManualSeries(session.manualSeries || []);
                setIsDecisionsLoaded(true);
              })
              .catch(() => {
                if (decisionsLoadSeqRef.current !== loadSeq) return;
                setIsDecisionsLoaded(true);
              });

            const resolvedLocalPath =
              folder.folderPath || folderPathsCacheRef.current[folder.id];
            const folderWithPath = resolvedLocalPath
              ? { ...folder, folderPath: resolvedLocalPath }
              : folder;
            if (resolvedLocalPath) {
              rememberFolderPath(folder.id, resolvedLocalPath);
            }

            setActiveFolder(folderWithPath);
            setFolderPhotos(batch);
            setMovedOutIds(new Set());
            setPickedFilesQueue([]);
            setPickedShotCount(0);
            setPickedThumbs({});
            setTrashFilesQueue([]);
            setTrashShotCount(0);
            setIsLoadingPhotos(false);
            setIsLoadingMorePhotos(meta.hasMore);
            recordWorkflowActivity(folder.id, mode);
            openStudio(mode, returnView);
            openedStudio = true;
          } else {
            if (batch.length > 0) {
              pendingStreamBatch.push(...batch);
              if (!meta.hasMore || pendingStreamBatch.length >= 400) {
                flushStreamBatch();
              } else if (batchFlushTimer === null) {
                batchFlushTimer = window.setTimeout(() => {
                  batchFlushTimer = null;
                  if (!controller.signal.aborted) {
                    flushStreamBatch();
                  }
                }, 180);
              }
            }
            if (!meta.hasMore) {
              flushStreamBatch();
            }
            setIsLoadingMorePhotos(meta.hasMore);
          }
        }, controller.signal);

        if (!controller.signal.aborted) {
          flushStreamBatch();
          setIsLoadingMorePhotos(false);
          if (!openedStudio) {
            setActiveFolderDecisions({});
            setActiveFolderShardMap({});
            setActiveFolderResumeTarget(explicitTarget ?? null);
            setIsDecisionsLoaded(true);
            const emptyId = `local-empty:${starter.folderName}`;
            setActiveFolder({
              id: emptyId,
              name: starter.folderName,
              sourceKind: 'local-file',
              capabilities: {
                sourceKind: 'local-file',
                canTrashSubfolder: false,
                canPermanentDelete: false,
                isReadOnlyFallback: true,
                supportsDirectoryPicker: false,
              },
            });
            setFolderPhotos([]);
            setMovedOutIds(new Set());
            setPickedFilesQueue([]);
            setPickedShotCount(0);
            setPickedThumbs({});
            setTrashFilesQueue([]);
            setTrashShotCount(0);
            recordWorkflowActivity(emptyId, mode);
            openStudio(mode, returnView);
          }
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        flushStreamBatch();
        const msg =
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se načíst fotografie z vybrané složky.',
                'Could not load photos from the selected folder.'
              );
        if (!openedStudio) {
          setFolderLoadError(msg);
        } else {
          setLoadMoreError(msg);
        }
        setIsLoadingMorePhotos(false);
      } finally {
        if (batchFlushTimer !== null) {
          window.clearTimeout(batchFlushTimer);
          batchFlushTimer = null;
        }
        if (!controller.signal.aborted) {
          setIsLoadingPhotos(false);
          setLoadingFolderId(null);
        }
      }
    },
    [
      abortFolderStream,
      openStudio,
      recordWorkflowActivity,
      rememberFolderPath,
      t,
    ]
  );

  const handleRemoveInProgressFolder = useCallback(
    async ({
      folderId,
      folderName,
      source,
      mode,
      hasOtherModeProgress,
    }: {
      folderId: string;
      folderName: string;
      source: 'local' | 'drive';
      mode: WorkflowMode;
      hasOtherModeProgress: boolean;
    }) => {
      const scope = hasOtherModeProgress
        ? mode === 'delete'
          ? 'all-delete'
          : 'all-select'
        : 'everything';

      setWorkflowActivities(
        clearFolderWorkflowActivity(
          folderId,
          hasOtherModeProgress ? mode : undefined
        )
      );
      if (scope === 'everything') {
        const nextPaths = removeCachedFolderPath(folderId);
        folderPathsCacheRef.current = nextPaths;
        setFolderPathsCache(nextPaths);
      }

      if (source === 'drive') {
        if (scope === 'everything') {
          setFolderSummaries((prev) => {
            const next = { ...prev };
            delete next[folderId];
            return next;
          });
        }
        if (user?.isFirebaseSynced && user.uid) {
          try {
            const updated = await resetDriveFolderByScope({
              userId: user.uid,
              folderId,
              folderName,
              scope,
            });
            setFolderSummaries((prev) => {
              const next = { ...prev };
              if (updated) {
                next[folderId] = updated;
              } else {
                delete next[folderId];
              }
              return next;
            });
          } catch {
            // Ignore background removal error
          }
        }
      } else {
        if (scope === 'everything') {
          await Promise.all([
            removeSavedLocalFolderEntry(folderId),
            window.FrameCullNative?.forgetPersistedFolder?.(folderId),
          ]);
        } else {
          await resetLocalFolderByScope({ folderId, folderName, scope });
        }
        await refreshLocalSummaries();
      }

      if (activeFolderRef.current?.id === folderId) {
        if (scope === 'everything') {
          abortFolderStream();
          setIsStudioOpen(false);
          setActiveFolder(null);
          setFolderPhotos([]);
          setMovedOutIds(new Set());
          setPickedFilesQueue([]);
          setPickedShotCount(0);
          setPickedThumbs({});
          setTrashFilesQueue([]);
          setTrashShotCount(0);
          setActiveFolderDecisions({});
          setActiveFolderShardMap({});
          setActiveFolderResumeTarget(null);
          setActiveFolderManualSeries([]);
          setIsDecisionsLoaded(false);
          resumeStateRef.current = null;
        } else {
          setActiveFolderDecisions((prev) =>
            applyPartialResetToEntries(prev, scope).nextEntries
          );
          if (mode === 'select') {
            setPickedFilesQueue([]);
            setPickedShotCount(0);
          } else {
            setTrashFilesQueue([]);
            setTrashShotCount(0);
          }
        }
      }
    },
    [abortFolderStream, refreshLocalSummaries, user?.isFirebaseSynced, user?.uid]
  );

  const handleRetryLoadMore = useCallback(() => {
    const resume = resumeStateRef.current;
    if (!activeFolder || !resume || resume.folderId !== activeFolder.id) return;
    if (!resume.nextPageToken) return;
    const currentMode: WorkflowMode = view === 'delete' ? 'delete' : 'select';
    void startStreamFrom(
      activeFolder,
      currentMode,
      resume.nextPageToken,
      resume.pageNumber
    );
  }, [activeFolder, startStreamFrom, view]);

  const handleRequestFinishSelection = useCallback(
    (
      pickedFiles: DrivePhotoFile[],
      shotCount: number,
      thumbnails: Record<string, string>,
      options?: {
        initialDestinationMode?: ExportDestinationMode;
        selectionKind?: ExportSelectionKind;
      }
    ) => {
      if (pickedFiles.length === 0) return;
      try {
        window.history.pushState({ finishModal: 'selectra' }, '');
      } catch {
        // Ignore history restrictions
      }
      setFinishState({
        isOpen: true,
        files: pickedFiles,
        shotCount,
        thumbnails,
        initialDestinationMode: options?.initialDestinationMode || 'subfolder',
        selectionKind: options?.selectionKind || 'picked',
      });
    },
    []
  );

  const activeFolderIdRef = useRef<string | null>(null);
  activeFolderIdRef.current = activeFolder?.id ?? null;

  const appendMovedOutIds = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setMovedOutIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of ids) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const mergeNativeAndLocalTasks = useCallback(
    (nativeTasks: BackgroundTaskItem[]) => {
      setBackgroundTasks((prev) => {
        const localOnly = prev.filter((item) => !item.nativeManaged);
        return [...nativeTasks, ...localOnly];
      });
    },
    []
  );

  const syncProcessedForActiveFolder = useCallback(
    (
      tasks: BackgroundTaskItem[],
      meta?: {
        kind?: string;
        folderId?: string;
        chunkProcessedIds?: string[];
      }
    ) => {
      const currentFolderId = activeFolderIdRef.current;
      if (!currentFolderId) return;

      const idsToRemove: string[] = [];
      if (
        meta?.chunkProcessedIds &&
        meta.chunkProcessedIds.length > 0 &&
        meta.folderId === currentFolderId &&
        (meta.kind === 'delete-trash' ||
          meta.kind === 'delete-permanent' ||
          meta.kind === 'export-move')
      ) {
        idsToRemove.push(...meta.chunkProcessedIds);
      }

      for (const task of tasks) {
        if (
          task.folderId === currentFolderId &&
          (task.kind === 'delete-trash' ||
            task.kind === 'delete-permanent' ||
            task.kind === 'export-move') &&
          task.processedIds &&
          task.processedIds.length > 0
        ) {
          idsToRemove.push(...task.processedIds);
        }
      }

      if (idsToRemove.length > 0) {
        appendMovedOutIds(idsToRemove);
      }
    },
    [appendMovedOutIds]
  );

  const refreshNativeBackgroundJobs = useCallback(async () => {
    const native = window.FrameCullNative;
    if (!native?.getBackgroundJobs) return;
    try {
      const records = await native.getBackgroundJobs();
      if (!Array.isArray(records)) return;
      const mapped = records.map(mapNativeRecordToBackgroundTask);
      mergeNativeAndLocalTasks(mapped);
      syncProcessedForActiveFolder(mapped);
    } catch {
      // Ignore transient bridge errors; keep existing tasks intact
    }
  }, [mergeNativeAndLocalTasks, syncProcessedForActiveFolder]);

  const requestNotificationPermissionNonBlocking = useCallback(() => {
    if (notificationPermissionRequestedRef.current) return;
    const native = window.FrameCullNative;
    if (!native?.ensureNotificationPermission) return;
    notificationPermissionRequestedRef.current = true;
    void native.ensureNotificationPermission().catch(() => {
      notificationPermissionRequestedRef.current = false;
    });
  }, []);

  const openSharedNativeSession = useCallback(
    (session: NativePickResult) => {
      setIsImportingSharedMedia(false);
      setFolderLoadError(null);
      setBgStartedNotice(null);
      setFinishState({
        isOpen: false,
        files: [],
        shotCount: 0,
        thumbnails: {},
        initialDestinationMode: 'subfolder',
        selectionKind: 'picked',
      });
      setFinishTrashState({
        isOpen: false,
        files: [],
        shotCount: 0,
        thumbnails: {},
      });
      const fallbackName =
        session.sourceFolderName && session.sourceFolderName.trim().length > 0
          ? t(
              `Sdílené · ${session.sourceFolderName.trim()}`,
              `Shared · ${session.sourceFolderName.trim()}`
            )
          : session.folderName || t('Sdílené fotky', 'Shared photos');
      void handleStartLocalStream(
        {
          folderName: fallbackName,
          launch: (onBatch, signal) =>
            streamAndroidNativePickResult(session, onBatch, signal),
        },
        'select'
      );
    },
    [handleStartLocalStream, t]
  );

  // Sync persisted native Android background tasks, live updates, movedOutIds, notification deep-links, and incoming Gallery shares
  useEffect(() => {
    let cancelled = false;
    let unsubscribeNative: (() => void) | null = null;

    const openProcessesSection = () => {
      setView('menu');
      void refreshNativeBackgroundJobs();
      window.setTimeout(() => {
        const el = document.getElementById('menu-processes-section');
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
    };

    const consumePendingShareIfAny = async () => {
      if (cancelled || sharedConsumeInFlightRef.current) return;
      const nativeBridge = window.FrameCullNative;
      if (!nativeBridge?.consumePendingSharedSession) return;
      sharedConsumeInFlightRef.current = true;
      try {
        const session = await nativeBridge.consumePendingSharedSession();
        if (cancelled) return;
        if (session && Array.isArray(session.files) && session.files.length > 0) {
          openSharedNativeSession(session);
        } else {
          setIsImportingSharedMedia(false);
        }
      } catch {
        if (!cancelled) {
          setIsImportingSharedMedia(false);
        }
      } finally {
        sharedConsumeInFlightRef.current = false;
      }
    };

    const handleOpenProcessesEvent = () => {
      openProcessesSection();
    };
    const handleSharedMediaLoadingEvent = () => {
      if (!cancelled) {
        setIsImportingSharedMedia(true);
      }
    };
    const handleSharedMediaReadyEvent = () => {
      void consumePendingShareIfAny();
    };
    const handleSharedMediaEmptyEvent = () => {
      if (!cancelled) {
        setIsImportingSharedMedia(false);
        setFolderLoadError(
          t(
            'Sdílený výběr neobsahuje žádné podporované fotografie.',
            'The shared selection does not contain any supported photos.'
          )
        );
      }
    };

    window.addEventListener('selectraOpenProcesses', handleOpenProcessesEvent);
    window.addEventListener(
      'selectraSharedMediaLoading',
      handleSharedMediaLoadingEvent
    );
    window.addEventListener(
      'selectraSharedMedia',
      handleSharedMediaReadyEvent
    );
    window.addEventListener(
      'selectraSharedMediaEmpty',
      handleSharedMediaEmptyEvent
    );

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void refreshNativeBackgroundJobs();
        void consumePendingShareIfAny();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    void refreshNativeBackgroundJobs();
    void consumePendingShareIfAny();

    const native = window.FrameCullNative;
    if (native?.onBackgroundJobsUpdated) {
      void native
        .onBackgroundJobsUpdated((event) => {
          if (cancelled) return;
          if (!Array.isArray(event?.jobs)) return;
          const mapped = event.jobs.map(mapNativeRecordToBackgroundTask);
          mergeNativeAndLocalTasks(mapped);
          syncProcessedForActiveFolder(mapped, event.meta);
        })
        .then((unsub) => {
          if (cancelled) {
            unsub();
          } else {
            unsubscribeNative = unsub;
          }
        });
    }

    if (native?.consumePendingOpenTab) {
      void native.consumePendingOpenTab().then((pendingTab) => {
        if (!cancelled && pendingTab === 'menu_processes') {
          openProcessesSection();
        }
      });
    }

    return () => {
      cancelled = true;
      window.removeEventListener(
        'selectraOpenProcesses',
        handleOpenProcessesEvent
      );
      window.removeEventListener(
        'selectraSharedMediaLoading',
        handleSharedMediaLoadingEvent
      );
      window.removeEventListener(
        'selectraSharedMedia',
        handleSharedMediaReadyEvent
      );
      window.removeEventListener(
        'selectraSharedMediaEmpty',
        handleSharedMediaEmptyEvent
      );
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      if (unsubscribeNative) {
        unsubscribeNative();
      }
    };
  }, [
    mergeNativeAndLocalTasks,
    syncProcessedForActiveFolder,
    refreshNativeBackgroundJobs,
    openSharedNativeSession,
    t,
  ]);

  // Always re-sync native background processes when user opens Menu → Procesy
  useEffect(() => {
    if (view === 'menu') {
      void refreshNativeBackgroundJobs();
    }
  }, [view, refreshNativeBackgroundJobs]);

  // Also sync any deletions/moves completed while the app was closed when switching folders
  useEffect(() => {
    if (!activeFolder?.id) return;
    const idsToRemove: string[] = [];
    for (const task of backgroundTasks) {
      if (
        task.folderId === activeFolder.id &&
        (task.kind === 'delete-trash' ||
          task.kind === 'delete-permanent' ||
          task.kind === 'export-move') &&
        task.processedIds &&
        task.processedIds.length > 0
      ) {
        idsToRemove.push(...task.processedIds);
      }
    }
    if (idsToRemove.length > 0) {
      appendMovedOutIds(idsToRemove);
    }
  }, [activeFolder?.id, backgroundTasks, appendMovedOutIds]);

  const handleCancelBackgroundTask = useCallback((taskId: string) => {
    const native = window.FrameCullNative;
    if (native?.cancelBackgroundJob) {
      void native.cancelBackgroundJob(taskId);
    }
    setBackgroundTasks((prev) =>
      prev.map((item) =>
        item.id === taskId && !item.nativeManaged
          ? {
              ...item,
              status: 'cancelled',
              completedAtMs: Date.now(),
              summaryMessage: isEn ? 'Cancelled by user.' : 'Zrušeno uživatelem.',
            }
          : item
      )
    );
  }, [isEn]);

  const handleRetryBackgroundTask = useCallback(
    (taskId: string) => {
      const native = window.FrameCullNative;
      if (native?.retryBackgroundJob) {
        const photosSession = getCachedGooglePhotosSession();
        void native.retryBackgroundJob(taskId, {
          driveAccessToken: accessToken,
          photosAccessToken: photosSession?.accessToken ?? null,
        });
      }
    },
    [accessToken]
  );

  const handleClearCompletedBackgroundTasks = useCallback(() => {
    const native = window.FrameCullNative;
    if (native?.clearCompletedBackgroundJobs) {
      void native.clearCompletedBackgroundJobs().then((remaining) => {
        const mapped = remaining.map(mapNativeRecordToBackgroundTask);
        setBackgroundTasks((prev) => {
          const activeLocal = prev.filter(
            (item) => !item.nativeManaged && isBackgroundTaskActive(item.status)
          );
          return [...mapped, ...activeLocal];
        });
      });
      return;
    }
    setBackgroundTasks((prev) =>
      prev.filter((item) => isBackgroundTaskActive(item.status))
    );
  }, []);

  const handleStartBackgroundDelete = useCallback(
    (params: {
      files: DrivePhotoFile[];
      executionMode: TrashExecutionMode;
    }) => {
      const { files, executionMode } = params;
      if (files.length === 0) return;

      const native = window.FrameCullNative;
      const nativeSpec = buildNativeDeleteJobSpec({
        folder: activeFolder,
        files,
        executionMode,
        accessToken,
        accountEmail: user?.email || rememberedEmail,
        lang,
      });

      const startedKind: BackgroundTaskKind =
        executionMode === 'permanent' ? 'delete-permanent' : 'delete-trash';
      const activeNow = backgroundTasksRef.current.filter((item) =>
        isBackgroundTaskActive(item.status)
      );
      const isQueuedBehindActive = activeNow.length > 0;
      const queuePosition = isQueuedBehindActive
        ? activeNow.filter((item) => item.status === 'queued').length + 1
        : 0;

      setBgStartedNotice({
        kind: startedKind,
        title: isQueuedBehindActive
          ? executionMode === 'permanent'
            ? isEn
              ? 'Permanent deletion queued'
              : 'Trvalé mazání přidáno do fronty'
            : isEn
              ? 'Move to Trash queued'
              : 'Přesun do koše přidán do fronty'
          : executionMode === 'permanent'
            ? isEn
              ? 'Permanent deletion started'
              : 'Trvalé mazání začalo'
            : isEn
              ? 'Moving to Trash started'
              : 'Přesun do koše začal',
        subtitle: activeFolder?.name,
        count: files.length,
        queued: isQueuedBehindActive,
        queuePosition,
      });

      if (native?.enqueueBackgroundJob && nativeSpec) {
        const optimisticId = `opt-del-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setBackgroundTasks((prev) => [
          {
            id: optimisticId,
            kind: startedKind,
            sourceKind: nativeSpec.sourceKind,
            folderId: activeFolder?.id,
            title: nativeSpec.title,
            subtitle: nativeSpec.subtitle,
            done: 0,
            total: files.length,
            status: 'queued',
            statusDetail: isQueuedBehindActive
              ? isEn
                ? 'Queued behind active task…'
                : 'Čeká ve frontě na dokončení aktuálního procesu…'
              : isEn
                ? 'Starting…'
                : 'Spouštím…',
            failedItems: [],
            createdAtMs: Date.now(),
            nativeManaged: true,
          },
          ...prev,
        ]);

        requestNotificationPermissionNonBlocking();

        void (async () => {
          try {
            const created = await native.enqueueBackgroundJob!(nativeSpec);
            const mapped = mapNativeRecordToBackgroundTask(created);
            setBackgroundTasks((prev) => {
              const withoutOpt = prev.filter((item) => item.id !== optimisticId);
              if (withoutOpt.some((item) => item.id === mapped.id)) {
                return withoutOpt;
              }
              return [mapped, ...withoutOpt];
            });
          } catch (err: unknown) {
            const msg =
              err instanceof Error
                ? err.message
                : isEn
                  ? 'Background delete failed to start.'
                  : 'Nepodařilo se spustit mazání na pozadí.';
            setBackgroundTasks((prev) =>
              prev.filter((item) => item.id !== optimisticId)
            );
            setBgStartedNotice(null);
            setLastActionSummary(msg);
          }
        })();
        return;
      }

      // Fallback JS runner when native foreground service is unavailable
      const taskId = `del-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const isPermanent = executionMode === 'permanent';
      const title = isPermanent
        ? isEn
          ? `Deleting permanently (${formatNumber(files.length)})`
          : `Trvalé smazání (${formatNumber(files.length)})`
        : isEn
          ? `Moving to Trash (${formatNumber(files.length)})`
          : `Přesun do koše (${formatNumber(files.length)})`;

      setBackgroundTasks((prev) => [
        {
          id: taskId,
          kind: isPermanent ? 'delete-permanent' : 'delete-trash',
          folderId: activeFolder?.id,
          title,
          subtitle: activeFolder?.name,
          done: 0,
          total: files.length,
          status: 'running',
          failedItems: [],
          createdAtMs: Date.now(),
        },
        ...prev.slice(0, 19),
      ]);

      void runBackgroundDeleteJob(
        {
          folder: activeFolder,
          files,
          executionMode,
          accessToken,
          lang,
        },
        {
          onProgress: (done, total) => {
            setBackgroundTasks((prev) =>
              prev.map((item) =>
                item.id === taskId ? { ...item, done, total } : item
              )
            );
          },
          onChunkProcessed: (chunkIds) => {
            appendMovedOutIds(chunkIds);
          },
          onAuthExpired: handleAuthExpired,
        }
      )
        .then((outcome) => {
          const hasErrors = outcome.failedItems.length > 0;
          const status = hasErrors
            ? outcome.processedIds.length > 0
              ? 'partial'
              : 'error'
            : 'done';
          setBackgroundTasks((prev) =>
            prev.map((item) =>
              item.id === taskId
                ? {
                    ...item,
                    done: item.total,
                    status,
                    summaryMessage: outcome.summaryMessage,
                    failedItems: outcome.failedItems,
                    processedIds: outcome.processedIds,
                    completedAtMs: Date.now(),
                  }
                : item
            )
          );
          if (outcome.processedIds.length > 0) {
            setLastActionSummary(outcome.summaryMessage);
          }
        })
        .catch((err: unknown) => {
          const msg =
            err instanceof Error
              ? err.message
              : isEn
                ? 'Background delete failed.'
                : 'Mazání na pozadí selhalo.';
          setBackgroundTasks((prev) =>
            prev.map((item) =>
              item.id === taskId
                ? {
                    ...item,
                    status: 'error',
                    summaryMessage: msg,
                    completedAtMs: Date.now(),
                  }
                : item
            )
          );
        });
    },
    [
      activeFolder,
      accessToken,
      user?.email,
      rememberedEmail,
      lang,
      isEn,
      formatNumber,
      appendMovedOutIds,
      handleAuthExpired,
      requestNotificationPermissionNonBlocking,
    ]
  );

  const handleStartBackgroundTransfer = useCallback(
    (params: BackgroundTransferJobParams) => {
      if (params.files.length === 0) return;

      const native = window.FrameCullNative;
      const nativeSpec = buildNativeTransferJobSpec({
        transfer: params,
        accountEmail: user?.email || rememberedEmail,
      });

      const startedKind: BackgroundTaskKind =
        params.transferMode === 'move' ? 'export-move' : 'export-copy';
      const activeNow = backgroundTasksRef.current.filter((item) =>
        isBackgroundTaskActive(item.status)
      );
      const isQueuedBehindActive = activeNow.length > 0;
      const queuePosition = isQueuedBehindActive
        ? activeNow.filter((item) => item.status === 'queued').length + 1
        : 0;

      setBgStartedNotice({
        kind: startedKind,
        title: isQueuedBehindActive
          ? params.transferMode === 'move'
            ? isEn
              ? 'Move queued'
              : 'Přesun přidán do fronty'
            : isEn
              ? 'Copy queued'
              : 'Kopírování přidáno do fronty'
          : params.transferMode === 'move'
            ? isEn
              ? 'Moving photos started'
              : 'Přesun fotek začal'
            : isEn
              ? 'Copying photos started'
              : 'Kopírování fotek začalo',
        subtitle: params.targetDisplayLabel,
        count: params.files.length,
        queued: isQueuedBehindActive,
        queuePosition,
      });

      if (native?.enqueueBackgroundJob && nativeSpec) {
        const optimisticId = `opt-exp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setBackgroundTasks((prev) => [
          {
            id: optimisticId,
            kind: startedKind,
            sourceKind: nativeSpec.sourceKind,
            folderId: params.folder?.id,
            title: nativeSpec.title,
            subtitle: nativeSpec.subtitle,
            done: 0,
            total: params.files.length,
            status: 'queued',
            statusDetail: isQueuedBehindActive
              ? isEn
                ? 'Queued behind active task…'
                : 'Čeká ve frontě na dokončení aktuálního procesu…'
              : isEn
                ? 'Starting…'
                : 'Spouštím…',
            failedItems: [],
            createdAtMs: Date.now(),
            nativeManaged: true,
          },
          ...prev,
        ]);

        requestNotificationPermissionNonBlocking();

        void (async () => {
          try {
            const created = await native.enqueueBackgroundJob!(nativeSpec);
            const mapped = mapNativeRecordToBackgroundTask(created);
            setBackgroundTasks((prev) => {
              const withoutOpt = prev.filter((item) => item.id !== optimisticId);
              if (withoutOpt.some((item) => item.id === mapped.id)) {
                return withoutOpt;
              }
              return [mapped, ...withoutOpt];
            });
          } catch (err: unknown) {
            const msg =
              err instanceof Error
                ? err.message
                : isEn
                  ? 'Background transfer failed to start.'
                  : 'Nepodařilo se spustit přenos na pozadí.';
            setBackgroundTasks((prev) =>
              prev.filter((item) => item.id !== optimisticId)
            );
            setBgStartedNotice(null);
            setLastActionSummary(msg);
          }
        })();
        return;
      }

      const taskId = `exp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const isMove = params.transferMode === 'move';
      const title = isMove
        ? isEn
          ? `Moving to "${params.cleanFolderName}"`
          : `Přesun do „${params.cleanFolderName}“`
        : isEn
          ? `Copying to "${params.cleanFolderName}"`
          : `Kopie do „${params.cleanFolderName}“`;

      setBackgroundTasks((prev) => [
        {
          id: taskId,
          kind: isMove ? 'export-move' : 'export-copy',
          folderId: params.folder?.id,
          title,
          subtitle: params.targetDisplayLabel,
          done: 0,
          total: params.files.length,
          status: 'running',
          failedItems: [],
          createdAtMs: Date.now(),
        },
        ...prev.slice(0, 19),
      ]);

      void runBackgroundTransferJob(params, {
        onProgress: (done, total) => {
          setBackgroundTasks((prev) =>
            prev.map((item) =>
              item.id === taskId ? { ...item, done, total } : item
            )
          );
        },
        onChunkProcessed: (chunkIds) => {
          if (isMove) appendMovedOutIds(chunkIds);
        },
        onAuthExpired: handleAuthExpired,
      })
        .then((outcome) => {
          const hasErrors = outcome.failedItems.length > 0;
          const status = hasErrors
            ? outcome.processedIds.length > 0
              ? 'partial'
              : 'error'
            : 'done';
          setBackgroundTasks((prev) =>
            prev.map((item) =>
              item.id === taskId
                ? {
                    ...item,
                    done: item.total,
                    status,
                    summaryMessage: outcome.summaryMessage,
                    failedItems: outcome.failedItems,
                    processedIds: outcome.processedIds,
                    completedAtMs: Date.now(),
                  }
                : item
            )
          );
          if (outcome.processedIds.length > 0) {
            setLastActionSummary(outcome.summaryMessage);
          }
        })
        .catch((err: unknown) => {
          const msg =
            err instanceof Error
              ? err.message
              : isEn
                ? 'Background transfer failed.'
                : 'Přenos na pozadí selhal.';
          setBackgroundTasks((prev) =>
            prev.map((item) =>
              item.id === taskId
                ? {
                    ...item,
                    status: 'error',
                    summaryMessage: msg,
                    completedAtMs: Date.now(),
                  }
                : item
            )
          );
        });
    },
    [
      user?.email,
      rememberedEmail,
      isEn,
      appendMovedOutIds,
      handleAuthExpired,
      requestNotificationPermissionNonBlocking,
    ]
  );

  const handleStartBackgroundGooglePhotos = useCallback(
    (params: BackgroundGooglePhotosJobParams) => {
      if (params.files.length === 0) return;

      const native = window.FrameCullNative;
      const photosAccountEmail =
        getCachedGooglePhotosSession()?.email || user?.email || rememberedEmail;
      const nativeSpec = buildNativeGooglePhotosJobSpec({
        photos: params,
        accountEmail: photosAccountEmail,
      });

      const activeNow = backgroundTasksRef.current.filter((item) =>
        isBackgroundTaskActive(item.status)
      );
      const isQueuedBehindActive = activeNow.length > 0;
      const queuePosition = isQueuedBehindActive
        ? activeNow.filter((item) => item.status === 'queued').length + 1
        : 0;

      setBgStartedNotice({
        kind: 'google-photos',
        title: isQueuedBehindActive
          ? isEn
            ? 'Google Photos upload queued'
            : 'Nahrávání do Google Fotek ve frontě'
          : isEn
            ? 'Google Photos upload started'
            : 'Nahrávání na Google Fotky začalo',
        subtitle: params.targetDisplayLabel,
        count: params.files.length,
        queued: isQueuedBehindActive,
        queuePosition,
      });

      if (native?.enqueueBackgroundJob && nativeSpec) {
        const optimisticId = `opt-gp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setBackgroundTasks((prev) => [
          {
            id: optimisticId,
            kind: 'google-photos',
            sourceKind: nativeSpec.sourceKind,
            folderId: params.folder?.id,
            title: nativeSpec.title,
            subtitle: nativeSpec.subtitle,
            done: 0,
            total: params.files.length,
            status: 'queued',
            statusDetail: isQueuedBehindActive
              ? isEn
                ? 'Queued behind active task…'
                : 'Čeká ve frontě na dokončení aktuálního procesu…'
              : isEn
                ? 'Starting…'
                : 'Spouštím…',
            failedItems: [],
            createdAtMs: Date.now(),
            nativeManaged: true,
          },
          ...prev,
        ]);

        requestNotificationPermissionNonBlocking();

        void (async () => {
          try {
            const created = await native.enqueueBackgroundJob!(nativeSpec);
            const mapped = mapNativeRecordToBackgroundTask(created);
            setBackgroundTasks((prev) => {
              const withoutOpt = prev.filter((item) => item.id !== optimisticId);
              if (withoutOpt.some((item) => item.id === mapped.id)) {
                return withoutOpt;
              }
              return [mapped, ...withoutOpt];
            });
          } catch (err: unknown) {
            const msg =
              err instanceof Error
                ? err.message
                : isEn
                  ? 'Google Photos upload failed to start.'
                  : 'Nepodařilo se spustit nahrávání do Google Fotek.';
            setBackgroundTasks((prev) =>
              prev.filter((item) => item.id !== optimisticId)
            );
            setBgStartedNotice(null);
            setLastActionSummary(msg);
          }
        })();
        return;
      }

      const taskId = `gp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const title = isEn
        ? 'Upload to Google Photos'
        : 'Nahrát do Google Fotek';

      setBackgroundTasks((prev) => [
        {
          id: taskId,
          kind: 'google-photos',
          folderId: params.folder?.id,
          title,
          subtitle: params.targetDisplayLabel,
          done: 0,
          total: params.files.length,
          status: 'running',
          failedItems: [],
          createdAtMs: Date.now(),
        },
        ...prev.slice(0, 19),
      ]);

      void runBackgroundGooglePhotosJob(params, {
        onProgress: (done, total) => {
          setBackgroundTasks((prev) =>
            prev.map((item) =>
              item.id === taskId ? { ...item, done, total } : item
            )
          );
        },
      })
        .then((outcome) => {
          const hasErrors = outcome.failedItems.length > 0;
          const status = hasErrors
            ? outcome.processedIds.length > 0
              ? 'partial'
              : 'error'
            : 'done';
          setBackgroundTasks((prev) =>
            prev.map((item) =>
              item.id === taskId
                ? {
                    ...item,
                    done: item.total,
                    status,
                    summaryMessage: outcome.summaryMessage,
                    failedItems: outcome.failedItems,
                    processedIds: outcome.processedIds,
                    completedAtMs: Date.now(),
                  }
                : item
            )
          );
          if (outcome.processedIds.length > 0) {
            setLastActionSummary(outcome.summaryMessage);
          }
        })
        .catch((err: unknown) => {
          const msg =
            err instanceof Error
              ? err.message
              : isEn
                ? 'Google Photos upload failed.'
                : 'Nahrávání do Google Fotek selhalo.';
          setBackgroundTasks((prev) =>
            prev.map((item) =>
              item.id === taskId
                ? {
                    ...item,
                    status: 'error',
                    summaryMessage: msg,
                    completedAtMs: Date.now(),
                  }
                : item
            )
          );
        });
    },
    [user?.email, rememberedEmail, isEn, requestNotificationPermissionNonBlocking]
  );

  const handleFinishComplete = useCallback(
    (
      processedIds: string[],
      mode: LikedTransferMode,
      failedItems: { file: DrivePhotoFile; error: string }[],
      customMessage?: string
    ) => {
      if (mode === 'move' && processedIds.length > 0) {
        setMovedOutIds((prev) => {
          const next = new Set(prev);
          for (const id of processedIds) {
            next.add(id);
          }
          return next;
        });
      }

      if (customMessage) {
        setLastActionSummary(customMessage);
      } else if (processedIds.length > 0) {
        const noun = plural(
          processedIds.length,
          ['soubor', 'soubory', 'souborů'],
          ['file', 'files']
        );
        setLastActionSummary(
          isEn
            ? `${mode === 'move' ? 'Moved' : 'Copied'} ${formatNumber(processedIds.length)} ${noun} to "Liked".`
            : `${mode === 'move' ? 'Přesunuto' : 'Zkopírováno'} do podsložky „Liked“: ${formatNumber(processedIds.length)} ${noun}.`
        );
      }

      if (failedItems.length === 0) {
        setFinishState({
          isOpen: false,
          files: [],
          shotCount: 0,
          thumbnails: {},
        });
      }
    },
    [isEn, formatNumber, plural]
  );

  const handleRequestFinishTrash = useCallback(
    (
      trashFiles: DrivePhotoFile[],
      shotCount: number,
      thumbnails: Record<string, string>
    ) => {
      if (trashFiles.length === 0) return;
      try {
        window.history.pushState({ finishModal: 'framecull' }, '');
      } catch {
        // Ignore history restrictions
      }
      setFinishTrashState({
        isOpen: true,
        files: trashFiles,
        shotCount,
        thumbnails,
      });
    },
    []
  );

  const handleFinishTrashComplete = useCallback(
    (
      processedIds: string[],
      mode: TrashExecutionMode,
      failedItems: { file: DrivePhotoFile; error: string }[],
      customMessage?: string
    ) => {
      if (processedIds.length > 0) {
        setMovedOutIds((prev) => {
          const next = new Set(prev);
          for (const id of processedIds) {
            next.add(id);
          }
          return next;
        });
      }

      if (customMessage) {
        setLastActionSummary(customMessage);
      } else if (processedIds.length > 0) {
        const noun = plural(
          processedIds.length,
          ['soubor', 'soubory', 'souborů'],
          ['file', 'files']
        );
        setLastActionSummary(
          isEn
            ? mode === 'permanent'
              ? `Permanently deleted ${formatNumber(processedIds.length)} ${noun}.`
              : `Moved ${formatNumber(processedIds.length)} ${noun} to Trash.`
            : mode === 'permanent'
              ? `Trvale smazáno: ${formatNumber(processedIds.length)} ${noun}.`
              : `Přesunuto do koše: ${formatNumber(processedIds.length)} ${noun}.`
        );
      }

      if (failedItems.length === 0) {
        setFinishTrashState({
          isOpen: false,
          files: [],
          shotCount: 0,
          thumbnails: {},
        });
      }
    },
    [isEn, formatNumber, plural]
  );

  const handleOpenFinishSelection = useCallback(() => {
    handleRequestFinishSelection(
      pickedFilesQueue,
      pickedShotCount,
      pickedThumbs
    );
  }, [
    handleRequestFinishSelection,
    pickedFilesQueue,
    pickedShotCount,
    pickedThumbs,
  ]);

  const handleOpenFinishTrash = useCallback(() => {
    handleRequestFinishTrash(trashFilesQueue, trashShotCount, pickedThumbs);
  }, [
    handleRequestFinishTrash,
    trashFilesQueue,
    trashShotCount,
    pickedThumbs,
  ]);

  const handleSelectionUpdate = useCallback(
    (
      files: DrivePhotoFile[],
      shotCount: number,
      thumbnails: Record<string, string>,
      trashFiles: DrivePhotoFile[],
      tShotCount: number
    ) => {
      startTransition(() => {
        setPickedFilesQueue(files);
        setPickedShotCount(shotCount);
        setPickedThumbs(thumbnails);
        setTrashFilesQueue(trashFiles);
        setTrashShotCount(tShotCount);
      });
    },
    []
  );

  const handlePersistedStateChange = useCallback(
    (
      entries: Record<string, PersistedDecisionEntry>,
      shardMap: ShardEntriesMap,
      resumeTarget?: FolderResumeTarget
    ) => {
      startTransition(() => {
        setActiveFolderDecisions(entries);
        setActiveFolderShardMap(shardMap);
        if (resumeTarget) {
          setActiveFolderResumeTarget(resumeTarget);
        }
      });
    },
    []
  );

  const handleUpdatePhotoTimestamps = useCallback(
    (updates: Record<string, { ms: number; label: string }>) => {
      if (Object.keys(updates).length === 0) return;
      startTransition(() => {
        setFolderPhotos((prev) => {
          let changed = false;
          for (let i = 0; i < prev.length; i++) {
            const p = prev[i];
            const u = updates[p.id];
            if (u && (p.takenAtMs !== u.ms || p.takenAtLabel !== u.label)) {
              changed = true;
              break;
            }
          }
          if (!changed) return prev;
          return prev.map((p) => {
            const u = updates[p.id];
            if (!u || (p.takenAtMs === u.ms && p.takenAtLabel === u.label)) {
              return p;
            }
            return { ...p, takenAtMs: u.ms, takenAtLabel: u.label };
          });
        });
      });
    },
    []
  );

  const handleToggleFilmstripSeriesEnabled = useCallback((enabled: boolean) => {
    setFilmstripSeriesEnabled(enabled);
    writeFilmstripSeriesEnabled(enabled);
  }, []);

  const persistGlobalCalibration = useCallback(
    (next: GlobalCalibrationState) => {
      globalCalibrationRef.current = next;
      setGlobalCalibrationState(next);
      writeGlobalCalibrationState(next);
      if (user?.uid && user.isFirebaseSynced) {
        void saveGlobalCalibrationPreference(user.uid, next).catch(() => {
          // Non-fatal background cloud sync
        });
      }
    },
    [user?.uid, user?.isFirebaseSynced]
  );

  const handleAppendCalibrationFeedback = useCallback(
    (
      newExamples: VisualCalibrationExample[],
      baseSensitivityOverride?: SimilaritySensitivity
    ) => {
      if (newExamples.length === 0) return;
      const next = appendContinuousCalibrationFeedback({
        currentState: globalCalibrationRef.current,
        newExamples,
        baseSensitivityOverride,
      });
      persistGlobalCalibration(next);
    },
    [persistGlobalCalibration]
  );

  const handleUpdateGlobalCalibration = useCallback(
    (patch: {
      baseSensitivity?: SimilaritySensitivity;
      calibrationMode?: CalibrationMode;
      manualThresholdPct?: number;
      calibration?: CustomVisualCalibration | null;
      examples?: VisualCalibrationExample[];
    }) => {
      const curr = globalCalibrationRef.current;
      const next: GlobalCalibrationState = {
        baseSensitivity: patch.baseSensitivity ?? curr.baseSensitivity,
        calibrationMode: patch.calibrationMode ?? curr.calibrationMode,
        manualThresholdPct:
          patch.manualThresholdPct ?? curr.manualThresholdPct,
        calibration:
          patch.calibration !== undefined
            ? patch.calibration
            : curr.calibration,
        examples: patch.examples ?? curr.examples,
        updatedAtMs: Date.now(),
      };
      persistGlobalCalibration(next);
    },
    [persistGlobalCalibration]
  );

  const handleActiveManualSeriesChange = useCallback(
    (nextSeries: ManualLockedSeries[]) => {
      setActiveFolderManualSeries(nextSeries);
      const current = activeFolderRef.current;
      if (!current) return;
      void saveLocalManualSeries({
        folderId: current.id,
        folderName: current.name,
        folderPath: current.folderPath,
        manualSeries: nextSeries,
      });
      const isDrive = !current.sourceKind || current.sourceKind === 'drive';
      if (isDrive && user?.uid && user.isFirebaseSynced) {
        void saveFolderManualSeries({
          userId: user.uid,
          folderId: current.id,
          folderName: current.name,
          folderPath: current.folderPath,
          manualSeries: nextSeries,
        }).catch(() => {
          // Local copy already persisted
        });
      }
    },
    [user?.uid, user?.isFirebaseSynced]
  );

  const isAuthenticated = !needsAuth && Boolean(user);
  const isLocalFolderActive = Boolean(
    activeFolder?.sourceKind && activeFolder.sourceKind !== 'drive'
  );
  const hasUsableActiveFolder =
    Boolean(activeFolder) &&
    (isLocalFolderActive ||
      (isAuthenticated && Boolean(accessToken) && Boolean(user)));

  const isStudioFullscreen =
    isStudioOpen &&
    (view === 'select' || view === 'delete') &&
    hasUsableActiveFolder;

  return (
    <div
      className={
        isStudioFullscreen
          ? 'h-[100dvh] w-full overflow-hidden overscroll-none flex flex-col bg-[#09090B] text-zinc-100'
          : 'min-h-[100dvh] flex flex-col bg-[#09090B] text-zinc-100'
      }
    >
      {!isStudioFullscreen && (
        <Header
          activeView={view}
          hasUpdateAvailable={latestUpdateCheck?.status === 'update_available'}
          onNavigate={(nextView) => {
            setFolderLoadError(null);
            navigateToTab(nextView);
          }}
        />
      )}

      <div
        className={
          isStudioFullscreen
            ? 'flex-1 min-h-0 flex flex-col overflow-hidden'
            : 'flex-1 pt-safe md:pt-0 px-safe'
        }
      >
        {folderLoadError && !isStudioFullscreen && (
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4">
            <div
              role="alert"
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 sm:px-4 py-3 text-sm text-rose-200"
            >
              <span className="break-words">{folderLoadError}</span>
              <button
                type="button"
                onClick={() => setFolderLoadError(null)}
                className="self-end sm:self-auto text-xs font-medium text-rose-300 hover:text-white cursor-pointer shrink-0"
              >
                {t('Skrýt', 'Dismiss')}
              </button>
            </div>
          </div>
        )}

        <Suspense fallback={<div className="flex-1 bg-[#09090B]" />}>
          {isStudioFullscreen &&
          activeFolder &&
          (view === 'select' || view === 'delete') ? (
            <ErrorBoundary
              onReset={() => {
                setIsStudioOpen(false);
                setView(studioReturnViewRef.current);
                void refreshLocalSummaries();
              }}
            >
            <SwipeStudio
            key={`${activeFolder.id}:${view}:${studioLaunchSeq}`}
            workflowMode={view}
            userId={user?.isFirebaseSynced ? user.uid : null}
            folder={activeFolder}
            photos={folderPhotos}
            accessToken={accessToken}
            initialDecisions={activeFolderDecisions}
            initialShardMap={activeFolderShardMap}
            initialResumeTarget={activeFolderResumeTarget}
            isDecisionsLoaded={isDecisionsLoaded}
            isLoadingMore={isLoadingMorePhotos}
            loadMoreError={loadMoreError}
            onRetryLoadMore={handleRetryLoadMore}
            onBackToFolders={() => {
              setIsStudioOpen(false);
              setView(studioReturnViewRef.current);
              void refreshLocalSummaries();
            }}
            onSwitchWorkflowMode={
              activeFolder.isSharedSession &&
              activeFolder.capabilities?.canPermanentDelete !== false
                ? (nextMode) => {
                    const latestPos = readLocalResumePosition(activeFolder.id);
                    if (latestPos) {
                      setActiveFolderResumeTarget((prev) =>
                        pickNewerResumeTarget(prev, latestPos)
                      );
                    }
                    recordWorkflowActivity(activeFolder.id, nextMode);
                    setView(nextMode);
                  }
                : undefined
            }
            onAuthExpired={handleAuthExpired}
            onRequestFinishSelection={handleRequestFinishSelection}
            onRequestFinishTrash={handleRequestFinishTrash}
            onSelectionUpdate={handleSelectionUpdate}
            onPersistedStateChange={handlePersistedStateChange}
            onUpdatePhotoTimestamps={handleUpdatePhotoTimestamps}
            onFolderSummaryChange={(summary) => {
              if (!isLocalFolderActive) {
                setFolderSummaries((prev) => {
                  const next = { ...prev };
                  if (summary) {
                    next[activeFolder.id] = summary;
                  } else {
                    delete next[activeFolder.id];
                  }
                  return next;
                });
              } else {
                setLocalFolderSummaries((prev) => {
                  const next = { ...prev };
                  if (summary) {
                    next[activeFolder.id] = summary;
                  } else {
                    delete next[activeFolder.id];
                  }
                  return next;
                });
              }
            }}
            movedOutIds={movedOutIds}
            isFinishModalOpen={finishState.isOpen || finishTrashState.isOpen}
            lastActionSummary={lastActionSummary}
            filmstripSeriesEnabled={filmstripSeriesEnabled}
            onToggleFilmstripSeriesEnabled={handleToggleFilmstripSeriesEnabled}
            initialManualSeries={activeFolderManualSeries}
            onManualSeriesChange={handleActiveManualSeriesChange}
            globalCalibrationState={globalCalibrationState}
            onUpdateGlobalCalibration={handleUpdateGlobalCalibration}
            onAppendCalibrationFeedback={handleAppendCalibrationFeedback}
            onRegisterBackHandler={handleRegisterStudioBackHandler}
          />
            </ErrorBoundary>
        ) : view === 'drive' ? (
          <FolderBrowser
            authResolved={authResolved}
            isAuthenticated={isAuthenticated}
            accessToken={accessToken}
            userEmail={user?.email}
            rememberedEmail={rememberedEmail}
            onReconnectDrive={handleSignIn}
            onSwitchAccount={handleSwitchGoogleAccount}
            onNavigatePhone={() => navigateToTab('phone')}
            isReconnectingDrive={isSigningIn}
            driveAuthNotice={authError}
            onSelectFolder={handleSelectFolder}
            onAuthExpired={handleAuthExpired}
            isLoadingPhotos={isLoadingPhotos}
            loadingFolderId={loadingFolderId}
            folderSummaries={folderSummaries}
            onRegisterBackHandler={handleRegisterBrowserBackHandler}
          />
        ) : view === 'menu' ? (
          <AppMenuView
            isAuthenticated={isAuthenticated}
            hasDriveToken={Boolean(accessToken)}
            accessToken={accessToken}
            userEmail={user?.email}
            rememberedEmail={rememberedEmail}
            isSigningIn={isSigningIn}
            authError={authError}
            onSignIn={handleSignIn}
            onSwitchGoogleAccount={handleSwitchGoogleAccount}
            onSignOut={() => void handleSignOut()}
            onNavigateDrive={() => navigateToTab('drive')}
            userId={user?.isFirebaseSynced ? user.uid : null}
            driveFolderSummaries={Object.values(folderSummaries)}
            cachedFolderPaths={folderPathsCache}
            onFolderPathResolved={rememberFolderPath}
            onFolderSummaryUpdated={(folderId, summary, isDrive, scope) => {
              if (isDrive) {
                setFolderSummaries((prev) => {
                  const next = { ...prev };
                  if (summary) {
                    next[folderId] = summary;
                  } else {
                    delete next[folderId];
                  }
                  return next;
                });
              } else {
                setLocalFolderSummaries((prev) => {
                  const next = { ...prev };
                  if (summary) {
                    next[folderId] = summary;
                  } else {
                    delete next[folderId];
                  }
                  return next;
                });
              }
              if (scope === 'everything') {
                setWorkflowActivities(clearFolderWorkflowActivity(folderId));
                const nextPaths = removeCachedFolderPath(folderId);
                folderPathsCacheRef.current = nextPaths;
                setFolderPathsCache(nextPaths);
              } else if (scope === 'all-select') {
                setWorkflowActivities(
                  clearFolderWorkflowActivity(folderId, 'select')
                );
              } else if (scope === 'all-delete') {
                setWorkflowActivities(
                  clearFolderWorkflowActivity(folderId, 'delete')
                );
              }
              if (activeFolder?.id === folderId) {
                if (scope === 'manual-series' || scope === 'everything') {
                  setActiveFolderManualSeries([]);
                }
                if (scope !== 'manual-series') {
                  setActiveFolderDecisions((prev) =>
                    applyPartialResetToEntries(prev, scope).nextEntries
                  );
                }
                if (scope === 'everything') {
                  setActiveFolderResumeTarget(null);
                  setPickedFilesQueue([]);
                  setPickedShotCount(0);
                  setTrashFilesQueue([]);
                  setTrashShotCount(0);
                }
              }
            }}
            initialUpdateCheck={latestUpdateCheck}
            onUpdateCheckChange={setLatestUpdateCheck}
            backgroundTasks={backgroundTasks}
            onCancelBackgroundTask={handleCancelBackgroundTask}
            onRetryBackgroundTask={handleRetryBackgroundTask}
            onClearCompletedBackgroundTasks={handleClearCompletedBackgroundTasks}
          />
        ) : view === 'select' || view === 'delete' ? (
          <InProgressWorkflowHub
            mode={view}
            activeFolder={hasUsableActiveFolder ? activeFolder : null}
            activePhotosCount={folderPhotos.length}
            pickedCount={pickedShotCount}
            trashCount={trashShotCount}
            hasDriveToken={Boolean(accessToken)}
            accessToken={accessToken}
            localFolderSummaries={localFolderSummaries}
            driveFolderSummaries={folderSummaries}
            cachedFolderPaths={folderPathsCache}
            workflowActivities={workflowActivities}
            onFolderPathResolved={rememberFolderPath}
            onResumeActiveFolder={(mode) => {
              if (activeFolder) {
                const latestPos = readLocalResumePosition(activeFolder.id);
                if (latestPos) {
                  setActiveFolderResumeTarget((prev) =>
                    pickNewerResumeTarget(prev, latestPos)
                  );
                }
                recordWorkflowActivity(activeFolder.id, mode);
              }
              openStudio(mode, view);
            }}
            onSelectDriveFolder={handleSelectFolder}
            onStartLocalStream={handleStartLocalStream}
            onOpenFinishSelection={handleOpenFinishSelection}
            onOpenFinishTrash={handleOpenFinishTrash}
            onRemoveInProgressFolder={handleRemoveInProgressFolder}
            onNavigatePhone={() => navigateToTab('phone')}
            onNavigateDrive={() => navigateToTab('drive')}
          />
        ) : (
            <PhoneStorageHub
              localSummaries={localFolderSummaries}
              onStartLocalStream={handleStartLocalStream}
              onFolderOpened={() => void refreshLocalSummaries()}
              onRegisterBackHandler={handleRegisterBrowserBackHandler}
            />
          )}
        </Suspense>
      </div>

      {!isStudioFullscreen && (
        <MobileBottomNav
          activeTab={view}
          hasActiveFolder={hasUsableActiveFolder}
          isGoogleConnected={isAuthenticated && Boolean(accessToken)}
          hasUpdateAvailable={latestUpdateCheck?.status === 'update_available'}
          onSelectTab={(nextTab) => {
            setFolderLoadError(null);
            navigateToTab(nextTab);
          }}
        />
      )}

      <OfflineIndicator />

      {(accessToken || isLocalFolderActive) && (
        <Suspense fallback={null}>
          {finishState.isOpen && (
            <FinishSelectionModal
              isOpen={finishState.isOpen}
              folder={activeFolder}
              pickedFiles={finishState.files}
              pickedShotCount={finishState.shotCount}
              thumbnails={finishState.thumbnails}
              accessToken={accessToken}
              isStillLoadingFolder={isLoadingMorePhotos}
              initialDestinationMode={finishState.initialDestinationMode}
              selectionKind={finishState.selectionKind}
              onCancel={() =>
                setFinishState({
                  isOpen: false,
                  files: [],
                  shotCount: 0,
                  thumbnails: {},
                  initialDestinationMode: 'subfolder',
                  selectionKind: 'picked',
                })
              }
              onAuthExpired={handleAuthExpired}
              onStartBackgroundTransfer={handleStartBackgroundTransfer}
              onStartBackgroundGooglePhotos={handleStartBackgroundGooglePhotos}
              onComplete={handleFinishComplete}
            />
          )}
          {finishTrashState.isOpen && (
            <FinishTrashModal
              isOpen={finishTrashState.isOpen}
              folder={activeFolder}
              trashFiles={finishTrashState.files}
              trashShotCount={finishTrashState.shotCount}
              thumbnails={finishTrashState.thumbnails}
              accessToken={accessToken}
              isStillLoadingFolder={isLoadingMorePhotos}
              onCancel={() =>
                setFinishTrashState({
                  isOpen: false,
                  files: [],
                  shotCount: 0,
                  thumbnails: {},
                })
              }
              onAuthExpired={handleAuthExpired}
              onStartBackgroundDelete={handleStartBackgroundDelete}
              onComplete={handleFinishTrashComplete}
            />
          )}
        </Suspense>
      )}

      {bgStartedNotice && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setBgStartedNotice(null)}
          className="fixed inset-0 z-[130] flex items-center justify-center bg-black/65 backdrop-blur-sm px-3 sm:px-5 modal-safe"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-[#121216] p-4 sm:p-5 shadow-2xl"
          >
            <div className="flex items-start gap-3 sm:gap-3.5">
              <div
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
                  bgStartedNotice.kind === 'google-photos'
                    ? 'border-sky-500/30 bg-sky-500/15 text-sky-400'
                    : bgStartedNotice.kind === 'delete-trash' ||
                        bgStartedNotice.kind === 'delete-permanent'
                      ? 'border-rose-500/30 bg-rose-500/15 text-rose-400'
                      : 'border-amber-500/30 bg-amber-500/15 text-amber-400'
                }`}
              >
                {bgStartedNotice.kind === 'google-photos' ? (
                  <CloudUpload className="h-5 w-5" />
                ) : bgStartedNotice.kind === 'delete-trash' ||
                  bgStartedNotice.kind === 'delete-permanent' ? (
                  <Trash2 className="h-5 w-5" />
                ) : (
                  <FolderOutput className="h-5 w-5" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-semibold text-zinc-100 leading-snug break-words">
                  {bgStartedNotice.title}
                </h3>
                <p className="mt-1 text-xs text-zinc-400 break-words">
                  {plural(bgStartedNotice.count, ['soubor', 'soubory', 'souborů'], ['file', 'files'])}
                  {bgStartedNotice.subtitle ? ` · ${bgStartedNotice.subtitle}` : ''}
                </p>
              </div>
            </div>

            <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-zinc-800/80 bg-zinc-900/70 px-3 sm:px-3.5 py-2.5 text-xs leading-relaxed text-zinc-300">
              <Bell className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>
                {bgStartedNotice.queued
                  ? t(
                      `Spustí se automaticky po dokončení probíhajícího procesu (${bgStartedNotice.queuePosition ?? 1}. ve frontě). Pořadí a průběh uvidíte v notifikaci i v Menu → Procesy.`,
                      `Starts automatically after the current task finishes (#${bgStartedNotice.queuePosition ?? 1} in queue). Track progress and queue order in the notification and Menu → Processes.`
                    )
                  : t(
                      'Běží na pozadí, takže můžete dál vybírat fotky nebo aplikaci zavřít. Průběh uvidíte v notifikaci a v Menu → Procesy.',
                      'Running in the background so you can keep culling or close the app. Track progress in the Android notification and Menu → Processes.'
                    )}
              </span>
            </div>

            <div className="mt-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <button
                type="button"
                onClick={() => setBgStartedNotice(null)}
                className="min-h-[44px] sm:min-h-0 flex-1 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition-colors hover:bg-amber-400 active:scale-[0.99] cursor-pointer"
              >
                {t('Pokračovat', 'Continue')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setBgStartedNotice(null);
                  setIsStudioOpen(false);
                  setView('menu');
                  window.setTimeout(() => {
                    const el = document.getElementById('menu-processes-section');
                    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }, 120);
                }}
                className="min-h-[44px] sm:min-h-0 rounded-xl border border-zinc-700/80 bg-zinc-900 px-3.5 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 cursor-pointer"
              >
                {t('Procesy', 'Processes')}
              </button>
            </div>

            <p className="mt-2.5 text-center text-[11px] text-zinc-500">
              {t('Klepnutím mimo okno zavřete', 'Tap outside to dismiss')}
            </p>
          </div>
        </div>
      )}

      {isImportingSharedMedia && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-[140] flex items-center justify-center bg-[#09090B]/88 backdrop-blur-sm px-4"
        >
          <div className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-[#141417] px-4 py-3.5 shadow-2xl">
            <Loader2 className="w-5 h-5 text-amber-400 animate-spin shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-zinc-100">
                {t('Otevírám sdílené fotky…', 'Opening shared photos…')}
              </p>
              <p className="text-xs text-zinc-400">
                {t(
                  'Připravuji výběr a vyhledávání podobných snímků',
                  'Preparing culling and similar shot detection'
                )}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
