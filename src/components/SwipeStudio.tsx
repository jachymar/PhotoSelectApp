import React, {
  useEffect,
  useLayoutEffect,
  useState,
  useCallback,
  useRef,
  useMemo,
  startTransition,
} from 'react';
import {
  motion,
  useMotionValue,
  useTransform,
  useReducedMotion,
  AnimatePresence,
  animate,
} from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cloud,
  CloudOff,
  CloudUpload,
  Download,
  HardDrive,
  Loader2,
  Minus,
  Pencil,
  Plus,
  Share2,
  ScanFace,
  Star,
  RotateCcw,
  Info,
  FolderOpen,
  Sparkles,
  ImageOff,
  CheckCircle2,
  Link2,
  RefreshCw,
  Layers,
  SlidersHorizontal,
  X,
  Eye,
  Vibrate,
  FolderCheck,
  LayoutGrid,
  ListFilter,
  Maximize2,
  Minimize2,
  Check,
  Trash2,
} from 'lucide-react';
import type {
  ExportDestinationMode,
  ExportSelectionKind,
} from './FinishSelectionModal';
import {
  AuthExpiredError,
  DriveFolder,
  DrivePhotoFile,
  LIKED_SUBFOLDER_NAME,
  formatBytes,
  getDriveRateLimitWaitMs,
  getFileStem,
  waitForDriveRateLimitClear,
} from '../lib/driveApi';
import {
  ResolvedPhotoMedia,
  extractExifTimestampFromHeader,
  formatShutterSpeed,
  getCachedFilmstripThumbnailUrl,
  getCachedMediaSnapshot,
  getFastPreviewThumbnailUrl,
  getSeriesHighQualityThumbnailUrl,
  getUpgradeThumbnailUrl,
  invalidateThumbnailCache,
  predecodeAndRetainImage,
  preloadImageUrl,
  resolveFastTempRawPreview,
  resolveFilmstripThumbnailUrl,
  resolvePhotoMedia,
  setRetainedMediaFileIds,
  setSeriesCacheBudget,
  subscribeMediaCacheEviction,
  trimMediaMemoryCache,
} from '../lib/rawParser';
import {
  RememberedAutoSeriesEntry,
  deleteCachedDetailPreviewsForFile,
  getCachedFolderFileIds,
  loadFolderSeriesMemory,
  loadMicroThumbUrlsForFolder,
  saveFolderSeriesMemory,
  syncFolderCulledStatus,
  syncPhotosCulledState,
  updatePhotosCulledStateIncremental,
} from '../lib/previewCacheDb';
import {
  beginActiveGesture,
  beginForegroundPhotoLoad,
  isSystemBusyForBackground,
  isTouchGestureActive,
  markInteractionActive,
  setOpenSeriesPriority,
  waitForBackgroundSlot,
  waitForDeepIdle,
} from '../lib/interactionGate';
import {
  NEXT_QUEUE_DECODE_COUNT,
  previewDecodeWorkerClient,
} from '../lib/previewDecodeWorkerClient';
import { ResilientCr3BatchManager } from '../lib/resilientCr3BatchManager';
import { fingerprintWorkerClient } from '../lib/fingerprintWorkerClient';
import {
  ManualLockedSeries,
  PhotoBurstGroup,
  PhotoShotItem,
  buildShotItems,
  groupShotsIntoSeries,
  mergeManualAndAutoSeries,
  orderShotsChronologically,
} from '../lib/burstGrouping';
import {
  CustomVisualCalibration,
  DEFAULT_SIMILARITY_THRESHOLD_PCT,
  SimilaritySensitivity,
  VisualCalibrationExample,
  VisualFingerprint,
  buildManualCalibrationProfile,
  computeVisualSimilarity,
} from '../lib/visualSimilarity';
import {
  CalibrationMode,
  DEFAULT_FACE_ANALYSIS_SETTINGS,
  FaceAnalysisSettings,
  GlobalCalibrationState,
  PhotoOverlaySettings,
  PreferredPhotoEditor,
  normalizeBlinkThreshold,
  readFaceAnalysisSettings,
  readPhotoOverlaySettings,
  readPreferredPhotoEditor,
  subscribeFaceAnalysisSettings,
  subscribePhotoOverlaySettings,
  writeFaceAnalysisSettings,
  writePhotoOverlaySettings,
  writePreferredPhotoEditor,
} from '../lib/appSettings';
import type { NativePhotoExifHints } from '../lib/localMedia';
import {
  downloadWebPhotoFile,
  prepareWebPhotoFileForShare,
  tryWebShareDriveLink,
  tryWebShareFile,
} from '../lib/webPhotoShare';
import {
  DeleteModeState,
  FolderResumeTarget,
  PartialResetScope,
  PersistedDecisionEntry,
  PersistedFolderSummary,
  SelectModeState,
  ShardEntriesMap,
  WorkflowMode,
  applyPartialResetToEntries,
  getPartialResetOptions,
  resolveEntryStates,
  saveFolderDecisionDeltas,
} from '../lib/cullPersistence';
import {
  clearLocalResumePosition,
  saveLocalFolderDecisions,
  writeLocalResumePosition,
} from '../lib/localPersistence';
import { tr, useI18n } from '../lib/i18n';
import {
  HapticIntensity,
  HapticSettings,
  isHapticsSupported,
  loadHapticSettings,
  saveHapticSettings,
  triggerHaptic,
} from '../lib/haptics';
import {
  CollapsibleSettingsRow,
  SettingsGroup,
} from './CollapsibleSettingsRow';
import { Filmstrip } from './Filmstrip';
import { GalleryGridView } from './GalleryGridView';
import { PhotoEditorPickerModal } from './PhotoEditorPickerModal';
import {
  formatOverlayCamera,
  formatOverlayDateTaken,
  formatOverlayExposure,
  formatOverlayFileDetails,
  formatOverlayFocalLength,
  formatOverlayLens,
  formatOverlayPrimaryTitle,
} from '../lib/photoOverlayFormat';
import { PhotoHistogram } from './PhotoHistogram';
import { PhotoOverlaySettingsPanel } from './PhotoOverlaySettingsPanel';
import { SeriesCalibrationModal } from './SeriesCalibrationModal';
import { SeriesScrubStrip } from './SeriesScrubStrip';
import {
  FaceAnalysisOverlay,
  type FaceOverlayImageRect,
} from './FaceAnalysisOverlay';
import {
  type EvaluatedPhotoFaceAnalysis,
  type PhotoRawFaceCacheRecord,
  evaluateSeriesFaceAnalysis,
} from '../lib/faceAnalyzer';
import {
  type FaceAnalysisProgress,
  analyzeSeriesPhotos,
} from '../lib/faceAnalyzerClient';

export type FormatFilter = 'all' | 'raw' | 'standard';
export type StatusFilter =
  | 'all'
  | 'unrated'
  | 'selected'
  | 'dimmed'
  | 'spared'
  | 'trash';

interface UndoStep {
  files: DrivePhotoFile[];
  prevEntries: Record<string, PersistedDecisionEntry | null>;
  prevActiveShotId: string | null;
  removedFromSeriesShotId?: string;
  restoredSeriesShotIds?: string[];
  wasSeriesOpen?: boolean;
  wasManualSeriesPinned?: boolean;
}

function buildUpdatedEntry(
  existing: PersistedDecisionEntry | undefined,
  file: DrivePhotoFile,
  patch: { selectState?: SelectModeState; deleteState?: DeleteModeState },
  batchId: string,
  pairLabel?: string,
  nowMs = Date.now()
): PersistedDecisionEntry | null {
  const prev = resolveEntryStates(existing);
  const nextSelect = patch.selectState ?? prev.selectState;
  const nextDelete = patch.deleteState ?? prev.deleteState;
  if (nextSelect === 'unrated' && nextDelete === 'unrated') {
    return null;
  }
  return {
    decision: nextSelect === 'selected' ? 'pick' : 'reject',
    ...(nextSelect !== 'unrated' ? { selectState: nextSelect } : {}),
    ...(nextDelete !== 'unrated' ? { deleteState: nextDelete } : {}),
    name: file.name,
    ext: file.fileExtension,
    sizeBytes: file.sizeBytes || 0,
    batchId,
    ...(pairLabel ? { pairedWith: pairLabel } : {}),
    updatedAtMs: nowMs,
  };
}

interface SwipeStudioProps {
  workflowMode: WorkflowMode;
  userId?: string | null;
  folder: DriveFolder;
  photos: DrivePhotoFile[];
  accessToken?: string | null;
  initialDecisions: Record<string, PersistedDecisionEntry>;
  initialShardMap: ShardEntriesMap;
  initialResumeTarget?: FolderResumeTarget | null;
  isDecisionsLoaded: boolean;
  isLoadingMore: boolean;
  loadMoreError: string | null;
  onRetryLoadMore: () => void;
  onBackToFolders: () => void;
  onSwitchWorkflowMode?: (nextMode: WorkflowMode) => void;
  onAuthExpired: () => void;
  onRequestFinishSelection: (
    pickedFiles: DrivePhotoFile[],
    pickedShotCount: number,
    thumbnails: Record<string, string>,
    options?: {
      initialDestinationMode?: ExportDestinationMode;
      selectionKind?: ExportSelectionKind;
    }
  ) => void;
  onRequestFinishTrash: (
    trashFiles: DrivePhotoFile[],
    trashShotCount: number,
    thumbnails: Record<string, string>
  ) => void;
  onSelectionUpdate?: (
    pickedFiles: DrivePhotoFile[],
    pickedShotCount: number,
    thumbnails: Record<string, string>,
    trashFiles: DrivePhotoFile[],
    trashShotCount: number
  ) => void;
  onPersistedStateChange?: (
    entries: Record<string, PersistedDecisionEntry>,
    shardMap: ShardEntriesMap,
    resumeTarget?: FolderResumeTarget
  ) => void;
  onUpdatePhotoTimestamps?: (
    updates: Record<string, { ms: number; label: string }>
  ) => void;
  onFolderSummaryChange?: (summary: PersistedFolderSummary | null) => void;
  movedOutIds: Set<string>;
  isFinishModalOpen: boolean;
  lastActionSummary: string | null;
  filmstripSeriesEnabled: boolean;
  onToggleFilmstripSeriesEnabled: (enabled: boolean) => void;
  initialManualSeries: ManualLockedSeries[];
  onManualSeriesChange: (nextSeries: ManualLockedSeries[]) => void;
  globalCalibrationState: GlobalCalibrationState;
  onUpdateGlobalCalibration: (patch: {
    baseSensitivity?: SimilaritySensitivity;
    calibrationMode?: CalibrationMode;
    manualThresholdPct?: number;
    calibration?: CustomVisualCalibration | null;
    examples?: VisualCalibrationExample[];
  }) => void;
  onAppendCalibrationFeedback: (
    newExamples: VisualCalibrationExample[],
    baseSensitivityOverride?: SimilaritySensitivity
  ) => void;
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
}

export const SwipeStudio: React.FC<SwipeStudioProps> = ({
  workflowMode,
  userId,
  folder,
  photos,
  accessToken,
  initialDecisions,
  initialShardMap,
  initialResumeTarget = null,
  isDecisionsLoaded,
  isLoadingMore,
  loadMoreError,
  onRetryLoadMore,
  onBackToFolders,
  onSwitchWorkflowMode,
  onAuthExpired,
  onRequestFinishSelection,
  onRequestFinishTrash,
  onSelectionUpdate,
  onPersistedStateChange,
  onUpdatePhotoTimestamps,
  onFolderSummaryChange,
  movedOutIds,
  isFinishModalOpen,
  lastActionSummary,
  filmstripSeriesEnabled,
  onToggleFilmstripSeriesEnabled,
  initialManualSeries,
  onManualSeriesChange,
  globalCalibrationState,
  onUpdateGlobalCalibration,
  onAppendCalibrationFeedback,
  onRegisterBackHandler,
}) => {
  const { lang, t, formatNumber, plural } = useI18n();
  const partialResetOptions = useMemo(
    () => getPartialResetOptions(lang),
    [lang]
  );
  const autoSeriesEnabled = filmstripSeriesEnabled;
  const isDeleteMode = workflowMode === 'delete';
  const isLocalSource = Boolean(
    folder.sourceKind && folder.sourceKind !== 'drive'
  );
  const [hapticSettings, setHapticSettings] = useState<HapticSettings>(() =>
    loadHapticSettings()
  );
  const hapticSettingsRef = useRef(hapticSettings);
  hapticSettingsRef.current = hapticSettings;
  const hapticsSupported = isHapticsSupported();

  const updateHapticSettings = useCallback((next: HapticSettings) => {
    setHapticSettings(next);
    hapticSettingsRef.current = next;
    saveHapticSettings(next);
    if (next.enabled) {
      triggerHaptic('selection', next);
    }
  }, []);

  // Raw live photos (excluding any files permanently moved out to Liked)
  const activePhotos = useMemo(
    () => photos.filter((p) => !movedOutIds.has(p.id)),
    [photos, movedOutIds]
  );

  // Buffered settled photo snapshot prevents UI stutter when 10k+ Drive/local batches stream in
  const [settledPhotos, setSettledPhotos] = useState<DrivePhotoFile[]>(
    () => activePhotos
  );
  const activeBurstRef = useRef<boolean>(false);

  useEffect(() => {
    setSettledPhotos((prev) => {
      const next = prev.filter((p) => !movedOutIds.has(p.id));
      return next.length === prev.length ? prev : next;
    });
  }, [movedOutIds]);

  const photosById = useMemo(() => {
    const map = new Map<string, DrivePhotoFile>();
    for (const p of activePhotos) {
      map.set(p.id, p);
    }
    return map;
  }, [activePhotos]);

  // Selection ratings state: only 'pick' and 'reject' are stored; absent = 'unrated'
  const [ratingsMap, setRatingsMap] = useState<
    Record<string, PersistedDecisionEntry>
  >({});
  const [undoStack, setUndoStack] = useState<UndoStep[]>([]);
  const undoStackRef = useRef<UndoStep[]>(undoStack);
  undoStackRef.current = undoStack;
  const [ratingsHydrated, setRatingsHydrated] = useState(false);
  const [syncStatus, setSyncStatus] = useState<
    'idle' | 'saving' | 'saved' | 'error'
  >('idle');
  const shardMapRef = useRef<ShardEntriesMap>(initialShardMap);
  const lastSavedEntriesRef =
    useRef<Record<string, PersistedDecisionEntry>>(initialDecisions);
  const syncTimerRef = useRef<number | null>(null);
  const cursorSyncTimerRef = useRef<number | null>(null);
  const inFlightSyncRef = useRef<Promise<void>>(Promise.resolve());

  // Exact resume position tracking (remember exact frame even when browsing without starring/rejecting)
  const [pendingResumeTarget, setPendingResumeTarget] =
    useState<FolderResumeTarget | null>(null);
  const resumeInitDoneRef = useRef(false);
  const [resumeImageReady, setResumeImageReady] = useState(false);
  const lastSavedResumeShotIdRef = useRef<string | null>(
    initialResumeTarget?.shotId ?? null
  );
  const currentResumeCursorRef = useRef<{
    shotId: string;
    fileName: string;
    stem: string;
  } | null>(null);

  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [isQuickFilterBarOpen, setIsQuickFilterBarOpen] = useState(false);
  const [pairSelectEnabled, setPairSelectEnabled] = useState(true);
  // Gallery defaults to grouped series view ("V sériích")
  const [gallerySeriesEnabled, setGallerySeriesEnabled] = useState(true);
  const [galleryOnlySeriesFilter, setGalleryOnlySeriesFilter] = useState(false);

  const [manualSeries, setManualSeries] = useState<ManualLockedSeries[]>(
    () => initialManualSeries
  );
  const manualSeriesRef = useRef<ManualLockedSeries[]>(manualSeries);
  manualSeriesRef.current = manualSeries;
  const manualSeriesLocalDirtyRef = useRef(false);

  useEffect(() => {
    if (initialManualSeries.length === 0 && !manualSeriesLocalDirtyRef.current) {
      return;
    }
    setManualSeries((prev) => {
      if (!manualSeriesLocalDirtyRef.current) {
        return initialManualSeries;
      }
      const byId = new Map<string, ManualLockedSeries>();
      for (const item of [...initialManualSeries, ...prev]) {
        const existing = byId.get(item.id);
        if (!existing || (item.updatedAtMs || 0) >= (existing.updatedAtMs || 0)) {
          byId.set(item.id, item);
        }
      }
      return Array.from(byId.values());
    });
  }, [initialManualSeries]);

  const commitManualSeries = useCallback(
    (
      updater:
        | ManualLockedSeries[]
        | ((prev: ManualLockedSeries[]) => ManualLockedSeries[])
    ) => {
      manualSeriesLocalDirtyRef.current = true;
      const next =
        typeof updater === 'function' ? updater(manualSeriesRef.current) : updater;
      manualSeriesRef.current = next;
      setManualSeries(next);
      onManualSeriesChange(next);
    },
    [onManualSeriesChange]
  );

  const [visualSimilarityEnabled, setVisualSimilarityEnabled] =
    useState<boolean>(() => {
      try {
        const saved = window.localStorage.getItem(
          'framecull_visual_series_enabled'
        );
        return saved === null ? true : saved === 'true';
      } catch {
        return true;
      }
    });
  const similaritySensitivity = globalCalibrationState.baseSensitivity;
  const calibrationMode = globalCalibrationState.calibrationMode;
  const manualThresholdPct = globalCalibrationState.manualThresholdPct;
  const customCalibration = globalCalibrationState.calibration;
  const calibrationExamples = globalCalibrationState.examples;
  const autoRecommendedThresholdPct = customCalibration
    ? Math.max(45, Math.min(95, Math.round(customCalibration.minScore * 100)))
    : DEFAULT_SIMILARITY_THRESHOLD_PCT;
  const effectiveCalibration = useMemo(
    () =>
      calibrationMode === 'manual'
        ? buildManualCalibrationProfile(manualThresholdPct)
        : customCalibration,
    [calibrationMode, manualThresholdPct, customCalibration]
  );
  const [isCalibrationOpen, setIsCalibrationOpen] = useState(false);

  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  type DrawerSectionId =
    | 'series'
    | 'overlay'
    | 'faces'
    | 'pairing'
    | 'format'
    | 'queue'
    | 'reset';
  const [openDrawerSection, setOpenDrawerSection] =
    useState<DrawerSectionId | null>(null);
  const toggleDrawerSection = (id: DrawerSectionId) => {
    setOpenDrawerSection((prev) => {
      const next = prev === id ? null : id;
      if (next !== 'reset') {
        setConfirmResetAllArmed(false);
        setArmedResetScope(null);
      }
      return next;
    });
  };
  const [pickedVisibleLimit, setPickedVisibleLimit] = useState(40);

  // Share & Default Photo Editor state
  const hasNativeShare = Boolean(
    typeof window !== 'undefined' && window.FrameCullNative?.sharePhoto
  );
  const hasNativePhotoEditor = Boolean(
    typeof window !== 'undefined' && window.FrameCullNative?.openPhotoInEditor
  );
  const [shareChooserShot, setShareChooserShot] = useState<PhotoShotItem | null>(
    null
  );
  const [pendingWebShare, setPendingWebShare] = useState<{
    file: File;
    candidates?: File[];
    sourcePhoto: DrivePhotoFile;
    canShareFiles: boolean;
    isRawOriginal: boolean;
  } | null>(null);
  const [isTriggeringPendingShare, setIsTriggeringPendingShare] =
    useState(false);
  const [preferredEditor, setPreferredEditor] =
    useState<PreferredPhotoEditor | null>(() => readPreferredPhotoEditor());
  const [isEditorPickerOpen, setIsEditorPickerOpen] = useState(false);
  const [pendingEditFile, setPendingEditFile] = useState<DrivePhotoFile | null>(
    null
  );
  const [photoActionBusy, setPhotoActionBusy] = useState<
    'share' | 'edit' | null
  >(null);
  const [shareProgress, setShareProgress] = useState<number>(0);
  const shareProgressTimerRef = useRef<number | null>(null);
  const shareProgressNativeUnsubRef = useRef<(() => void) | null>(null);
  const [photoActionNotice, setPhotoActionNotice] = useState<{
    tone: 'info' | 'error';
    text: string;
  } | null>(null);
  const photoActionNoticeTimerRef = useRef<number | null>(null);
  const pencilLongPressTimerRef = useRef<number | null>(null);
  const pencilLongPressTriggeredRef = useRef(false);

  const stopShareProgressTracking = useCallback(() => {
    if (shareProgressTimerRef.current !== null) {
      window.clearInterval(shareProgressTimerRef.current);
      shareProgressTimerRef.current = null;
    }
    if (shareProgressNativeUnsubRef.current) {
      try {
        shareProgressNativeUnsubRef.current();
      } catch {
        // Ignore unsubscribe cleanup errors
      }
      shareProgressNativeUnsubRef.current = null;
    }
    setShareProgress(0);
  }, []);

  const updateShareProgress = useCallback((value: number, fromNative = false) => {
    if (!Number.isFinite(value)) return;
    if (fromNative && value > 0.08 && shareProgressTimerRef.current !== null) {
      window.clearInterval(shareProgressTimerRef.current);
      shareProgressTimerRef.current = null;
    }
    const clamped = Math.max(0.08, Math.min(1, value));
    setShareProgress((prev) => (clamped > prev ? clamped : prev));
  }, []);

  const startShareProgressTracking = useCallback(() => {
    if (shareProgressTimerRef.current !== null) {
      window.clearInterval(shareProgressTimerRef.current);
    }
    setShareProgress(0.08);
    // Gentle asymptotic advance when a conversion/download step does not report byte counts yet
    shareProgressTimerRef.current = window.setInterval(() => {
      setShareProgress((prev) => {
        if (prev >= 0.9) return prev;
        return prev + (0.9 - prev) * 0.04;
      });
    }, 180);
  }, []);

  const showPhotoActionNotice = useCallback(
    (text: string, tone: 'info' | 'error' = 'info', durationMs = 3200) => {
      if (photoActionNoticeTimerRef.current !== null) {
        window.clearTimeout(photoActionNoticeTimerRef.current);
      }
      setPhotoActionNotice({ tone, text });
      if (durationMs > 0) {
        photoActionNoticeTimerRef.current = window.setTimeout(() => {
          setPhotoActionNotice(null);
          photoActionNoticeTimerRef.current = null;
        }, durationMs);
      }
    },
    []
  );

  useEffect(() => {
    return () => {
      if (photoActionNoticeTimerRef.current !== null) {
        window.clearTimeout(photoActionNoticeTimerRef.current);
      }
      if (pencilLongPressTimerRef.current !== null) {
        window.clearTimeout(pencilLongPressTimerRef.current);
      }
      if (shareProgressTimerRef.current !== null) {
        window.clearInterval(shareProgressTimerRef.current);
      }
      if (shareProgressNativeUnsubRef.current) {
        try {
          shareProgressNativeUnsubRef.current();
        } catch {
          // Ignore unmount cleanup errors
        }
      }
    };
  }, []);

  // Perceptual visual fingerprints cache keyed by primary file ID
  const [fingerprintsMap, setFingerprintsMap] = useState<
    Record<string, VisualFingerprint>
  >({});
  const fingerprintsRef = useRef(fingerprintsMap);
  fingerprintsRef.current = fingerprintsMap;
  const attemptedFingerprintIdsRef = useRef<Set<string>>(new Set());

  // Chronological active shot, gallery/detail mode & dynamic manual comparison pinning
  const prefersReducedMotion = useReducedMotion();
  const [studioMode, setStudioMode] = useState<'detail' | 'gallery'>('detail');
  const [galleryZoomLevel, setGalleryZoomLevel] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('framecull_gallery_zoom'));
      return Number.isFinite(saved) && saved >= 0 && saved <= 3 ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [galleryToDetailAnim, setGalleryToDetailAnim] = useState<{
    offsetX: number;
    offsetY: number;
    startScale: number;
    seq: number;
  } | null>(null);
  const studioCanvasRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'framecull_gallery_zoom',
        String(galleryZoomLevel)
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [galleryZoomLevel]);

  const [activeShotId, setActiveShotId] = useState<string | null>(null);
  const [activeSeriesShotIds, setActiveSeriesShotIds] = useState<Set<string>>(
    () => new Set()
  );
  const [isSeriesOpen, setIsSeriesOpen] = useState(false);
  const [isEditingSeries, setIsEditingSeries] = useState(false);
  const [selectedSeriesMultiIds, setSelectedSeriesMultiIds] = useState<
    Set<string>
  >(() => new Set());

  // Two-stage progressive media maps: fast low-res preview vs sharp upgraded media
  const [tempPreviewMap, setTempPreviewMap] = useState<Record<string, string>>(
    {}
  );
  const tempPreviewMapRef = useRef(tempPreviewMap);
  tempPreviewMapRef.current = tempPreviewMap;
  const [sharpMediaMap, setSharpMediaMap] = useState<
    Record<string, ResolvedPhotoMedia>
  >(() => getCachedMediaSnapshot());
  const sharpMediaMapRef = useRef(sharpMediaMap);
  sharpMediaMapRef.current = sharpMediaMap;
  const [microThumbsMap, setMicroThumbsMap] = useState<Record<string, string>>(
    {}
  );
  const [rememberedAutoSeries, setRememberedAutoSeries] = useState<
    RememberedAutoSeriesEntry[]
  >([]);
  const [rememberedAutoSeriesMeta, setRememberedAutoSeriesMeta] = useState<{
    sensitivity: SimilaritySensitivity;
    visualEnabled: boolean;
  } | null>(null);
  const rememberedTimestampsRef = useRef<
    Record<string, { ms: number; label: string }>
  >({});
  const culledFileIdsRef = useRef<Set<string>>(new Set());
  const [upgradingMap, setUpgradingMap] = useState<Record<string, boolean>>({});
  const [errorMap, setErrorMap] = useState<Record<string, string>>({});

  // Open-series high-quality loader status
  const [seriesPreloadStatus, setSeriesPreloadStatus] = useState<{
    ready: number;
    total: number;
  } | null>(null);

  const [reconnectSeq, setReconnectSeq] = useState(0);
  const prevAccessTokenRef = useRef<string | null | undefined>(accessToken);
  const microThumbsMapRef = useRef(microThumbsMap);
  microThumbsMapRef.current = microThumbsMap;

  // Hydrate persistent gallery micro-thumbnails and remembered folder series/fingerprints on folder open
  useEffect(() => {
    let cancelled = false;
    setRememberedAutoSeries([]);
    setRememberedAutoSeriesMeta(null);

    const ramSnap = getCachedMediaSnapshot();
    if (Object.keys(ramSnap).length > 0) {
      setSharpMediaMap((prev) => ({ ...ramSnap, ...prev }));
    }

    void loadMicroThumbUrlsForFolder(folder.id).then((urls) => {
      if (!cancelled && Object.keys(urls).length > 0) {
        setMicroThumbsMap((prev) => ({ ...urls, ...prev }));
      }
    });

    void loadFolderSeriesMemory(folder.id).then((mem) => {
      if (cancelled || !mem) return;
      if (Object.keys(mem.fingerprints).length > 0) {
        startTransition(() => {
          setFingerprintsMap((prev) => ({ ...mem.fingerprints, ...prev }));
        });
      }
      if (Object.keys(mem.enrichedTimestamps).length > 0) {
        rememberedTimestampsRef.current = mem.enrichedTimestamps;
        onUpdatePhotoTimestamps?.(mem.enrichedTimestamps);
      }
      if (mem.autoSeries.length > 0) {
        setRememberedAutoSeries(mem.autoSeries);
        setRememberedAutoSeriesMeta({
          sensitivity: mem.sensitivity,
          visualEnabled: mem.visualEnabled,
        });
        setGallerySeriesEnabled(true);
      } else {
        setRememberedAutoSeries([]);
        setRememberedAutoSeriesMeta(null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [folder.id, onUpdatePhotoTimestamps]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'framecull_visual_series_enabled',
        String(visualSimilarityEnabled)
      );
    } catch {
      // Ignore storage quota issues
    }
  }, [visualSimilarityEnabled]);

  const [isZoomed, setIsZoomed] = useState(false);
  const [isMultiTouchPinching, setIsMultiTouchPinching] = useState(false);
  const [showExifPanel, setShowExifPanel] = useState(false);
  const [isHistogramExpanded, setIsHistogramExpanded] = useState(false);
  const [isPhotoFullscreen, setIsPhotoFullscreen] = useState(false);
  const isPhotoFullscreenRef = useRef(isPhotoFullscreen);
  isPhotoFullscreenRef.current = isPhotoFullscreen;
  const [stageImgLoadSeq, setStageImgLoadSeq] = useState(0);
  const [loadedDisplayUrl, setLoadedDisplayUrl] = useState<string | null>(null);
  const [isSlowImgDecode, setIsSlowImgDecode] = useState(false);
  const [photoOverlaySettings, setPhotoOverlaySettings] =
    useState<PhotoOverlaySettings>(() => readPhotoOverlaySettings());
  const [onDemandTakenMap, setOnDemandTakenMap] = useState<
    Record<string, { ms: number; label: string }>
  >({});
  const [isDeleteFinishMenuOpen, setIsDeleteFinishMenuOpen] = useState(false);

  useEffect(() => {
    return subscribePhotoOverlaySettings((next) => {
      setPhotoOverlaySettings(next);
    });
  }, []);

  const handleUpdatePhotoOverlaySettings = useCallback(
    (next: PhotoOverlaySettings) => {
      const saved = writePhotoOverlaySettings(next);
      setPhotoOverlaySettings(saved);
    },
    []
  );

  // On-demand group-photo face analysis state (never runs automatically!)
  const [faceAnalysisSettings, setFaceAnalysisSettings] =
    useState<FaceAnalysisSettings>(() => readFaceAnalysisSettings());
  const [rawFaceCacheByPhotoId, setRawFaceCacheByPhotoId] = useState<
    Record<string, PhotoRawFaceCacheRecord>
  >({});
  const [faceAnalysisProgress, setFaceAnalysisProgress] =
    useState<FaceAnalysisProgress | null>(null);
  const [faceAnalysisError, setFaceAnalysisError] = useState<string | null>(
    null
  );
  const [faceSortByRank, setFaceSortByRank] = useState(false);
  const faceAnalysisAbortRef = useRef<AbortController | null>(null);
  const [faceOverlayImageRect, setFaceOverlayImageRect] =
    useState<FaceOverlayImageRect | null>(null);

  useEffect(() => {
    return subscribeFaceAnalysisSettings((next) => {
      setFaceAnalysisSettings(next);
    });
  }, []);

  useEffect(() => {
    faceAnalysisAbortRef.current?.abort();
    faceAnalysisAbortRef.current = null;
    setRawFaceCacheByPhotoId({});
    setFaceAnalysisProgress(null);
    setFaceAnalysisError(null);
    setFaceSortByRank(false);
  }, [folder.id]);

  useEffect(() => {
    return () => {
      faceAnalysisAbortRef.current?.abort();
      faceAnalysisAbortRef.current = null;
    };
  }, []);

  const handleUpdateFaceAnalysisSettings = useCallback(
    (next: FaceAnalysisSettings) => {
      const saved = writeFaceAnalysisSettings(next);
      setFaceAnalysisSettings(saved);
    },
    []
  );

  const handleToggleFaceBoxes = useCallback(() => {
    setFaceAnalysisSettings((prev) => {
      const next = { ...prev, showFaceBoxes: !prev.showFaceBoxes };
      writeFaceAnalysisSettings(next);
      return next;
    });
  }, []);

  const exitPhotoFullscreen = useCallback(() => {
    setIsPhotoFullscreen(false);
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => {
          // Ignore fullscreen exit errors on WebView
        });
      }
    } catch {
      // Ignore fullscreen API errors
    }
  }, []);

  const togglePhotoFullscreen = useCallback(() => {
    triggerHaptic('selection', hapticSettingsRef.current);
    setIsPhotoFullscreen((prev) => {
      const next = !prev;
      try {
        if (next) {
          if (
            !document.fullscreenElement &&
            document.documentElement.requestFullscreen
          ) {
            void document.documentElement.requestFullscreen().catch(() => {
              // CSS fullscreen still fills 100dvh edge-to-edge
            });
          }
        } else if (document.fullscreenElement && document.exitFullscreen) {
          void document.exitFullscreen().catch(() => {
            // Ignore fullscreen exit errors
          });
        }
      } catch {
        // Ignore fullscreen API errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    return () => {
      try {
        if (document.fullscreenElement && document.exitFullscreen) {
          void document.exitFullscreen().catch(() => {});
        }
      } catch {
        // Ignore cleanup errors
      }
    };
  }, []);

  useEffect(() => {
    setIsDeleteFinishMenuOpen(false);
    setIsHistogramExpanded(false);
    exitPhotoFullscreen();
  }, [folder.id, isDeleteMode, exitPhotoFullscreen]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isDeleteFinishMenuOpen) {
          setIsDeleteFinishMenuOpen(false);
        } else if (isHistogramExpanded) {
          setIsHistogramExpanded(false);
        } else if (isPhotoFullscreen) {
          exitPhotoFullscreen();
        }
        return;
      }
      if (
        (e.key === 'f' || e.key === 'F') &&
        studioMode === 'detail' &&
        !isDrawerOpen &&
        !isDeleteFinishMenuOpen &&
        !(
          e.target instanceof HTMLElement &&
          (e.target.tagName === 'INPUT' ||
            e.target.tagName === 'TEXTAREA' ||
            e.target.isContentEditable)
        )
      ) {
        e.preventDefault();
        togglePhotoFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isDeleteFinishMenuOpen,
    isHistogramExpanded,
    isPhotoFullscreen,
    exitPhotoFullscreen,
    studioMode,
    isDrawerOpen,
    togglePhotoFullscreen,
  ]);
  const [exitingSwipeCard, setExitingSwipeCard] = useState<{
    key: string;
    url?: string;
    name: string;
    dir: 'left' | 'right';
    startX: number;
  } | null>(null);

  const [zoomContainerEl, setZoomContainerEl] = useState<HTMLDivElement | null>(
    null
  );
  const zoomContainerRef = useRef<HTMLDivElement | null>(null);
  const zoomLayerRef = useRef<HTMLDivElement | null>(null);
  const zoomImgRef = useRef<HTMLImageElement | null>(null);
  const zoomContainerOwnerRef = useRef<string | null>(null);
  const zoomLayerOwnerRef = useRef<string | null>(null);
  const zoomImgOwnerRef = useRef<string | null>(null);
  const zoomReadoutRef = useRef<HTMLSpanElement>(null);
  const zoomTransformRef = useRef<{ scale: number; tx: number; ty: number }>({
    scale: 1,
    tx: 0,
    ty: 0,
  });
  const zoomFocusNormRef = useRef<{ relX: number; relY: number }>({
    relX: 0.5,
    relY: 0.5,
  });
  const swipeAnimControlsRef = useRef<ReturnType<typeof animate> | null>(null);

  const dragX = useMotionValue(0);
  const cardRotate = useTransform(dragX, [-240, 0, 240], [-10, 0, 10]);
  const pickOpacity = useTransform(dragX, [35, 120], [0, 1]);
  const rejectOpacity = useTransform(dragX, [-35, -120], [0, 1]);
  const swipeThresholdSideRef = useRef<'pick' | 'reject' | null>(null);

  useEffect(() => {
    if (isPhotoFullscreen) {
      swipeAnimControlsRef.current?.stop();
      swipeAnimControlsRef.current = null;
      dragX.jump(0);
      swipeThresholdSideRef.current = null;
    }
  }, [isPhotoFullscreen, dragX]);

  useEffect(() => {
    return dragX.on('change', (latestX) => {
      if (isZoomed || isPhotoFullscreen) {
        swipeThresholdSideRef.current = null;
        return;
      }
      const nextSide: 'pick' | 'reject' | null =
        latestX > 105 ? 'pick' : latestX < -105 ? 'reject' : null;
      if (nextSide && nextSide !== swipeThresholdSideRef.current) {
        triggerHaptic('threshold', hapticSettingsRef.current);
      }
      swipeThresholdSideRef.current = nextSide;
    });
  }, [dragX, isZoomed, isPhotoFullscreen]);

  // Hydrate persisted ratings and resume position once when loaded for this folder
  useEffect(() => {
    if (!isDecisionsLoaded || ratingsHydrated) return;
    shardMapRef.current = initialShardMap;
    lastSavedEntriesRef.current = initialDecisions;

    const cleaned: Record<string, PersistedDecisionEntry> = {};
    for (const [fileId, entry] of Object.entries(initialDecisions)) {
      if (movedOutIds.has(fileId)) continue;
      cleaned[fileId] = entry;
    }

    if (!resumeInitDoneRef.current) {
      resumeInitDoneRef.current = true;
      if (
        initialResumeTarget &&
        (initialResumeTarget.shotId ||
          initialResumeTarget.fileName ||
          initialResumeTarget.stem)
      ) {
        setPendingResumeTarget(initialResumeTarget);
        setResumeImageReady(false);
        lastSavedResumeShotIdRef.current =
          initialResumeTarget.shotId ?? null;
      }
    }

    setRatingsMap(cleaned);
    setRatingsHydrated(true);
    if (Object.keys(cleaned).length > 0) {
      setSyncStatus('saved');
    }
  }, [
    isDecisionsLoaded,
    ratingsHydrated,
    initialDecisions,
    initialShardMap,
    initialResumeTarget,
    movedOutIds,
  ]);

  // Prune entries that were moved out or deleted externally once streaming completes
  useEffect(() => {
    if (!ratingsHydrated) return;
    setRatingsMap((prev) => {
      let changed = false;
      const next: Record<string, PersistedDecisionEntry> = {};
      for (const [fileId, entry] of Object.entries(prev)) {
        if (movedOutIds.has(fileId)) {
          changed = true;
          continue;
        }
        if (!photosById.has(fileId) && !isLoadingMore && !loadMoreError) {
          // Wait: double check if placeholder had a different ext or file really no longer exists
          changed = true;
          continue;
        }
        next[fileId] = entry;
      }
      return changed ? next : prev;
    });
  }, [ratingsHydrated, photosById, movedOutIds, isLoadingMore, loadMoreError]);

  const desiredEntries = useMemo(() => {
    const map: Record<string, PersistedDecisionEntry> = {};
    for (const [fileId, entry] of Object.entries(ratingsMap)) {
      if (movedOutIds.has(fileId)) continue;
      map[fileId] = entry;
    }
    return map;
  }, [ratingsMap, movedOutIds]);

  const desiredEntriesRef = useRef(desiredEntries);
  desiredEntriesRef.current = desiredEntries;

  const onPersistedStateChangeRef = useRef(onPersistedStateChange);
  onPersistedStateChangeRef.current = onPersistedStateChange;
  const persistedNotifyDirtyRef = useRef(false);

  useEffect(() => {
    if (!ratingsHydrated || !onPersistedStateChange) return;
    persistedNotifyDirtyRef.current = true;
    const timer = window.setTimeout(() => {
      persistedNotifyDirtyRef.current = false;
      const cursor = currentResumeCursorRef.current;
      onPersistedStateChange(
        desiredEntriesRef.current,
        shardMapRef.current,
        cursor ? { ...cursor, updatedAtMs: Date.now() } : undefined
      );
    }, 650);
    return () => {
      window.clearTimeout(timer);
    };
  }, [desiredEntries, ratingsHydrated, onPersistedStateChange]);

  useEffect(() => {
    return () => {
      if (!persistedNotifyDirtyRef.current) return;
      persistedNotifyDirtyRef.current = false;
      const cursor = currentResumeCursorRef.current;
      onPersistedStateChangeRef.current?.(
        desiredEntriesRef.current,
        shardMapRef.current,
        cursor ? { ...cursor, updatedAtMs: Date.now() } : undefined
      );
    };
  }, []);

  const flushPersistence = useCallback(async () => {
    if (!ratingsHydrated) return;
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    if (cursorSyncTimerRef.current !== null) {
      window.clearTimeout(cursorSyncTimerRef.current);
      cursorSyncTimerRef.current = null;
    }

    const runSync = async () => {
      const target = desiredEntriesRef.current;
      const prev = lastSavedEntriesRef.current;
      const upserts: Record<string, PersistedDecisionEntry> = {};
      const removals: string[] = [];

      for (const [id, entry] of Object.entries(target)) {
        const old = prev[id];
        if (
          !old ||
          old.decision !== entry.decision ||
          old.selectState !== entry.selectState ||
          old.deleteState !== entry.deleteState ||
          old.batchId !== entry.batchId ||
          old.pairedWith !== entry.pairedWith
        ) {
          upserts[id] = entry;
        }
      }
      for (const id of Object.keys(prev)) {
        if (!(id in target)) {
          removals.push(id);
        }
      }

      const cursorToSave = currentResumeCursorRef.current;
      const hasDecisionChanges =
        Object.keys(upserts).length > 0 || removals.length > 0;
      const hasCursorChange = Boolean(
        cursorToSave &&
          cursorToSave.shotId !== lastSavedResumeShotIdRef.current
      );

      if (!hasDecisionChanges && !hasCursorChange) {
        return;
      }

      setSyncStatus('saving');
      try {
        if (isLocalSource || !userId) {
          const summary = await saveLocalFolderDecisions({
            folderId: folder.id,
            folderName: folder.name,
            folderPath: folder.folderPath,
            entries: target,
            lastShotId: cursorToSave?.shotId,
            lastShotName: cursorToSave?.fileName,
          });
          lastSavedEntriesRef.current = target;
          if (cursorToSave?.shotId) {
            lastSavedResumeShotIdRef.current = cursorToSave.shotId;
          }
          setSyncStatus('saved');
          onFolderSummaryChange?.(summary);
          return;
        }

        const nextShards = await saveFolderDecisionDeltas({
          userId,
          folderId: folder.id,
          folderName: folder.name,
          folderPath: folder.folderPath,
          shardMap: shardMapRef.current,
          upserts,
          removals,
          lastShotId: cursorToSave?.shotId,
          lastShotName: cursorToSave?.fileName,
          forceFolderSummaryWrite: hasCursorChange,
        });
        shardMapRef.current = nextShards;
        lastSavedEntriesRef.current = target;
        if (cursorToSave?.shotId) {
          lastSavedResumeShotIdRef.current = cursorToSave.shotId;
        }
        setSyncStatus('saved');
        onPersistedStateChange?.(
          target,
          nextShards,
          cursorToSave ? { ...cursorToSave, updatedAtMs: Date.now() } : undefined
        );

        let pickCount = 0;
        let trashCount = 0;
        for (const e of Object.values(target)) {
          const resolved = resolveEntryStates(e);
          if (resolved.selectState === 'selected') pickCount++;
          if (resolved.deleteState === 'trash') trashCount++;
        }
        onFolderSummaryChange?.(
          Object.keys(target).length > 0 || Boolean(cursorToSave?.shotId)
            ? {
                folderId: folder.id,
                folderName: folder.name,
                ...(folder.folderPath ? { folderPath: folder.folderPath } : {}),
                keepCount: pickCount,
                trashCount,
                ...(cursorToSave?.shotId
                  ? { lastShotId: cursorToSave.shotId }
                  : {}),
                ...(cursorToSave?.fileName
                  ? { lastShotName: cursorToSave.fileName }
                  : {}),
                updatedAtMs: Date.now(),
              }
            : null
        );
      } catch {
        setSyncStatus('error');
      }
    };

    inFlightSyncRef.current = inFlightSyncRef.current.then(runSync, runSync);
    return inFlightSyncRef.current;
  }, [
    ratingsHydrated,
    isLocalSource,
    userId,
    folder.id,
    folder.name,
    folder.folderPath,
    onFolderSummaryChange,
    onPersistedStateChange,
  ]);

  // Debounced incremental sync whenever ratings change
  useEffect(() => {
    if (!ratingsHydrated) return;
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current);
    }
    syncTimerRef.current = window.setTimeout(() => {
      void flushPersistence();
    }, 350);

    return () => {
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
    };
  }, [desiredEntries, ratingsHydrated, flushPersistence]);

  // Flush saved progress + exact photo cursor when hiding tab, closing, or unmounting
  useEffect(() => {
    const handlePageHide = () => {
      void flushPersistence();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void flushPersistence();
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (cursorSyncTimerRef.current !== null) {
        window.clearTimeout(cursorSyncTimerRef.current);
        cursorSyncTimerRef.current = null;
      }
      void flushPersistence();
    };
  }, [flushPersistence]);

  // Count paired JPG+RAW groups and format filter counts
  const { pairCount, filterCounts } = useMemo(() => {
    let rawCount = 0;
    let stdCount = 0;
    const byStem = new Map<string, DrivePhotoFile[]>();

    for (const p of activePhotos) {
      if (p.isRaw) rawCount++;
      else stdCount++;

      const list = byStem.get(p.stem);
      if (list) list.push(p);
      else byStem.set(p.stem, [p]);
    }

    let pairs = 0;
    for (const group of byStem.values()) {
      const hasRaw = group.some((g) => g.isRaw);
      const hasStd = group.some((g) => !g.isRaw);
      if (hasRaw && hasStd) pairs++;
    }

    return {
      pairCount: pairs,
      filterCounts: {
        all: activePhotos.length,
        raw: rawCount,
        standard: stdCount,
      },
    };
  }, [activePhotos]);

  // Build ALL shots in chronological order for continuous Filmstrip & non-destructive curation
  const allOrderedShots = useMemo(
    () =>
      orderShotsChronologically(
        buildShotItems(settledPhotos, {
          pairEnabled: pairSelectEnabled,
          formatFilter,
        }),
        folder.sortOrder === 'newest-first' ? 'desc' : 'asc'
      ),
    [settledPhotos, pairSelectEnabled, formatFilter, folder.sortOrder]
  );

  // Buffer incoming Drive/local batches smoothly so background streaming never stutters active swipes or series comparison
  useEffect(() => {
    if (settledPhotos === activePhotos) return;
    if (settledPhotos.length === 0 || (!isLoadingMore && !activeBurstRef.current && !isZoomed)) {
      startTransition(() => {
        setSettledPhotos(activePhotos);
      });
      return;
    }
    if (activeBurstRef.current || isZoomed) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (!activeBurstRef.current) {
        startTransition(() => {
          setSettledPhotos(activePhotos);
        });
      }
    }, 260);
    return () => {
      window.clearTimeout(timer);
    };
  }, [activePhotos, settledPhotos, isLoadingMore, isZoomed]);

  const shotsById = useMemo(() => {
    const map = new Map<string, PhotoShotItem>();
    for (const s of allOrderedShots) {
      map.set(s.id, s);
    }
    return map;
  }, [allOrderedShots]);

  // Orthogonal Select vs Delete states per shot
  const { selectStateByShotId, deleteStateByShotId } = useMemo(() => {
    const selMap: Record<string, SelectModeState> = {};
    const delMap: Record<string, DeleteModeState> = {};
    for (const shot of allOrderedShots) {
      let hasSelected = false;
      let hasDimmed = false;
      let hasTrash = false;
      let hasSpared = false;
      for (const f of shot.files) {
        const resolved = resolveEntryStates(ratingsMap[f.id]);
        if (resolved.selectState === 'selected') hasSelected = true;
        else if (resolved.selectState === 'dimmed') hasDimmed = true;
        if (resolved.deleteState === 'trash') hasTrash = true;
        else if (resolved.deleteState === 'spared') hasSpared = true;
      }
      selMap[shot.id] = hasSelected
        ? 'selected'
        : hasDimmed
          ? 'dimmed'
          : 'unrated';
      delMap[shot.id] = hasTrash ? 'trash' : hasSpared ? 'spared' : 'unrated';
    }
    return { selectStateByShotId: selMap, deleteStateByShotId: delMap };
  }, [allOrderedShots, ratingsMap]);

  // Picked (ONLY selectState === 'selected'), Trash (ONLY deleteState === 'trash'), and Kept (non-deleted) files across the ENTIRE folder
  const {
    pickedShotsList,
    pickedFiles,
    pickedBytes,
    trashShotsList,
    trashFiles,
    trashBytes,
    keptFiles,
    keptShotCount,
    dimmedCount,
    sparedCount,
    unratedSelectCount,
    unratedDeleteCount,
  } = useMemo(() => {
    const pickedStems = new Set<string>();
    const pickedFileIdSet = new Set<string>();
    const trashStems = new Set<string>();
    const trashFileIdSet = new Set<string>();

    for (const [id, entry] of Object.entries(ratingsMap)) {
      if (movedOutIds.has(id)) continue;
      const photo = photosById.get(id);
      const stem = photo ? photo.stem : getFileStem(entry.name);
      const resolved = resolveEntryStates(entry);
      if (resolved.selectState === 'selected') {
        pickedFileIdSet.add(id);
        pickedStems.add(stem);
      }
      if (resolved.deleteState === 'trash') {
        trashFileIdSet.add(id);
        trashStems.add(stem);
      }
    }

    const pickedOut: DrivePhotoFile[] = [];
    let pickedSizeBytes = 0;
    const trashOut: DrivePhotoFile[] = [];
    let trashSizeBytes = 0;
    const keptOut: DrivePhotoFile[] = [];

    for (const p of activePhotos) {
      const isPicked =
        pickedFileIdSet.has(p.id) ||
        (pairSelectEnabled && pickedStems.has(p.stem));
      if (isPicked) {
        pickedOut.push(p);
        pickedSizeBytes += p.sizeBytes || 0;
      }
      const isTrash =
        trashFileIdSet.has(p.id) ||
        (pairSelectEnabled && trashStems.has(p.stem));
      if (isTrash) {
        trashOut.push(p);
        trashSizeBytes += p.sizeBytes || 0;
      } else {
        keptOut.push(p);
      }
    }

    const pShots: PhotoShotItem[] = [];
    const tShots: PhotoShotItem[] = [];
    let dCount = 0;
    let spCount = 0;
    let uSelect = 0;
    let uDelete = 0;

    for (const s of allOrderedShots) {
      const sel = selectStateByShotId[s.id] || 'unrated';
      if (sel === 'selected') pShots.push(s);
      else if (sel === 'dimmed') dCount++;
      else uSelect++;

      const del = deleteStateByShotId[s.id] || 'unrated';
      if (del === 'trash') tShots.push(s);
      else if (del === 'spared') spCount++;
      else uDelete++;
    }

    return {
      pickedShotsList: pShots,
      pickedFiles: pickedOut,
      pickedBytes: pickedSizeBytes,
      trashShotsList: tShots,
      trashFiles: trashOut,
      trashBytes: trashSizeBytes,
      keptFiles: keptOut,
      keptShotCount: Math.max(0, allOrderedShots.length - tShots.length),
      dimmedCount: dCount,
      sparedCount: spCount,
      unratedSelectCount: uSelect,
      unratedDeleteCount: uDelete,
    };
  }, [
    ratingsMap,
    movedOutIds,
    photosById,
    activePhotos,
    pairSelectEnabled,
    allOrderedShots,
    selectStateByShotId,
    deleteStateByShotId,
  ]);

  // Match pending resume target across all streamed shots (by fileId, exact filename, or stem)
  const matchedResumeShot = useMemo(() => {
    if (!pendingResumeTarget || allOrderedShots.length === 0) return null;
    if (pendingResumeTarget.shotId) {
      const targetId = pendingResumeTarget.shotId;
      const byExact = allOrderedShots.find(
        (s) => s.id === targetId || s.files.some((f) => f.id === targetId)
      );
      if (byExact) return byExact;
    }
    if (pendingResumeTarget.fileName) {
      const lowerName = pendingResumeTarget.fileName.toLowerCase();
      const byName = allOrderedShots.find(
        (s) =>
          s.primary.name.toLowerCase() === lowerName ||
          s.files.some((f) => f.name.toLowerCase() === lowerName)
      );
      if (byName) return byName;
    }
    const targetStem =
      pendingResumeTarget.stem ||
      (pendingResumeTarget.fileName
        ? getFileStem(pendingResumeTarget.fileName)
        : '');
    if (targetStem) {
      const byStem = allOrderedShots.find((s) => s.stem === targetStem);
      if (byStem) return byStem;
    }
    return null;
  }, [pendingResumeTarget, allOrderedShots]);

  const handleSkipResume = useCallback(() => {
    setPendingResumeTarget(null);
    setResumeImageReady(false);
  }, []);

  const allOrderedShotsRef = useRef(allOrderedShots);
  allOrderedShotsRef.current = allOrderedShots;

  const isAutoGroupingActive = autoSeriesEnabled || gallerySeriesEnabled;

  // Continuous automatic off-thread visual fingerprint scanner (runs in dedicated Web Worker):
  // scans outward from the active photo at concurrency 3 without blocking touch gestures,
  // never permanently blacklists aborted jobs, and commits batches cleanly via startTransition.
  useEffect(() => {
    if (
      isSeriesOpen ||
      !isAutoGroupingActive ||
      !visualSimilarityEnabled ||
      pendingResumeTarget ||
      allOrderedShots.length < 2
    ) {
      if (isSeriesOpen) {
        fingerprintWorkerClient.cancelAll();
      }
      return;
    }

    const controller = new AbortController();
    const bufferUpdates: Record<string, VisualFingerprint> = {};
    let flushTimer: number | null = null;
    let deferredFlushPending = false;

    const commitBufferedUpdates = () => {
      const keys = Object.keys(bufferUpdates);
      if (keys.length === 0) return;
      const copy = { ...bufferUpdates };
      for (const k of keys) {
        delete bufferUpdates[k];
      }
      startTransition(() => {
        setFingerprintsMap((prev) => ({ ...prev, ...copy }));
      });
    };

    const flushBatchWhenIdle = () => {
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (controller.signal.aborted || studioUnmountedRef.current) return;
      if (Object.keys(bufferUpdates).length === 0) return;

      if (!isTouchGestureActive()) {
        commitBufferedUpdates();
        return;
      }

      if (deferredFlushPending) return;
      deferredFlushPending = true;
      void waitForBackgroundSlot(controller.signal).then(() => {
        deferredFlushPending = false;
        if (controller.signal.aborted || studioUnmountedRef.current) return;
        if (!isTouchGestureActive()) {
          commitBufferedUpdates();
        } else {
          scheduleFlush();
        }
      });
    };

    const scheduleFlush = () => {
      if (flushTimer !== null) return;
      flushTimer = window.setTimeout(() => {
        flushTimer = null;
        flushBatchWhenIdle();
      }, 280);
    };

    const abortableSleep = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        if (controller.signal.aborted) {
          resolve();
          return;
        }
        const t = window.setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          window.clearTimeout(t);
          resolve();
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });

    const isEligible = (shot: PhotoShotItem): boolean => {
      const id = shot.primary.id;
      if (fingerprintsRef.current[id] || bufferUpdates[id]) return false;
      const localUrl =
        sharpMediaMapRef.current[id]?.url || tempPreviewMapRef.current[id];
      if (localUrl?.startsWith('blob:')) return true;
      return !attemptedFingerprintIdsRef.current.has(id);
    };

    const pickNextChunk = (maxChunk: number): PhotoShotItem[] => {
      const shots = allOrderedShotsRef.current;
      const n = shots.length;
      if (n < 2) return [];
      const activeId = displayedShotRef.current?.id;
      const foundIdx = activeId
        ? shots.findIndex((s) => s.id === activeId)
        : 0;
      const centerIdx = foundIdx === -1 ? 0 : foundIdx;

      const picked: PhotoShotItem[] = [];
      const seen = new Set<string>();
      const tryAdd = (shot: PhotoShotItem | undefined) => {
        if (!shot || seen.has(shot.id) || picked.length >= maxChunk) return;
        if (!isEligible(shot)) return;
        seen.add(shot.id);
        picked.push(shot);
      };

      // 1) Immediate neighborhood around current shot (current + 28 ahead + 6 behind)
      tryAdd(shots[centerIdx]);
      for (let i = centerIdx + 1; i < Math.min(n, centerIdx + 29); i++) {
        tryAdd(shots[i]);
      }
      for (let i = centerIdx - 1; i >= Math.max(0, centerIdx - 6); i--) {
        tryAdd(shots[i]);
      }

      // 2) Continuous forward wave toward end of folder
      for (let i = centerIdx + 29; i < n && picked.length < maxChunk; i++) {
        tryAdd(shots[i]);
      }

      // 3) Remaining earlier shots in folder
      for (let i = centerIdx - 7; i >= 0 && picked.length < maxChunk; i--) {
        tryAdd(shots[i]);
      }

      return picked;
    };

    let running = true;
    void (async () => {
      try {
        // Short initial settle so the first visible photo paints uncontested
        await abortableSleep(180);
        if (controller.signal.aborted || studioUnmountedRef.current) return;

        while (running && !controller.signal.aborted && !studioUnmountedRef.current) {
          await waitForBackgroundSlot(controller.signal);
          if (controller.signal.aborted || studioUnmountedRef.current) break;

          const chunk = pickNextChunk(18);
          if (chunk.length === 0) break;

          let cursor = 0;
          const runWorker = async () => {
            while (
              !controller.signal.aborted &&
              !studioUnmountedRef.current &&
              cursor < chunk.length
            ) {
              const shot = chunk[cursor++];
              if (!shot) break;
              const file = shot.primary;
              if (fingerprintsRef.current[file.id] || bufferUpdates[file.id]) {
                continue;
              }

              await waitForBackgroundSlot(controller.signal);
              if (controller.signal.aborted || studioUnmountedRef.current) break;
              if (!isLocalSource) {
                if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                  break;
                }
                await waitForDriveRateLimitClear(controller.signal);
                if (controller.signal.aborted || studioUnmountedRef.current) break;
              }

              const existingLocalUrl =
                sharpMediaMapRef.current[file.id]?.url ||
                tempPreviewMapRef.current[file.id];

              const res = await fingerprintWorkerClient.computeOffThreadResult(
                accessToken,
                file,
                {
                  existingLocalUrl,
                  signal: controller.signal,
                }
              );

              if (controller.signal.aborted || studioUnmountedRef.current) break;

              // Only mark as attempted when genuinely completed (never on abort, offline, or Drive rate-limit!)
              const transientDriveFailure =
                !isLocalSource &&
                !res.fingerprint &&
                ((typeof navigator !== 'undefined' && navigator.onLine === false) ||
                  getDriveRateLimitWaitMs() > 0);
              if (!res.aborted && !transientDriveFailure) {
                attemptedFingerprintIdsRef.current.add(file.id);
              }

              if (res.fingerprint) {
                bufferUpdates[file.id] = res.fingerprint;
                if (
                  Object.keys(bufferUpdates).length >= 6 &&
                  !isTouchGestureActive()
                ) {
                  flushBatchWhenIdle();
                } else {
                  scheduleFlush();
                }
              }
            }
          };

          if (
            !isLocalSource &&
            typeof navigator !== 'undefined' &&
            navigator.onLine === false
          ) {
            break;
          }

          const workerCount = Math.min(isLocalSource ? 3 : 2, chunk.length);
          await Promise.all(
            Array.from({ length: workerCount }, () => runWorker())
          );

          if (!controller.signal.aborted && !studioUnmountedRef.current) {
            flushBatchWhenIdle();
            await abortableSleep(isLocalSource ? 12 : 120);
          }
        }
      } finally {
        running = false;
        if (!controller.signal.aborted && !studioUnmountedRef.current) {
          flushBatchWhenIdle();
        }
      }
    })();

    return () => {
      running = false;
      controller.abort();
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
    };
  }, [
    isSeriesOpen,
    isAutoGroupingActive,
    visualSimilarityEnabled,
    pendingResumeTarget,
    allOrderedShots.length,
    accessToken,
    isLocalSource,
    reconnectSeq,
  ]);

  const analyzedVisualCount = useMemo(() => {
    let count = 0;
    for (const s of allOrderedShots) {
      if (fingerprintsMap[s.primary.id]) count++;
    }
    return count;
  }, [allOrderedShots, fingerprintsMap]);

  // Compute automatic burst groups only when filmstrip auto-series, gallery series, or full scan is active
  const autoBurstGroups = useMemo(() => {
    if (!isAutoGroupingActive) return [];
    const liveGroups = groupShotsIntoSeries(allOrderedShots, {
      maxGapMs: 3000,
      visualEnabled: visualSimilarityEnabled,
      fingerprints: fingerprintsMap,
      sensitivity: similaritySensitivity,
      calibration: effectiveCalibration,
    });
    if (rememberedAutoSeries.length === 0) return liveGroups;
    if (
      rememberedAutoSeriesMeta &&
      (rememberedAutoSeriesMeta.sensitivity !== similaritySensitivity ||
        rememberedAutoSeriesMeta.visualEnabled !== visualSimilarityEnabled)
    ) {
      return liveGroups;
    }

    const shotIndexById = new Map<string, number>();
    for (let i = 0; i < allOrderedShots.length; i++) {
      shotIndexById.set(allOrderedShots[i].id, i);
    }

    const hasShotFingerprint = (shot: PhotoShotItem): boolean => {
      if (fingerprintsMap[shot.primary.id]) return true;
      for (const f of shot.files) {
        if (fingerprintsMap[f.id]) return true;
      }
      return false;
    };

    const coveredShotIds = new Set<string>();
    for (const g of liveGroups) {
      for (const s of g.shots) coveredShotIds.add(s.id);
    }
    const merged = [...liveGroups];
    for (const rem of rememberedAutoSeries) {
      const indexed: Array<{ idx: number; shot: PhotoShotItem }> = [];
      const seen = new Set<string>();
      for (const id of rem.shotIds) {
        if (seen.has(id)) continue;
        const shot = shotsById.get(id);
        const idx = shot ? shotIndexById.get(shot.id) : undefined;
        if (!shot || idx === undefined) continue;
        seen.add(id);
        indexed.push({ idx, shot });
      }
      if (indexed.length < 2) continue;
      indexed.sort((a, b) => a.idx - b.idx);

      // Strictly split remembered auto-series into contiguous adjacent runs (currIdx === prevIdx + 1)
      const runs: PhotoShotItem[][] = [];
      let currentRun: PhotoShotItem[] = [indexed[0].shot];
      let prevIdx = indexed[0].idx;
      for (let k = 1; k < indexed.length; k++) {
        if (indexed[k].idx === prevIdx + 1) {
          currentRun.push(indexed[k].shot);
        } else {
          if (currentRun.length >= 2) runs.push(currentRun);
          currentRun = [indexed[k].shot];
        }
        prevIdx = indexed[k].idx;
      }
      if (currentRun.length >= 2) runs.push(currentRun);

      for (let r = 0; r < runs.length; r++) {
        const run = runs[r];
        if (!run.every((s) => !coveredShotIds.has(s.id))) continue;
        // Once live fingerprints exist for every shot in this run, liveGroups is authoritative —
        // never resurrect a cached group that the current adjacent-only threshold rejected.
        if (
          visualSimilarityEnabled &&
          run.every((s) => hasShotFingerprint(s))
        ) {
          continue;
        }
        const distinctStems = new Set(run.map((s) => s.stem));
        if (distinctStems.size < 2) continue;
        for (const s of run) coveredShotIds.add(s.id);
        merged.push({
          id: runs.length === 1 ? rem.id : `${rem.id}-r${r}`,
          shots: run,
          startTimeMs: rem.startTimeMs,
          endTimeMs: rem.endTimeMs,
          durationSec: rem.durationSec,
          timeLabel: rem.timeLabel,
          matchReason: rem.matchReason,
        });
      }
    }
    return merged;
  }, [
    allOrderedShots,
    shotsById,
    isAutoGroupingActive,
    visualSimilarityEnabled,
    fingerprintsMap,
    similaritySensitivity,
    effectiveCalibration,
    rememberedAutoSeries,
    rememberedAutoSeriesMeta,
  ]);

  // Locked manual series ALWAYS resolve first and stay intact even when auto-series on the filmstrip is OFF
  const burstGroups = useMemo(
    () =>
      mergeManualAndAutoSeries(
        allOrderedShots,
        manualSeries,
        autoBurstGroups,
        { includeAuto: isAutoGroupingActive }
      ),
    [allOrderedShots, manualSeries, autoBurstGroups, isAutoGroupingActive]
  );

  const burstGroupByShotId = useMemo(() => {
    const map = new Map<string, PhotoBurstGroup>();
    for (const g of burstGroups) {
      for (const shot of g.shots) {
        map.set(shot.id, g);
        for (const f of shot.files) {
          map.set(f.id, g);
        }
      }
    }
    return map;
  }, [burstGroups]);

  // In Výběr ('select'), whenever ≥1 photo in a series is selected, unselected siblings automatically dim gray (never condemned to deletion!)
  const autoDimmedShotIds = useMemo(() => {
    const dimmed = new Set<string>();
    if (isDeleteMode) return dimmed;
    for (const g of burstGroups) {
      if (g.shots.some((s) => selectStateByShotId[s.id] === 'selected')) {
        for (const s of g.shots) {
          if (selectStateByShotId[s.id] !== 'selected') {
            dimmed.add(s.id);
          }
        }
      }
    }
    if (activeSeriesShotIds.size >= 2) {
      let anyPinnedSelected = false;
      for (const id of activeSeriesShotIds) {
        if (selectStateByShotId[id] === 'selected') {
          anyPinnedSelected = true;
          break;
        }
      }
      if (anyPinnedSelected) {
        for (const id of activeSeriesShotIds) {
          if (selectStateByShotId[id] !== 'selected') {
            dimmed.add(id);
          }
        }
      }
    }
    return dimmed;
  }, [isDeleteMode, burstGroups, selectStateByShotId, activeSeriesShotIds]);

  // Selection/Delete status counts over the currently format-filtered folder
  const statusFilterCounts = useMemo(() => {
    let unratedSelect = 0;
    let selected = 0;
    let dimmed = 0;
    let unratedDelete = 0;
    let spared = 0;
    let trash = 0;

    for (const s of allOrderedShots) {
      const sel = selectStateByShotId[s.id] || 'unrated';
      if (sel === 'selected') {
        selected++;
      } else if (sel === 'dimmed' || autoDimmedShotIds.has(s.id)) {
        dimmed++;
      } else {
        unratedSelect++;
      }

      const del = deleteStateByShotId[s.id] || 'unrated';
      if (del === 'trash') {
        trash++;
      } else if (del === 'spared') {
        spared++;
      } else {
        unratedDelete++;
      }
    }

    return {
      all: allOrderedShots.length,
      unrated: isDeleteMode ? unratedDelete : unratedSelect,
      selected,
      dimmed,
      spared,
      trash,
    };
  }, [
    allOrderedShots,
    selectStateByShotId,
    deleteStateByShotId,
    autoDimmedShotIds,
    isDeleteMode,
  ]);

  // Displayed chronological shots after applying the active statusFilter
  const filteredOrderedShots = useMemo(() => {
    if (statusFilter === 'all') return allOrderedShots;
    return allOrderedShots.filter((s) => {
      if (isDeleteMode) {
        const del = deleteStateByShotId[s.id] || 'unrated';
        if (statusFilter === 'unrated') return del === 'unrated';
        if (statusFilter === 'spared') return del === 'spared';
        if (statusFilter === 'trash') return del === 'trash';
        return true;
      }
      const sel = selectStateByShotId[s.id] || 'unrated';
      const isDimmedOrAuto = sel === 'dimmed' || autoDimmedShotIds.has(s.id);
      if (statusFilter === 'unrated') {
        return sel === 'unrated' && !autoDimmedShotIds.has(s.id);
      }
      if (statusFilter === 'selected') return sel === 'selected';
      if (statusFilter === 'dimmed') return isDimmedOrAuto;
      return true;
    });
  }, [
    allOrderedShots,
    statusFilter,
    isDeleteMode,
    deleteStateByShotId,
    selectStateByShotId,
    autoDimmedShotIds,
  ]);

  const filteredShotsById = useMemo(() => {
    if (statusFilter === 'all') return shotsById;
    const map = new Map<string, PhotoShotItem>();
    for (const s of filteredOrderedShots) {
      map.set(s.id, s);
    }
    return map;
  }, [statusFilter, shotsById, filteredOrderedShots]);

  // Browsable shots for stepping in the active workflow mode & status filter
  const browsableShots = useMemo(() => {
    if (statusFilter !== 'all') {
      return filteredOrderedShots;
    }
    return isDeleteMode
      ? filteredOrderedShots.filter(
          (s) => (deleteStateByShotId[s.id] || 'unrated') !== 'trash'
        )
      : filteredOrderedShots;
  }, [filteredOrderedShots, statusFilter, isDeleteMode, deleteStateByShotId]);

  // Resolve displayedShot cleanly without unexpected jumps as background batches arrive
  const displayedShot: PhotoShotItem | null = useMemo(() => {
    if (filteredOrderedShots.length === 0) return null;
    if (pendingResumeTarget && statusFilter === 'all') {
      return matchedResumeShot;
    }
    if (activeShotId) {
      const exact = filteredShotsById.get(activeShotId);
      if (exact) return exact;
      const byInnerFile = filteredOrderedShots.find((s) =>
        s.files.some((f) => f.id === activeShotId)
      );
      if (byInnerFile) return byInnerFile;
    }
    return browsableShots[0] || filteredOrderedShots[0] || null;
  }, [
    filteredOrderedShots,
    pendingResumeTarget,
    statusFilter,
    matchedResumeShot,
    filteredShotsById,
    activeShotId,
    browsableShots,
  ]);

  // Synchronize initial activeShotId once shots appear — never jump to #1 while waiting on resume target
  useEffect(() => {
    if (!ratingsHydrated || filteredOrderedShots.length === 0) return;
    if (pendingResumeTarget && statusFilter === 'all') {
      if (matchedResumeShot && activeShotId !== matchedResumeShot.id) {
        setActiveShotId(matchedResumeShot.id);
      }
      return;
    }
    if (!activeShotId || !filteredShotsById.has(activeShotId)) {
      const firstPreferred = browsableShots[0] || filteredOrderedShots[0];
      if (firstPreferred) {
        setActiveShotId(firstPreferred.id);
      }
    }
  }, [
    ratingsHydrated,
    filteredOrderedShots,
    pendingResumeTarget,
    statusFilter,
    matchedResumeShot,
    filteredShotsById,
    activeShotId,
    browsableShots,
  ]);

  const displayedPhoto = displayedShot?.primary || null;

  // Track culled file IDs and whether the entire folder is culled for 24h/7d retention & preload suppression
  const { culledFileIds, isFolderFullyCulled } = useMemo(() => {
    const culled = new Set<string>(movedOutIds);
    let unculledShots = 0;

    for (const shot of allOrderedShots) {
      const isUnculled = isDeleteMode
        ? (deleteStateByShotId[shot.id] || 'unrated') === 'unrated'
        : (selectStateByShotId[shot.id] || 'unrated') === 'unrated' &&
          !autoDimmedShotIds.has(shot.id);
      if (isUnculled) {
        unculledShots++;
      } else {
        for (const f of shot.files) {
          culled.add(f.id);
        }
      }
    }

    const fullyCulled =
      ratingsHydrated &&
      !isLoadingMore &&
      !loadMoreError &&
      allOrderedShots.length > 0 &&
      unculledShots === 0;

    return { culledFileIds: culled, isFolderFullyCulled: fullyCulled };
  }, [
    movedOutIds,
    allOrderedShots,
    isDeleteMode,
    deleteStateByShotId,
    selectStateByShotId,
    autoDimmedShotIds,
    ratingsHydrated,
    isLoadingMore,
    loadMoreError,
  ]);
  culledFileIdsRef.current = culledFileIds;

  // Apply any remembered enriched timestamps as additional photo batches arrive
  useEffect(() => {
    const rememberedTs = rememberedTimestampsRef.current;
    if (!onUpdatePhotoTimestamps || Object.keys(rememberedTs).length === 0) {
      return;
    }
    const patch: Record<string, { ms: number; label: string }> = {};
    for (const p of activePhotos) {
      if (p.takenAtMs === null && rememberedTs[p.id]) {
        patch[p.id] = rememberedTs[p.id];
      }
    }
    if (Object.keys(patch).length > 0) {
      onUpdatePhotoTimestamps(patch);
    }
  }, [activePhotos, onUpdatePhotoTimestamps]);

  // Incremental 24h/7d IndexedDB culling timestamps (never pins entire unculled folder in RAM or re-scans all IDB rows per swipe)
  const prevCulledFileIdsRef = useRef<Set<string> | null>(null);
  const prevFolderFullyCulledRef = useRef<boolean | null>(null);

  useEffect(() => {
    prevCulledFileIdsRef.current = null;
    prevFolderFullyCulledRef.current = null;
  }, [folder.id]);

  useEffect(() => {
    if (!ratingsHydrated || allOrderedShots.length === 0) return;

    const prevCulled = prevCulledFileIdsRef.current;
    const prevFolderCulled = prevFolderFullyCulledRef.current;

    const timer = window.setTimeout(() => {
      if (prevCulled === null) {
        void syncPhotosCulledState(folder.id, culledFileIds);
      } else {
        const newlyCulled: string[] = [];
        const newlyUnculled: string[] = [];
        for (const id of culledFileIds) {
          if (!prevCulled.has(id)) newlyCulled.push(id);
        }
        for (const id of prevCulled) {
          if (!culledFileIds.has(id)) newlyUnculled.push(id);
        }
        if (newlyCulled.length > 0 || newlyUnculled.length > 0) {
          void updatePhotosCulledStateIncremental(newlyCulled, newlyUnculled);
        }
      }
      prevCulledFileIdsRef.current = new Set(culledFileIds);

      if (prevFolderCulled !== isFolderFullyCulled) {
        prevFolderFullyCulledRef.current = isFolderFullyCulled;
        void syncFolderCulledStatus(folder.id, isFolderFullyCulled);
      }
    }, 650);

    return () => window.clearTimeout(timer);
  }, [
    ratingsHydrated,
    folder.id,
    allOrderedShots.length,
    culledFileIds,
    isFolderFullyCulled,
  ]);

  const lastSavedSeriesMemorySigRef = useRef<string>('');
  const pendingSeriesMemoryPersistRef = useRef<{
    sig: string;
    buildAndSave: () => Promise<void>;
  } | null>(null);

  // Persist detected series groupings & perceptual fingerprints per folder (kept 7 days after culling)
  // Heavily debounced + deep-idle gated so IndexedDB writes never stall active scrubbing,
  // with an immediate safety flush on tab hide / pagehide / unmount.
  useEffect(() => {
    if (!ratingsHydrated || allOrderedShots.length === 0) return;
    const fpCount = Object.keys(fingerprintsMap).length;
    if (autoBurstGroups.length === 0 && fpCount === 0) return;

    const autoSig = `${autoBurstGroups.length}:${autoBurstGroups[0]?.id || ''}:${autoBurstGroups[autoBurstGroups.length - 1]?.id || ''}`;
    const currentSig = `${folder.id}|${fpCount}|${autoSig}|${similaritySensitivity}|${visualSimilarityEnabled ? 1 : 0}|${isFolderFullyCulled ? 1 : 0}|${allOrderedShots.length}`;
    if (currentSig === lastSavedSeriesMemorySigRef.current) return;

    const buildAndSave = async () => {
      if (currentSig === lastSavedSeriesMemorySigRef.current) return;
      lastSavedSeriesMemorySigRef.current = currentSig;

      const serializedAuto: RememberedAutoSeriesEntry[] = autoBurstGroups.map(
        (g) => ({
          id: g.id,
          shotIds: g.shots.map((s) => s.id),
          stems: g.shots.map((s) => s.stem),
          startTimeMs: g.startTimeMs,
          endTimeMs: g.endTimeMs,
          durationSec: g.durationSec,
          timeLabel: g.timeLabel,
          matchReason: g.matchReason,
        })
      );
      const timestampsToSave: Record<string, { ms: number; label: string }> = {
        ...rememberedTimestampsRef.current,
      };
      for (const s of allOrderedShots) {
        if (s.takenAtMs !== null && s.takenAtLabel) {
          timestampsToSave[s.primary.id] = {
            ms: s.takenAtMs,
            label: s.takenAtLabel,
          };
        }
      }
      rememberedTimestampsRef.current = timestampsToSave;
      await saveFolderSeriesMemory({
        folderId: folder.id,
        folderName: folder.name,
        autoSeries: serializedAuto,
        fingerprints: fingerprintsMap,
        enrichedTimestamps: timestampsToSave,
        sensitivity: similaritySensitivity,
        visualEnabled: visualSimilarityEnabled,
        isFolderCulled: isFolderFullyCulled,
        totalShotsCount: allOrderedShots.length,
      });
    };

    pendingSeriesMemoryPersistRef.current = { sig: currentSig, buildAndSave };

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        await waitForDeepIdle(900, controller.signal);
        if (controller.signal.aborted) return;
        await buildAndSave();
      })();
    }, 6_000);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    ratingsHydrated,
    folder.id,
    folder.name,
    allOrderedShots,
    autoBurstGroups,
    fingerprintsMap,
    similaritySensitivity,
    visualSimilarityEnabled,
    isFolderFullyCulled,
  ]);

  useEffect(() => {
    const flushPendingSeriesMemory = () => {
      const pending = pendingSeriesMemoryPersistRef.current;
      if (pending && pending.sig !== lastSavedSeriesMemorySigRef.current) {
        void pending.buildAndSave();
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingSeriesMemory();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', flushPendingSeriesMemory);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', flushPendingSeriesMemory);
      flushPendingSeriesMemory();
    };
  }, []);

  const underlyingBurstGroup: PhotoBurstGroup | null = useMemo(() => {
    if (!displayedShot) return null;
    return burstGroupByShotId.get(displayedShot.id) || null;
  }, [displayedShot, burstGroupByShotId]);

  const activeBurstGroup: PhotoBurstGroup | null = useMemo(() => {
    if (!underlyingBurstGroup) return null;
    if (studioMode === 'gallery') {
      return gallerySeriesEnabled || underlyingBurstGroup.isManual
        ? underlyingBurstGroup
        : null;
    }
    // When filmstrip series toggle (autoSeriesEnabled) is OFF in detail view,
    // show zero series on the strip unless the user explicitly opened/pinned this photo's series.
    if (autoSeriesEnabled || isSeriesOpen || activeSeriesShotIds.size > 0) {
      return underlyingBurstGroup;
    }
    return null;
  }, [
    underlyingBurstGroup,
    studioMode,
    gallerySeriesEnabled,
    autoSeriesEnabled,
    isSeriesOpen,
    activeSeriesShotIds.size,
  ]);

  const activeBurstSeriesIndex = useMemo(() => {
    if (burstGroups.length === 0) return -1;
    if (activeBurstGroup) {
      const idx = burstGroups.findIndex((g) => g.id === activeBurstGroup.id);
      if (idx !== -1) return idx;
    }
    if (displayedShot) {
      const idx = burstGroups.findIndex((g) =>
        g.shots.some((s) => s.id === displayedShot.id)
      );
      if (idx !== -1) return idx;
    }
    if (activeSeriesShotIds.size > 0) {
      const idx = burstGroups.findIndex((g) =>
        g.shots.some((s) => activeSeriesShotIds.has(s.id))
      );
      if (idx !== -1) return idx;
    }
    return -1;
  }, [burstGroups, activeBurstGroup, displayedShot, activeSeriesShotIds]);

  // Build activeSeriesBaseShots: in Výběr keep all frames in series; in Mazání hide already-trashed frames
  const activeSeriesBaseShots: PhotoShotItem[] = useMemo(() => {
    const rawList =
      activeSeriesShotIds.size > 0
        ? allOrderedShots.filter((s) => activeSeriesShotIds.has(s.id))
        : activeBurstGroup
          ? activeBurstGroup.shots
          : [];
    if (!isDeleteMode) return rawList;
    return rawList.filter(
      (s) => (deleteStateByShotId[s.id] || 'unrated') !== 'trash'
    );
  }, [
    activeSeriesShotIds,
    allOrderedShots,
    activeBurstGroup,
    isDeleteMode,
    deleteStateByShotId,
  ]);

  const evaluatedSeriesFaces = useMemo(() => {
    if (activeSeriesBaseShots.length === 0) return [];
    const hasAnyRaw = activeSeriesBaseShots.some((s) =>
      Boolean(rawFaceCacheByPhotoId[s.primary.id])
    );
    if (!hasAnyRaw) return [];
    return evaluateSeriesFaceAnalysis({
      shots: activeSeriesBaseShots.map((s) => ({
        shotId: s.id,
        photoId: s.primary.id,
        raw: rawFaceCacheByPhotoId[s.primary.id] || null,
      })),
      blinkThreshold: faceAnalysisSettings.blinkThreshold,
    });
  }, [
    activeSeriesBaseShots,
    rawFaceCacheByPhotoId,
    faceAnalysisSettings.blinkThreshold,
  ]);

  const evaluatedFaceByShotId = useMemo(() => {
    const map: Record<string, EvaluatedPhotoFaceAnalysis> = {};
    for (const item of evaluatedSeriesFaces) {
      map[item.shotId] = item;
    }
    return map;
  }, [evaluatedSeriesFaces]);

  const displayedFaceAnalysis = displayedShot
    ? evaluatedFaceByShotId[displayedShot.id] || null
    : null;

  const activeComparisonShots: PhotoShotItem[] = useMemo(() => {
    if (
      !isSeriesOpen ||
      !faceSortByRank ||
      isEditingSeries ||
      evaluatedSeriesFaces.length === 0
    ) {
      return activeSeriesBaseShots;
    }
    return activeSeriesBaseShots.slice().sort((a, b) => {
      const ra = evaluatedFaceByShotId[a.id]?.rank ?? Number.POSITIVE_INFINITY;
      const rb = evaluatedFaceByShotId[b.id]?.rank ?? Number.POSITIVE_INFINITY;
      return ra - rb;
    });
  }, [
    activeSeriesBaseShots,
    isSeriesOpen,
    faceSortByRank,
    isEditingSeries,
    evaluatedSeriesFaces.length,
    evaluatedFaceByShotId,
  ]);

  const activeComparisonIds = useMemo(
    () => new Set(activeComparisonShots.map((s) => s.id)),
    [activeComparisonShots]
  );

  const isComparisonActive = isSeriesOpen && activeComparisonShots.length >= 1;
  activeBurstRef.current = isComparisonActive;

  const openSeriesPinnedCount = useMemo(() => {
    if (
      !isSeriesOpen ||
      activeComparisonShots.length === 0 ||
      selectedSeriesMultiIds.size === 0
    ) {
      return 0;
    }
    let count = 0;
    for (const s of activeComparisonShots) {
      if (selectedSeriesMultiIds.has(s.id)) count++;
    }
    return count;
  }, [isSeriesOpen, activeComparisonShots, selectedSeriesMultiIds]);

  const openSeriesSwipeFinalCount = useMemo(() => {
    if (!isSeriesOpen || !displayedShot || openSeriesPinnedCount === 0) {
      return 1;
    }
    return selectedSeriesMultiIds.has(displayedShot.id)
      ? openSeriesPinnedCount
      : openSeriesPinnedCount + 1;
  }, [
    isSeriesOpen,
    displayedShot,
    openSeriesPinnedCount,
    selectedSeriesMultiIds,
  ]);

  // Also fingerprint the active displayed photo off-thread as soon as a local blob preview resolves and UI is idle
  useEffect(() => {
    if (
      isSeriesOpen ||
      !isAutoGroupingActive ||
      !visualSimilarityEnabled ||
      !displayedPhoto
    ) {
      return;
    }
    if (fingerprintsRef.current[displayedPhoto.id]) return;
    const localUrl =
      sharpMediaMap[displayedPhoto.id]?.url ||
      tempPreviewMap[displayedPhoto.id];
    if (!localUrl?.startsWith('blob:')) return;

    const controller = new AbortController();
    void (async () => {
      await waitForBackgroundSlot(controller.signal);
      if (controller.signal.aborted || fingerprintsRef.current[displayedPhoto.id]) {
        return;
      }
      const fp = await fingerprintWorkerClient.computeOffThread(
        accessToken,
        displayedPhoto,
        {
          existingLocalUrl: localUrl,
          signal: controller.signal,
        }
      );
      if (!controller.signal.aborted && fp && !studioUnmountedRef.current) {
        if (isSystemBusyForBackground()) {
          await waitForBackgroundSlot(controller.signal);
          if (controller.signal.aborted || studioUnmountedRef.current) return;
        }
        startTransition(() => {
          setFingerprintsMap((prev) =>
            prev[displayedPhoto.id] ? prev : { ...prev, [displayedPhoto.id]: fp }
          );
        });
      }
    })();

    return () => {
      controller.abort();
    };
  }, [
    isSeriesOpen,
    isAutoGroupingActive,
    visualSimilarityEnabled,
    displayedPhoto,
    sharpMediaMap,
    tempPreviewMap,
    accessToken,
  ]);

  // Determine the card visually peeking behind the active card
  const nextPeekShot: PhotoShotItem | null = useMemo(() => {
    if (!displayedShot) return null;
    if (isComparisonActive) {
      const idx = activeComparisonShots.findIndex(
        (s) => s.id === displayedShot.id
      );
      if (idx >= 0 && idx + 1 < activeComparisonShots.length) {
        return activeComparisonShots[idx + 1];
      }
    }
    const browseIdx = browsableShots.findIndex(
      (s) => s.id === displayedShot.id
    );
    if (browseIdx >= 0 && browseIdx + 1 < browsableShots.length) {
      return browsableShots[browseIdx + 1];
    }
    return null;
  }, [
    displayedShot,
    isComparisonActive,
    activeComparisonShots,
    browsableShots,
  ]);
  const nextPeekPhoto = nextPeekShot?.primary || null;
  const activeComparisonIdsRef = useRef(activeComparisonIds);
  activeComparisonIdsRef.current = activeComparisonIds;
  const nextPeekPhotoIdRef = useRef<string | null>(nextPeekPhoto?.id ?? null);
  nextPeekPhotoIdRef.current = nextPeekPhoto?.id ?? null;

  // Compute the next 3 upcoming images in the active queue for off-thread Worker high-res decoding
  const nextThreeQueueFiles: DrivePhotoFile[] = useMemo(() => {
    if (!displayedShot) return [];
    const result: DrivePhotoFile[] = [];
    const seenIds = new Set<string>([displayedShot.primary.id]);

    const pushShot = (shot: PhotoShotItem | undefined | null) => {
      if (!shot || result.length >= NEXT_QUEUE_DECODE_COUNT) return;
      const file = shot.primary;
      if (!file?.id || seenIds.has(file.id)) return;
      seenIds.add(file.id);
      result.push(file);
    };

    if (isComparisonActive) {
      const compIdx = activeComparisonShots.findIndex(
        (s) => s.id === displayedShot.id
      );
      if (compIdx !== -1) {
        for (
          let i = compIdx + 1;
          i < activeComparisonShots.length &&
          result.length < NEXT_QUEUE_DECODE_COUNT;
          i++
        ) {
          pushShot(activeComparisonShots[i]);
        }
        // If near the end of an open series, fill remaining lookahead slots with immediate neighbors
        for (
          let i = compIdx - 1;
          i >= 0 && result.length < NEXT_QUEUE_DECODE_COUNT;
          i--
        ) {
          pushShot(activeComparisonShots[i]);
        }
      }
      return result;
    }

    // 1. Immediate next card peeking behind the active card
    pushShot(nextPeekShot);

    // 2. Next unculled shots ahead in browsable timeline
    const browseIdx = browsableShots.findIndex(
      (s) => s.id === displayedShot.id
    );
    if (browseIdx !== -1) {
      for (
        let i = browseIdx + 1;
        i < browsableShots.length && result.length < NEXT_QUEUE_DECODE_COUNT;
        i++
      ) {
        const cand = browsableShots[i];
        if (!culledFileIds.has(cand.primary.id)) {
          pushShot(cand);
        }
      }
    }

    // 3. Fill up to 3 from upcoming unculled shots in chronological order
    const allIdx = allOrderedShots.findIndex((s) => s.id === displayedShot.id);
    if (allIdx !== -1) {
      for (
        let i = allIdx + 1;
        i < allOrderedShots.length && result.length < NEXT_QUEUE_DECODE_COUNT;
        i++
      ) {
        const cand = allOrderedShots[i];
        if (!culledFileIds.has(cand.primary.id)) {
          pushShot(cand);
        }
      }
    }

    // 4. Fallback to sequential upcoming shots (e.g. when reviewing an already-culled folder)
    if (browseIdx !== -1) {
      for (
        let i = browseIdx + 1;
        i < browsableShots.length && result.length < NEXT_QUEUE_DECODE_COUNT;
        i++
      ) {
        pushShot(browsableShots[i]);
      }
    }
    if (allIdx !== -1) {
      for (
        let i = allIdx + 1;
        i < allOrderedShots.length && result.length < NEXT_QUEUE_DECODE_COUNT;
        i++
      ) {
        pushShot(allOrderedShots[i]);
      }
    }

    return result;
  }, [
    displayedShot,
    isComparisonActive,
    activeComparisonShots,
    nextPeekShot,
    browsableShots,
    allOrderedShots,
    culledFileIds,
  ]);

  // Collect primary files missing EXIF timestamps once per folder/photo list update
  // (the background EXIF enricher dynamically orders batches around displayedShotRef.current).
  const missingExifPhotos = useMemo(() => {
    const stemHasTime = new Set<string>();
    for (const p of activePhotos) {
      if (p.takenAtMs !== null) stemHasTime.add(p.stem);
    }
    const missing: DrivePhotoFile[] = [];
    for (let i = 0; i < allOrderedShots.length; i++) {
      const s = allOrderedShots[i];
      if (s.takenAtMs === null && !stemHasTime.has(s.stem)) {
        missing.push(s.primary);
      }
    }
    return missing;
  }, [activePhotos, allOrderedShots]);

  const thumbnailUrlLookup = useMemo(() => {
    const map: Record<string, string> = {};
    for (const [id, url] of Object.entries(tempPreviewMap)) {
      map[id] = url;
    }
    for (const [id, media] of Object.entries(sharpMediaMap)) {
      map[id] = media.url;
    }
    return map;
  }, [tempPreviewMap, sharpMediaMap]);

  const thumbnailUrlLookupRef = useRef(thumbnailUrlLookup);
  thumbnailUrlLookupRef.current = thumbnailUrlLookup;

  const latestSelectionPayloadRef = useRef<{
    pickedFiles: DrivePhotoFile[];
    pickedCount: number;
    trashFiles: DrivePhotoFile[];
    trashCount: number;
  }>({
    pickedFiles,
    pickedCount: pickedShotsList.length,
    trashFiles,
    trashCount: trashShotsList.length,
  });
  latestSelectionPayloadRef.current = {
    pickedFiles,
    pickedCount: pickedShotsList.length,
    trashFiles,
    trashCount: trashShotsList.length,
  };
  const onSelectionUpdateRef = useRef(onSelectionUpdate);
  onSelectionUpdateRef.current = onSelectionUpdate;
  const selectionNotifyDirtyRef = useRef(false);

  useEffect(() => {
    if (!onSelectionUpdate) return;
    selectionNotifyDirtyRef.current = true;
    const timer = window.setTimeout(() => {
      selectionNotifyDirtyRef.current = false;
      const p = latestSelectionPayloadRef.current;
      onSelectionUpdate(
        p.pickedFiles,
        p.pickedCount,
        thumbnailUrlLookupRef.current,
        p.trashFiles,
        p.trashCount
      );
    }, 450);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    pickedFiles,
    pickedShotsList.length,
    trashFiles,
    trashShotsList.length,
    onSelectionUpdate,
  ]);

  useEffect(() => {
    return () => {
      if (!selectionNotifyDirtyRef.current) return;
      selectionNotifyDirtyRef.current = false;
      const p = latestSelectionPayloadRef.current;
      onSelectionUpdateRef.current?.(
        p.pickedFiles,
        p.pickedCount,
        thumbnailUrlLookupRef.current,
        p.trashFiles,
        p.trashCount
      );
    };
  }, []);

  const loadingRef = useRef(new Set<string>());
  const inFlightLoadsRef = useRef<Map<string, Promise<void>>>(new Map());
  const bgSharpBufferRef = useRef<Record<string, ResolvedPhotoMedia>>({});
  const bgSharpFlushTimerRef = useRef<number | null>(null);

  // Exclusive open-series priority mode: pause unrelated folder-wide background tasks & scale VRAM/RAM budget to fit the open series
  useEffect(() => {
    setOpenSeriesPriority(isComparisonActive);
    setSeriesCacheBudget(
      isComparisonActive ? activeComparisonShots.length : 0
    );
    if (isComparisonActive) {
      fingerprintWorkerClient.cancelAll();
    }
    return () => {
      setOpenSeriesPriority(false);
      setSeriesCacheBudget(0);
    };
  }, [isComparisonActive, activeComparisonShots.length]);

  const vramTargetsRef = useRef<Set<string>>(new Set());
  const vramPredecodedUrlsRef = useRef<Set<string>>(new Set());

  // Keep a tight working window in RAM/VRAM (or the full open series when comparing) and prune passed photos on every step.
  // Decoupled from sharpMediaMap/tempPreviewMap so background preview arrivals never trigger O(N) cache trims.
  useEffect(() => {
    const retained = new Set<string>();
    const vramTargets = new Set<string>();

    if (displayedPhoto) {
      retained.add(displayedPhoto.id);
      vramTargets.add(displayedPhoto.id);
    }
    if (nextPeekPhoto) {
      retained.add(nextPeekPhoto.id);
      vramTargets.add(nextPeekPhoto.id);
    }
    for (const queuedFile of nextThreeQueueFiles) {
      retained.add(queuedFile.id);
    }

    if (isComparisonActive) {
      for (const s of activeComparisonShots) {
        retained.add(s.primary.id);
        vramTargets.add(s.primary.id);
      }
    } else if (displayedShot && filteredOrderedShots.length > 0) {
      const idx = filteredOrderedShots.findIndex(
        (s) => s.id === displayedShot.id
      );
      if (idx !== -1) {
        const from = Math.max(0, idx - 2);
        const to = Math.min(filteredOrderedShots.length - 1, idx + 3);
        for (let i = from; i <= to; i++) {
          retained.add(filteredOrderedShots[i].primary.id);
        }
        // Only pre-decode immediate ±1 neighbor on main thread; next 3 are decoded off-thread via Worker
        if (idx - 1 >= 0) {
          vramTargets.add(filteredOrderedShots[idx - 1].primary.id);
        }
        if (idx + 1 < filteredOrderedShots.length) {
          vramTargets.add(filteredOrderedShots[idx + 1].primary.id);
        }
      }
    }

    vramTargetsRef.current = vramTargets;
    setRetainedMediaFileIds(retained);

    // Always trim non-retained passed photos from RAM/VRAM on every photo step so memory stays flat over 500+ swipes
    trimMediaMemoryCache(retained);

    const maxReactMapSize = isComparisonActive
      ? Math.max(16, activeComparisonShots.length + 6)
      : 12;

    // Prune React media state maps outside the retained window in a low-priority transition so swiping never stutters
    if (Object.keys(sharpMediaMapRef.current).length > maxReactMapSize) {
      startTransition(() => {
        setSharpMediaMap((prev) => {
          const keys = Object.keys(prev);
          if (keys.length <= maxReactMapSize) return prev;
          const next: Record<string, ResolvedPhotoMedia> = {};
          let keptNonRetained = 0;
          const maxExtra = 3;
          for (let i = keys.length - 1; i >= 0; i--) {
            const k = keys[i];
            if (retained.has(k)) {
              next[k] = prev[k];
            } else if (keptNonRetained < maxExtra) {
              next[k] = prev[k];
              keptNonRetained++;
            }
          }
          return next;
        });
      });
    }

    if (Object.keys(tempPreviewMapRef.current).length > maxReactMapSize + 4) {
      startTransition(() => {
        setTempPreviewMap((prev) => {
          const keys = Object.keys(prev);
          if (keys.length <= maxReactMapSize + 4) return prev;
          const next: Record<string, string> = {};
          let keptNonRetained = 0;
          for (let i = keys.length - 1; i >= 0; i--) {
            const k = keys[i];
            if (retained.has(k)) {
              next[k] = prev[k];
            } else if (keptNonRetained < 3) {
              next[k] = prev[k];
              keptNonRetained++;
            }
          }
          return next;
        });
      });
    }

    // Pre-decode any already-available URLs in the new VRAM target window and prune stale tracked URLs
    const activeVramUrls = new Set<string>();
    for (const fileId of vramTargets) {
      const sharpUrl = sharpMediaMapRef.current[fileId]?.url;
      const tempUrl = tempPreviewMapRef.current[fileId];
      const url = sharpUrl || tempUrl;
      if (url) {
        activeVramUrls.add(url);
        if (!vramPredecodedUrlsRef.current.has(url)) {
          vramPredecodedUrlsRef.current.add(url);
          predecodeAndRetainImage(url, 12_000, true);
        }
      }
    }
    for (const trackedUrl of Array.from(vramPredecodedUrlsRef.current)) {
      if (!activeVramUrls.has(trackedUrl)) {
        vramPredecodedUrlsRef.current.delete(trackedUrl);
      }
    }
  }, [
    displayedPhoto,
    nextPeekPhoto,
    nextThreeQueueFiles,
    isComparisonActive,
    activeComparisonShots,
    displayedShot,
    filteredOrderedShots,
  ]);

  // Lightweight VRAM lock when a newly resolved URL arrives for an active VRAM target
  useEffect(() => {
    for (const fileId of vramTargetsRef.current) {
      const sharpUrl = sharpMediaMap[fileId]?.url;
      const tempUrl = tempPreviewMap[fileId];
      const url = sharpUrl || tempUrl;
      if (url && !vramPredecodedUrlsRef.current.has(url)) {
        vramPredecodedUrlsRef.current.add(url);
        predecodeAndRetainImage(url, 12_000, true);
      }
    }
  }, [sharpMediaMap, tempPreviewMap]);

  useEffect(() => {
    return () => {
      previewDecodeWorkerClient.cancelAll();
      fingerprintWorkerClient.cancelAll();
      setRetainedMediaFileIds([]);
      setOpenSeriesPriority(false);
      setSeriesCacheBudget(0);
    };
  }, []);

  // Purge any evicted ObjectURLs from local component maps so an <img> never points to a revoked blob URL
  useEffect(() => {
    return subscribeMediaCacheEviction((fileId, evictedUrl) => {
      if (bgSharpBufferRef.current[fileId]?.url === evictedUrl) {
        delete bgSharpBufferRef.current[fileId];
      }
      if (sharpMediaMapRef.current[fileId]?.url === evictedUrl) {
        startTransition(() => {
          setSharpMediaMap((prev) => {
            if (prev[fileId]?.url !== evictedUrl) return prev;
            const next = { ...prev };
            delete next[fileId];
            return next;
          });
        });
      }
      if (tempPreviewMapRef.current[fileId] === evictedUrl) {
        startTransition(() => {
          setTempPreviewMap((prev) => {
            if (prev[fileId] !== evictedUrl) return prev;
            const next = { ...prev };
            delete next[fileId];
            return next;
          });
        });
      }
    });
  }, []);

  const commitSharpMedia = useCallback(
    (key: string, resolved: ResolvedPhotoMedia, immediate: boolean) => {
      if (immediate) {
        delete bgSharpBufferRef.current[key];
        setSharpMediaMap((prev) => ({ ...prev, [key]: resolved }));
        return;
      }
      bgSharpBufferRef.current[key] = resolved;
      const pendingKeys = Object.keys(bgSharpBufferRef.current);
      if (pendingKeys.length >= 6) {
        if (bgSharpFlushTimerRef.current !== null) {
          window.clearTimeout(bgSharpFlushTimerRef.current);
          bgSharpFlushTimerRef.current = null;
        }
        const copy = { ...bgSharpBufferRef.current };
        bgSharpBufferRef.current = {};
        startTransition(() => {
          setSharpMediaMap((prev) => ({ ...prev, ...copy }));
        });
      } else if (bgSharpFlushTimerRef.current === null) {
        bgSharpFlushTimerRef.current = window.setTimeout(() => {
          bgSharpFlushTimerRef.current = null;
          const copy = { ...bgSharpBufferRef.current };
          if (Object.keys(copy).length === 0) return;
          bgSharpBufferRef.current = {};
          startTransition(() => {
            setSharpMediaMap((prev) => ({ ...prev, ...copy }));
          });
        }, 280);
      }
    },
    []
  );

  /**
   * Two-stage progressive loader stabilized via sharpMediaMapRef so completed loads
   * never recreate this callback or re-trigger effects across the deck.
   * Foreground P0 loads hold priority via beginForegroundPhotoLoad() and recover cleanly
   * even if an earlier background preload failed or was still in flight.
   */
  const loadPhotoProgressive = useCallback(
    async (
      file: DrivePhotoFile,
      forceOrOptions:
        | boolean
        | {
            forceRawDecode?: boolean;
            background?: boolean;
            highQualitySeries?: boolean;
          } = false
    ) => {
      const forceRawDecode =
        typeof forceOrOptions === 'boolean'
          ? forceOrOptions
          : Boolean(forceOrOptions.forceRawDecode);
      const isBackground =
        typeof forceOrOptions === 'boolean'
          ? false
          : Boolean(forceOrOptions.background);
      const highQualitySeries =
        typeof forceOrOptions === 'boolean'
          ? false
          : Boolean(forceOrOptions.highQualitySeries);

      const key = file.id;
      const existingSharp =
        sharpMediaMapRef.current[key] || bgSharpBufferRef.current[key];
      const needsSeriesUpgrade =
        highQualitySeries &&
        existingSharp &&
        ((file.isRaw && existingSharp.source === 'drive-thumbnail') ||
          (!file.isRaw &&
            existingSharp.source === 'drive-thumbnail' &&
            !existingSharp.url.includes('=s2400')));
      const effectiveForceRaw =
        forceRawDecode || (highQualitySeries && file.isRaw);
      const lockKey = effectiveForceRaw
        ? `${key}:raw`
        : highQualitySeries
          ? `${key}:hq`
          : key;

      if (!effectiveForceRaw && !needsSeriesUpgrade) {
        if (sharpMediaMapRef.current[key]) return;
        const buffered = bgSharpBufferRef.current[key];
        if (buffered) {
          if (!isBackground) {
            commitSharpMedia(key, buffered, true);
          }
          return;
        }
      } else if (
        highQualitySeries &&
        existingSharp &&
        !needsSeriesUpgrade &&
        (!file.isRaw || existingSharp.source !== 'drive-thumbnail')
      ) {
        if (bgSharpBufferRef.current[key] && !sharpMediaMapRef.current[key]) {
          commitSharpMedia(key, existingSharp, true);
        }
        return;
      }

      const existingInFlight = inFlightLoadsRef.current.get(lockKey);
      if (existingInFlight) {
        if (isBackground) return;
        const releaseJoinFg = beginForegroundPhotoLoad();
        setUpgradingMap((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
        try {
          await existingInFlight;
        } finally {
          releaseJoinFg();
          setUpgradingMap((prev) => {
            if (!prev[key]) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
        if (!effectiveForceRaw && !needsSeriesUpgrade) {
          const bufferedAfter = bgSharpBufferRef.current[key];
          if (bufferedAfter) {
            commitSharpMedia(key, bufferedAfter, true);
            return;
          }
          if (sharpMediaMapRef.current[key]) {
            return;
          }
        }
      }

      if (loadingRef.current.has(lockKey)) return;
      loadingRef.current.add(lockKey);

      const releaseFg = !isBackground ? beginForegroundPhotoLoad() : null;
      if (!isBackground) {
        setUpgradingMap((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
        setErrorMap((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }

      const task = (async () => {
        try {
          const isHotVisible = () =>
            !isBackground ||
            highQualitySeries ||
            displayedShotRef.current?.primary.id === key ||
            nextPeekPhotoIdRef.current === key ||
            activeComparisonIdsRef.current.has(key);

          if (isHotVisible()) {
            const instantCachedThumb =
              (!file.sourceKind || file.sourceKind === 'drive'
                ? getFastPreviewThumbnailUrl(file.thumbnailLink)
                : null) ||
              getCachedFilmstripThumbnailUrl(key) ||
              microThumbsMapRef.current[key] ||
              null;
            if (instantCachedThumb) {
              setTempPreviewMap((prev) =>
                prev[key] ? prev : { ...prev, [key]: instantCachedThumb }
              );
            }
            // For local RAWs, extract an instant embedded preview; for Drive RAWs, avoid firing a
            // duplicate parallel `alt=media` download when resolvePhotoMedia is already decoding full RAW.
            if (
              file.isRaw &&
              (isLocalSource || (!instantCachedThumb && !effectiveForceRaw))
            ) {
              resolveFastTempRawPreview(accessToken, file)
                .then((tempUrl) => {
                  if (tempUrl) {
                    setTempPreviewMap((prev) =>
                      prev[key] ? prev : { ...prev, [key]: tempUrl }
                    );
                  }
                })
                .catch(() => {});
            }
          }

          if (
            !effectiveForceRaw &&
            file.thumbnailLink &&
            (!file.sourceKind || file.sourceKind === 'drive')
          ) {
            const sharpThumbUrl = highQualitySeries
              ? getSeriesHighQualityThumbnailUrl(file.thumbnailLink)
              : getUpgradeThumbnailUrl(file.thumbnailLink);
            if (sharpThumbUrl) {
              try {
                await preloadImageUrl(sharpThumbUrl);
                const resolved = await resolvePhotoMedia(accessToken, file, {
                  preferFullRawDecode: false,
                  folderId: folder.id,
                  isCulled: culledFileIdsRef.current.has(file.id),
                  highQualitySeries,
                  isBackground,
                });
                commitSharpMedia(key, resolved, isHotVisible());
                if (highQualitySeries) {
                  predecodeAndRetainImage(resolved.url, 12_000, true);
                }
                return;
              } catch {
                // Fall through to full RAW/media extraction
              }
            }
          }

          const resolved = await resolvePhotoMedia(accessToken, file, {
            preferFullRawDecode: !isLocalSource || effectiveForceRaw,
            folderId: folder.id,
            isCulled: culledFileIdsRef.current.has(file.id),
            highQualitySeries,
            isBackground,
          });
          commitSharpMedia(key, resolved, isHotVisible());
          if (highQualitySeries) {
            predecodeAndRetainImage(resolved.url, 12_000, true);
          }
        } catch (err: unknown) {
          if (err instanceof AuthExpiredError) {
            onAuthExpired();
            if (
              !isLocalSource &&
              typeof navigator !== 'undefined' &&
              navigator.onLine === false &&
              (!isBackground || displayedShotRef.current?.primary.id === key)
            ) {
              setErrorMap((prev) => ({
                ...prev,
                [key]: tr(
                  'Chybí připojení k internetu. Jakmile se obnoví, fotky se znovu načtou.',
                  'No internet connection. Photos will reload automatically once back online.'
                ),
              }));
            }
            return;
          }
          if (!isBackground || displayedShotRef.current?.primary.id === key) {
            setErrorMap((prev) => ({
              ...prev,
              [key]:
                err instanceof Error
                  ? err.message
                  : tr(
                      'Nepodařilo se načíst náhled fotografie.',
                      'Could not load photo preview.'
                    ),
            }));
          }
        } finally {
          loadingRef.current.delete(lockKey);
          inFlightLoadsRef.current.delete(lockKey);
          releaseFg?.();
          if (!isBackground || displayedShotRef.current?.primary.id === key) {
            setUpgradingMap((prev) => {
              if (!prev[key]) return prev;
              const next = { ...prev };
              delete next[key];
              return next;
            });
          }
        }
      })();

      inFlightLoadsRef.current.set(lockKey, task);
      await task;
    },
    [accessToken, folder.id, isLocalSource, onAuthExpired, commitSharpMedia]
  );

  // Zoom & Pan Engine (1:1 tap/click zoom 2.5x, 1-finger pan, 2-finger pinch up to 6x, wheel zoom)
  const CLICK_ZOOM_SCALE = 2.5;
  const MAX_ZOOM_SCALE = 6;
  const MIN_PINCH_EXIT_SCALE = 1.05;

  const toLocalPoint = useCallback(
    (clientX: number, clientY: number, containerEl: HTMLDivElement) => {
      const rect = containerEl.getBoundingClientRect();
      const cw = containerEl.clientWidth;
      const ch = containerEl.clientHeight;
      const scaleX = rect.width > 0 && cw > 0 ? cw / rect.width : 1;
      const scaleY = rect.height > 0 && ch > 0 ? ch / rect.height : 1;
      return {
        x: (clientX - rect.left) * scaleX,
        y: (clientY - rect.top) * scaleY,
      };
    },
    []
  );

  const getBaseImageMetrics = useCallback(() => {
    const containerEl = zoomContainerRef.current;
    if (!containerEl) return null;
    const cw = containerEl.clientWidth;
    const ch = containerEl.clientHeight;
    if (cw <= 0 || ch <= 0) {
      return null;
    }

    const imgEl =
      zoomImgRef.current ||
      (zoomLayerRef.current?.querySelector(
        'img[data-zoom-img="true"]'
      ) as HTMLImageElement | null);
    if (!imgEl) {
      return { cw, ch, imgLeft0: 0, imgTop0: 0, imgW0: cw, imgH0: ch };
    }

    // Use layout offset coordinates inside zoomLayerRef (position: relative),
    // which are 100% invariant under CSS transforms on zoomLayerRef and parent cards.
    const boxLeft0 = imgEl.offsetLeft;
    const boxTop0 = imgEl.offsetTop;
    const boxW = imgEl.offsetWidth;
    const boxH = imgEl.offsetHeight;
    if (boxW <= 0 || boxH <= 0) {
      return { cw, ch, imgLeft0: 0, imgTop0: 0, imgW0: cw, imgH0: ch };
    }

    const nw = imgEl.naturalWidth;
    const nh = imgEl.naturalHeight;
    if (nw <= 0 || nh <= 0) {
      return { cw, ch, imgLeft0: boxLeft0, imgTop0: boxTop0, imgW0: boxW, imgH0: boxH };
    }

    const naturalRatio = nw / nh;
    const boxRatio = boxW / boxH;
    let imgW0 = boxW;
    let imgH0 = boxH;
    let imgLeft0 = boxLeft0;
    let imgTop0 = boxTop0;

    if (naturalRatio > boxRatio) {
      imgH0 = boxW / naturalRatio;
      imgTop0 += (boxH - imgH0) / 2;
    } else {
      imgW0 = boxH * naturalRatio;
      imgLeft0 += (boxW - imgW0) / 2;
    }

    return { cw, ch, imgLeft0, imgTop0, imgW0, imgH0 };
  }, []);

  useEffect(() => {
    const updateRect = () => {
      if (!displayedFaceAnalysis || !faceAnalysisSettings.showFaceBoxes) {
        setFaceOverlayImageRect(null);
        return;
      }
      const metrics = getBaseImageMetrics();
      if (!metrics || metrics.imgW0 <= 0 || metrics.imgH0 <= 0) {
        setFaceOverlayImageRect(null);
        return;
      }
      setFaceOverlayImageRect((prev) => {
        if (
          prev &&
          Math.abs(prev.left - metrics.imgLeft0) < 0.5 &&
          Math.abs(prev.top - metrics.imgTop0) < 0.5 &&
          Math.abs(prev.width - metrics.imgW0) < 0.5 &&
          Math.abs(prev.height - metrics.imgH0) < 0.5
        ) {
          return prev;
        }
        return {
          left: metrics.imgLeft0,
          top: metrics.imgTop0,
          width: metrics.imgW0,
          height: metrics.imgH0,
        };
      });
    };

    updateRect();
    const raf = window.requestAnimationFrame(updateRect);
    const container = zoomContainerRef.current;
    let observer: ResizeObserver | null = null;
    if (container && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateRect);
      observer.observe(container);
    }
    window.addEventListener('resize', updateRect);
    return () => {
      window.cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener('resize', updateRect);
    };
  }, [
    displayedFaceAnalysis,
    faceAnalysisSettings.showFaceBoxes,
    stageImgLoadSeq,
    displayedPhoto?.id,
    isPhotoFullscreen,
    getBaseImageMetrics,
  ]);

  const clampZoomTransform = useCallback(
    (
      rawTx: number,
      rawTy: number,
      rawScale: number,
      metrics: {
        cw: number;
        ch: number;
        imgLeft0: number;
        imgTop0: number;
        imgW0: number;
        imgH0: number;
      }
    ) => {
      const s = Math.max(1, Math.min(MAX_ZOOM_SCALE, rawScale));
      if (s <= 1.001) {
        return { scale: 1, tx: 0, ty: 0 };
      }

      const { cw, ch, imgLeft0, imgTop0, imgW0, imgH0 } = metrics;

      // Allow any point inside the image (corners, edges, portrait or landscape)
      // to be brought cleanly to the geometric center (cw/2, ch/2) of the viewport.
      const minTx = cw / 2 - (imgLeft0 + imgW0) * s;
      const maxTx = cw / 2 - imgLeft0 * s;
      const minTy = ch / 2 - (imgTop0 + imgH0) * s;
      const maxTy = ch / 2 - imgTop0 * s;

      const tx = Math.max(minTx, Math.min(maxTx, rawTx));
      const ty = Math.max(minTy, Math.min(maxTy, rawTy));

      return { scale: s, tx, ty };
    },
    []
  );

  const applyZoomTransformDom = useCallback(
    (
      next: { scale: number; tx: number; ty: number },
      metrics?: {
        cw: number;
        ch: number;
        imgLeft0: number;
        imgTop0: number;
        imgW0: number;
        imgH0: number;
      } | null
    ) => {
      zoomTransformRef.current = next;
      if (zoomLayerRef.current) {
        zoomLayerRef.current.style.transform = `translate3d(${next.tx}px, ${next.ty}px, 0) scale(${next.scale})`;
      }
      if (zoomReadoutRef.current) {
        zoomReadoutRef.current.textContent = `${next.scale.toFixed(1)}×`;
      }
      if (metrics && next.scale > 1.001) {
        const centerX0 = (metrics.cw / 2 - next.tx) / next.scale;
        const centerY0 = (metrics.ch / 2 - next.ty) / next.scale;
        zoomFocusNormRef.current = {
          relX: Math.max(
            0,
            Math.min(1, (centerX0 - metrics.imgLeft0) / Math.max(1, metrics.imgW0))
          ),
          relY: Math.max(
            0,
            Math.min(1, (centerY0 - metrics.imgTop0) / Math.max(1, metrics.imgH0))
          ),
        };
      }
    },
    []
  );

  const resetZoom = useCallback(() => {
    setIsMultiTouchPinching(false);
    zoomFocusNormRef.current = { relX: 0.5, relY: 0.5 };
    applyZoomTransformDom({ scale: 1, tx: 0, ty: 0 });
    setIsZoomed(false);
  }, [applyZoomTransformDom]);

  const zoomAtPoint = useCallback(
    (clientX: number, clientY: number, targetScale = CLICK_ZOOM_SCALE) => {
      swipeAnimControlsRef.current?.stop();
      swipeAnimControlsRef.current = null;
      dragX.set(0);
      const containerEl = zoomContainerRef.current;
      const metrics = getBaseImageMetrics();
      if (!containerEl || !metrics) {
        return;
      }

      const local = toLocalPoint(clientX, clientY, containerEl);
      const anchorX = Math.max(
        metrics.imgLeft0,
        Math.min(metrics.imgLeft0 + metrics.imgW0, local.x)
      );
      const anchorY = Math.max(
        metrics.imgTop0,
        Math.min(metrics.imgTop0 + metrics.imgH0, local.y)
      );

      // Center the exact clicked/tapped spot in the middle of the viewport
      const rawTx = metrics.cw / 2 - anchorX * targetScale;
      const rawTy = metrics.ch / 2 - anchorY * targetScale;
      const next = clampZoomTransform(rawTx, rawTy, targetScale, metrics);
      applyZoomTransformDom(next, metrics);
      setIsZoomed(next.scale > 1.001);
    },
    [
      getBaseImageMetrics,
      toLocalPoint,
      clampZoomTransform,
      applyZoomTransformDom,
      dragX,
    ]
  );

  const displayedShotRef = useRef<PhotoShotItem | null>(null);
  const currentDisplayUrlRef = useRef<string | undefined>(undefined);
  const handlePrimaryLeftActionRef = useRef<
    (source: 'swipe' | 'tap', startX?: number) => void
  >(() => {});
  const handlePrimaryRightActionRef = useRef<
    (source: 'swipe' | 'tap', startX?: number) => void
  >(() => {});

  // Owner-guarded callback refs prevent an exiting AnimatePresence card from clearing the active card's refs
  const stagePhotoId = displayedPhoto?.id ?? null;
  const zoomContainerRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      if (el) {
        zoomContainerOwnerRef.current = stagePhotoId;
        if (zoomContainerRef.current !== el) {
          zoomContainerRef.current = el;
          setZoomContainerEl(el);
        }
      } else if (zoomContainerOwnerRef.current === stagePhotoId) {
        zoomContainerRef.current = null;
        setZoomContainerEl(null);
      }
    },
    [stagePhotoId]
  );

  const zoomLayerRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      if (el) {
        zoomLayerOwnerRef.current = stagePhotoId;
        zoomLayerRef.current = el;
      } else if (zoomLayerOwnerRef.current === stagePhotoId) {
        zoomLayerRef.current = null;
      }
    },
    [stagePhotoId]
  );

  const zoomImgRefCallback = useCallback(
    (el: HTMLImageElement | null) => {
      if (el) {
        zoomImgOwnerRef.current = stagePhotoId;
        zoomImgRef.current = el;
      } else if (zoomImgOwnerRef.current === stagePhotoId) {
        zoomImgRef.current = null;
      }
    },
    [stagePhotoId]
  );

  // Native non-passive touch zoom/pinch/pan/swipe engine for Android APK
  useEffect(() => {
    const containerEl = zoomContainerEl;
    if (!containerEl) return;

    type CachedMetrics = ReturnType<typeof getBaseImageMetrics>;
    type TouchGesture = {
      mode: 'idle' | 'undecided' | 'swipe' | 'pan' | 'pinch';
      hadMultiTouch: boolean;
      startClientX: number;
      startClientY: number;
      lastClientX: number;
      lastClientY: number;
      startLocalX: number;
      startLocalY: number;
      lastLocalX: number;
      lastLocalY: number;
      lastMidX: number;
      lastMidY: number;
      lastPinchDist: number;
      movedDistance: number;
      lastMoveTime: number;
      velocityX: number;
      rectLeft: number;
      rectTop: number;
      scaleX: number;
      scaleY: number;
      metrics: CachedMetrics;
      lastReportedZoomed: boolean;
    };

    const captureRectCache = () => {
      const rect = containerEl.getBoundingClientRect();
      const cw = containerEl.clientWidth;
      const ch = containerEl.clientHeight;
      return {
        rectLeft: rect.left,
        rectTop: rect.top,
        scaleX: rect.width > 0 && cw > 0 ? cw / rect.width : 1,
        scaleY: rect.height > 0 && ch > 0 ? ch / rect.height : 1,
      };
    };

    const clientToLocalCached = (
      clientX: number,
      clientY: number,
      g: Pick<TouchGesture, 'rectLeft' | 'rectTop' | 'scaleX' | 'scaleY'>
    ) => ({
      x: (clientX - g.rectLeft) * g.scaleX,
      y: (clientY - g.rectTop) * g.scaleY,
    });

    let activeGesture: TouchGesture | null = null;

    const initPinchFromTouches = (touches: TouchList) => {
      swipeAnimControlsRef.current?.stop();
      swipeAnimControlsRef.current = null;
      dragX.jump(0);
      setIsMultiTouchPinching(true);

      const rectCache = captureRectCache();
      const metrics = getBaseImageMetrics();
      const t0 = touches[0];
      const t1 = touches[1];
      const p0 = clientToLocalCached(t0.clientX, t0.clientY, rectCache);
      const p1 = clientToLocalCached(t1.clientX, t1.clientY, rectCache);
      const midX = (p0.x + p1.x) / 2;
      const midY = (p0.y + p1.y) / 2;
      const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);

      activeGesture = {
        mode: 'pinch',
        hadMultiTouch: true,
        startClientX: t0.clientX,
        startClientY: t0.clientY,
        lastClientX: t0.clientX,
        lastClientY: t0.clientY,
        startLocalX: midX,
        startLocalY: midY,
        lastLocalX: midX,
        lastLocalY: midY,
        lastMidX: midX,
        lastMidY: midY,
        lastPinchDist: dist,
        movedDistance: 999,
        lastMoveTime: performance.now(),
        velocityX: 0,
        ...rectCache,
        metrics,
        lastReportedZoomed: zoomTransformRef.current.scale > 1.001,
      };
    };

    let releaseTouchGesture: (() => void) | null = null;
    const endTouchGestureGate = () => {
      if (releaseTouchGesture) {
        const fn = releaseTouchGesture;
        releaseTouchGesture = null;
        fn();
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (!currentDisplayUrlRef.current) return;
      if (e.target instanceof Element && e.target.closest('button')) return;
      if (e.cancelable) {
        e.preventDefault();
      }
      if (!releaseTouchGesture) {
        releaseTouchGesture = beginActiveGesture(12_000, 320);
      }
      markInteractionActive(360);
      swipeAnimControlsRef.current?.stop();
      swipeAnimControlsRef.current = null;

      if (e.touches.length >= 2) {
        initPinchFromTouches(e.touches);
        return;
      }

      if (e.touches.length === 1) {
        const rectCache = captureRectCache();
        const metrics = getBaseImageMetrics();
        const t = e.touches[0];
        const pt = clientToLocalCached(t.clientX, t.clientY, rectCache);
        const zoomed = zoomTransformRef.current.scale > 1.001;
        activeGesture = {
          mode: zoomed ? 'pan' : 'undecided',
          hadMultiTouch: false,
          startClientX: t.clientX,
          startClientY: t.clientY,
          lastClientX: t.clientX,
          lastClientY: t.clientY,
          startLocalX: pt.x,
          startLocalY: pt.y,
          lastLocalX: pt.x,
          lastLocalY: pt.y,
          lastMidX: pt.x,
          lastMidY: pt.y,
          lastPinchDist: 0,
          movedDistance: 0,
          lastMoveTime: performance.now(),
          velocityX: 0,
          ...rectCache,
          metrics,
          lastReportedZoomed: zoomed,
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!currentDisplayUrlRef.current || !activeGesture) return;
      if (e.cancelable) {
        e.preventDefault();
      }
      markInteractionActive(260);

      if (e.touches.length >= 2) {
        if (activeGesture.mode !== 'pinch') {
          initPinchFromTouches(e.touches);
          return;
        }
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const p0 = clientToLocalCached(t0.clientX, t0.clientY, activeGesture);
        const p1 = clientToLocalCached(t1.clientX, t1.clientY, activeGesture);
        const midX = (p0.x + p1.x) / 2;
        const midY = (p0.y + p1.y) / 2;
        const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);

        const curr = zoomTransformRef.current;
        const metrics = activeGesture.metrics || getBaseImageMetrics();
        if (metrics && !activeGesture.metrics) {
          activeGesture.metrics = metrics;
        }
        if (metrics && activeGesture.lastPinchDist > 6 && dist > 6) {
          const ratio = dist / activeGesture.lastPinchDist;
          const targetScale = Math.max(
            1,
            Math.min(MAX_ZOOM_SCALE, curr.scale * ratio)
          );
          const scaleFactor = targetScale / curr.scale;
          const rawTx = midX - (activeGesture.lastMidX - curr.tx) * scaleFactor;
          const rawTy = midY - (activeGesture.lastMidY - curr.ty) * scaleFactor;
          const next = clampZoomTransform(rawTx, rawTy, targetScale, metrics);
          applyZoomTransformDom(next, metrics);
          const nextZoomed = next.scale > 1.001;
          if (nextZoomed !== activeGesture.lastReportedZoomed) {
            activeGesture.lastReportedZoomed = nextZoomed;
            setIsZoomed(nextZoomed);
          }
        }

        activeGesture.lastMidX = midX;
        activeGesture.lastMidY = midY;
        activeGesture.lastPinchDist = dist;
        activeGesture.hadMultiTouch = true;
        return;
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];
        // Use screen clientX/clientY for swipe tracking so card transform never causes feedback jitter
        const clientDx = t.clientX - activeGesture.lastClientX;
        const clientDy = t.clientY - activeGesture.lastClientY;
        activeGesture.movedDistance += Math.hypot(clientDx, clientDy);

        const now = performance.now();
        const dt = Math.max(4, now - activeGesture.lastMoveTime);
        const instVx = (clientDx / dt) * 1000;
        activeGesture.velocityX =
          activeGesture.velocityX * 0.45 + instVx * 0.55;
        activeGesture.lastMoveTime = now;
        activeGesture.lastClientX = t.clientX;
        activeGesture.lastClientY = t.clientY;

        if (activeGesture.mode === 'pinch') {
          setIsMultiTouchPinching(false);
          const pt = clientToLocalCached(t.clientX, t.clientY, activeGesture);
          activeGesture.mode =
            zoomTransformRef.current.scale > 1.001 ? 'pan' : 'idle';
          activeGesture.lastLocalX = pt.x;
          activeGesture.lastLocalY = pt.y;
          activeGesture.startLocalX = pt.x;
          activeGesture.startLocalY = pt.y;
          return;
        }

        const curr = zoomTransformRef.current;
        if (curr.scale > 1.001) {
          activeGesture.mode = 'pan';
          const pt = clientToLocalCached(t.clientX, t.clientY, activeGesture);
          const dx = pt.x - activeGesture.lastLocalX;
          const dy = pt.y - activeGesture.lastLocalY;
          activeGesture.lastLocalX = pt.x;
          activeGesture.lastLocalY = pt.y;
          const metrics = activeGesture.metrics || getBaseImageMetrics();
          if (metrics && !activeGesture.metrics) {
            activeGesture.metrics = metrics;
          }
          if (metrics) {
            const next = clampZoomTransform(
              curr.tx + dx,
              curr.ty + dy,
              curr.scale,
              metrics
            );
            applyZoomTransformDom(next, metrics);
          }
          return;
        }

        const totalDx = t.clientX - activeGesture.startClientX;
        const totalDy = t.clientY - activeGesture.startClientY;
        if (
          !isPhotoFullscreenRef.current &&
          activeGesture.mode === 'undecided' &&
          Math.abs(totalDx) > 8 &&
          Math.abs(totalDx) > Math.abs(totalDy) * 1.05
        ) {
          activeGesture.mode = 'swipe';
        }
        if (activeGesture.mode === 'swipe' && !isPhotoFullscreenRef.current) {
          dragX.set(totalDx);
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const g = activeGesture;
      if (!g) {
        setIsMultiTouchPinching(false);
        if (e.touches.length === 0) {
          endTouchGestureGate();
        }
        return;
      }

      if (e.touches.length >= 2) {
        initPinchFromTouches(e.touches);
        return;
      }

      if (e.touches.length === 1) {
        setIsMultiTouchPinching(false);
        const remaining = toLocalPoint(
          e.touches[0].clientX,
          e.touches[0].clientY,
          containerEl
        );
        g.lastClientX = e.touches[0].clientX;
        g.lastClientY = e.touches[0].clientY;
        g.startClientX = e.touches[0].clientX;
        g.startClientY = e.touches[0].clientY;
        g.lastLocalX = remaining.x;
        g.lastLocalY = remaining.y;
        g.startLocalX = remaining.x;
        g.startLocalY = remaining.y;
        g.lastPinchDist = 0;
        g.mode = zoomTransformRef.current.scale > 1.001 ? 'pan' : 'idle';
        return;
      }

      setIsMultiTouchPinching(false);
      activeGesture = null;
      endTouchGestureGate();

      if (e.type === 'touchend') {
        if (
          g.mode === 'swipe' &&
          !g.hadMultiTouch &&
          !isPhotoFullscreenRef.current
        ) {
          const offsetX = dragX.get();
          const shot = displayedShotRef.current;
          if (shot && zoomTransformRef.current.scale <= 1.001) {
            if (offsetX > 95 || (offsetX > 30 && g.velocityX > 420)) {
              handlePrimaryRightActionRef.current('swipe', offsetX);
              return;
            }
            if (offsetX < -95 || (offsetX < -30 && g.velocityX < -420)) {
              handlePrimaryLeftActionRef.current('swipe', offsetX);
              return;
            }
          }
          swipeAnimControlsRef.current = animate(dragX, 0, {
            type: 'spring',
            stiffness: 460,
            damping: 34,
          });
          return;
        }

        if (!g.hadMultiTouch && g.movedDistance <= 10) {
          // Tap-to-zoom at exact tapped screen coordinate (never wait for synthetic click)
          if (zoomTransformRef.current.scale > 1.001) {
            resetZoom();
          } else {
            zoomAtPoint(g.startClientX, g.startClientY, CLICK_ZOOM_SCALE);
          }
          return;
        }
      }

      if (g.mode === 'swipe') {
        swipeAnimControlsRef.current = animate(dragX, 0, {
          type: 'spring',
          stiffness: 460,
          damping: 34,
        });
      }

      if (
        zoomTransformRef.current.scale > 1.001 &&
        zoomTransformRef.current.scale <= MIN_PINCH_EXIT_SCALE
      ) {
        resetZoom();
      }
    };

    containerEl.addEventListener('touchstart', onTouchStart, { passive: false });
    containerEl.addEventListener('touchmove', onTouchMove, { passive: false });
    containerEl.addEventListener('touchend', onTouchEnd, { passive: false });
    containerEl.addEventListener('touchcancel', onTouchEnd, { passive: false });

    return () => {
      endTouchGestureGate();
      containerEl.removeEventListener('touchstart', onTouchStart);
      containerEl.removeEventListener('touchmove', onTouchMove);
      containerEl.removeEventListener('touchend', onTouchEnd);
      containerEl.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [
    zoomContainerEl,
    getBaseImageMetrics,
    toLocalPoint,
    clampZoomTransform,
    applyZoomTransformDom,
    zoomAtPoint,
    resetZoom,
    dragX,
  ]);

  // Reset zoom ONLY when switching to a different photo (outside active comparison group)
  // or switching comparison groups — never on background fingerprint/series recalculations.
  const prevZoomPhotoIdRef = useRef<string | null>(null);
  const prevComparisonKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const photoId = displayedPhoto?.id ?? null;
    const photoChanged = prevZoomPhotoIdRef.current !== photoId;
    prevZoomPhotoIdRef.current = photoId;

    if (photoChanged) {
      swipeAnimControlsRef.current?.stop();
      swipeAnimControlsRef.current = null;
      dragX.jump(0);
    }

    const groupKey = isComparisonActive
      ? activeBurstGroup?.id ||
        `series:${activeComparisonShots.map((s) => s.id).join(',')}`
      : null;
    const prevGroupKey = prevComparisonKeyRef.current;
    prevComparisonKeyRef.current = groupKey;

    if (isComparisonActive) {
      if (prevGroupKey !== groupKey) {
        resetZoom();
      }
    } else if (photoChanged || prevGroupKey !== null) {
      resetZoom();
    }
  }, [
    displayedPhoto?.id,
    isComparisonActive,
    activeBurstGroup?.id,
    activeComparisonShots,
    dragX,
    resetZoom,
  ]);

  // Stable refs + membership key so scrubbing inside an open series NEVER aborts & restarts the 3 quality loaders
  const activeComparisonShotsRef = useRef<PhotoShotItem[]>(activeComparisonShots);
  activeComparisonShotsRef.current = activeComparisonShots;
  const nextThreeQueueIdsRef = useRef<Set<string>>(new Set());
  nextThreeQueueIdsRef.current = new Set(nextThreeQueueFiles.map((f) => f.id));

  const openSeriesKey = useMemo(
    () =>
      isComparisonActive
        ? activeComparisonShots.map((s) => s.id).join('|')
        : '',
    [isComparisonActive, activeComparisonShots]
  );

  // Dedicated Maximum-Performance Open-Series Quality Loader:
  // When a series is explicitly open, devotes concurrency (3) exclusively to loading & GPU-locking
  // every frame of the open series at high quality (embedded RAW / =s2400 / crisp 2048px local JPEG)
  // dynamically ordered outward from whichever frame is currently focused — without restarting on scrub!
  useEffect(() => {
    if (!openSeriesKey || !ratingsHydrated || pendingResumeTarget) {
      setSeriesPreloadStatus(null);
      return;
    }

    const shotsSnapshot = activeComparisonShotsRef.current;
    if (shotsSnapshot.length === 0) {
      setSeriesPreloadStatus(null);
      return;
    }

    const total = shotsSnapshot.length;

    const isFrameHighQualityReady = (shot: PhotoShotItem): boolean => {
      const existing = sharpMediaMapRef.current[shot.primary.id];
      if (!existing) return false;
      if (shot.primary.isRaw && existing.source === 'drive-thumbnail') {
        return false;
      }
      if (
        !shot.primary.isRaw &&
        existing.source === 'drive-thumbnail' &&
        !existing.url.includes('=s2400')
      ) {
        return false;
      }
      return true;
    };

    const initialReady = shotsSnapshot.filter(isFrameHighQualityReady).length;
    if (initialReady >= total) {
      for (const shot of shotsSnapshot) {
        const url = sharpMediaMapRef.current[shot.primary.id]?.url;
        if (url && !vramPredecodedUrlsRef.current.has(url)) {
          vramPredecodedUrlsRef.current.add(url);
          predecodeAndRetainImage(url, 12_000, true);
        }
      }
      setSeriesPreloadStatus(null);
      return;
    }

    let cancelled = false;
    setSeriesPreloadStatus({ ready: initialReady, total });

    const claimedIds = new Set<string>();
    const attemptsById = new Map<string, number>();

    const pickNextUnreadyShot = (): PhotoShotItem | null => {
      const list = activeComparisonShotsRef.current;
      if (list.length === 0) return null;
      const focusedId = displayedShotRef.current?.id;
      const foundIdx = focusedId
        ? list.findIndex((s) => s.id === focusedId)
        : 0;
      const focusIdx = foundIdx === -1 ? 0 : foundIdx;

      let bestShot: PhotoShotItem | null = null;
      let bestScore = Number.POSITIVE_INFINITY;

      for (let i = 0; i < list.length; i++) {
        const shot = list[i];
        const fileId = shot.primary.id;
        if (claimedIds.has(fileId) || isFrameHighQualityReady(shot)) continue;

        // If the off-thread decode worker is already fetching a non-focused frame, defer it slightly
        const inWorkerQueue =
          shot.id !== focusedId && nextThreeQueueIdsRef.current.has(fileId);
        const dist = Math.abs(i - focusIdx);
        const score = dist * 2 + (inWorkerQueue ? 100 : 0);
        if (score < bestScore) {
          bestScore = score;
          bestShot = shot;
        }
      }

      if (bestShot) {
        claimedIds.add(bestShot.primary.id);
      }
      return bestShot;
    };

    const refreshSeriesProgress = () => {
      if (cancelled) return;
      const list = activeComparisonShotsRef.current;
      const readyNow = list.filter(isFrameHighQualityReady).length;
      if (readyNow >= list.length) {
        setSeriesPreloadStatus(null);
      } else {
        setSeriesPreloadStatus({ ready: readyNow, total: list.length });
      }
    };

    const runSeriesWorker = async () => {
      while (!cancelled) {
        const shot = pickNextUnreadyShot();
        if (!shot) break;
        const fileId = shot.primary.id;
        const prevAttempts = attemptsById.get(fileId) || 0;
        attemptsById.set(fileId, prevAttempts + 1);

        await loadPhotoProgressive(shot.primary, {
          background: false,
          highQualitySeries: true,
          forceRawDecode: shot.primary.isRaw,
        });
        if (cancelled) return;
        const resolvedUrl = sharpMediaMapRef.current[fileId]?.url;
        if (resolvedUrl && !vramPredecodedUrlsRef.current.has(resolvedUrl)) {
          vramPredecodedUrlsRef.current.add(resolvedUrl);
          predecodeAndRetainImage(resolvedUrl, 12_000, true);
        }
        // Allow 1 automatic retry with backoff when online if the frame didn't reach high quality on first attempt
        const canRetryOnline =
          isLocalSource ||
          typeof navigator === 'undefined' ||
          navigator.onLine !== false;
        if (!isFrameHighQualityReady(shot) && prevAttempts + 1 < 2 && canRetryOnline) {
          claimedIds.delete(fileId);
          await new Promise<void>((r) => window.setTimeout(r, 850));
          if (cancelled) return;
        }
        refreshSeriesProgress();
      }
    };

    const concurrency = Math.min(
      isLocalSource ? 3 : 2,
      Math.max(1, total - initialReady)
    );
    void Promise.all(
      Array.from({ length: concurrency }, () => runSeriesWorker())
    ).then(() => {
      if (!cancelled) {
        // Clear the loading spinner badge once all workers complete so it never sticks at 0/N offline
        setSeriesPreloadStatus(null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    openSeriesKey,
    ratingsHydrated,
    pendingResumeTarget,
    loadPhotoProgressive,
    isLocalSource,
    reconnectSeq,
  ]);

  // Keep open-series quality indicator synchronized as off-thread Worker finishes decoding the next 3 frames
  useEffect(() => {
    if (!isComparisonActive || activeComparisonShots.length === 0) {
      return;
    }
    const total = activeComparisonShots.length;
    let readyCount = 0;
    for (const shot of activeComparisonShots) {
      const existing = sharpMediaMap[shot.primary.id];
      if (!existing) continue;
      if (shot.primary.isRaw && existing.source === 'drive-thumbnail') continue;
      if (
        !shot.primary.isRaw &&
        existing.source === 'drive-thumbnail' &&
        !existing.url.includes('=s2400')
      ) {
        continue;
      }
      readyCount++;
    }
    if (readyCount >= total) {
      setSeriesPreloadStatus(null);
    } else if (seriesPreloadStatus !== null) {
      setSeriesPreloadStatus((prev) =>
        prev && prev.ready === readyCount && prev.total === total
          ? prev
          : { ready: readyCount, total }
      );
    }
  }, [isComparisonActive, activeComparisonShots, sharpMediaMap, seriesPreloadStatus]);

  // Background Worker-thread high-resolution preview decoder for the next 3 images in the queue:
  // Offloads fetching/slicing, RAW/CR3 container extraction, EXIF parsing, createImageBitmap decoding,
  // and OffscreenCanvas downscaling to `previewDecodeWorker.ts` to eliminate main-thread jank.
  useEffect(() => {
    if (!ratingsHydrated || pendingResumeTarget || !displayedShot) {
      previewDecodeWorkerClient.cancelAll();
      return;
    }

    if (nextThreeQueueFiles.length === 0) {
      previewDecodeWorkerClient.cancelAll();
      return;
    }

    let cancelled = false;
    const highQualitySeries = isComparisonActive;

    previewDecodeWorkerClient.scheduleNextQueuePreviews(nextThreeQueueFiles, {
      accessToken,
      folderId: folder.id,
      highQualitySeries,
      keepActiveFileId: displayedShot.primary.id,
      isCulled: (fileId) => culledFileIdsRef.current.has(fileId),
      isAlreadyReady: (file) => {
        const existing =
          sharpMediaMapRef.current[file.id] || bgSharpBufferRef.current[file.id];
        if (!existing?.url) return false;
        if (highQualitySeries) {
          if (file.isRaw && existing.source === 'drive-thumbnail') return false;
          if (
            !file.isRaw &&
            existing.source === 'drive-thumbnail' &&
            !existing.url.includes('=s2400')
          ) {
            return false;
          }
        }
        return true;
      },
      onDecoded: (fileId, resolved) => {
        if (cancelled || studioUnmountedRef.current) return;
        const isHot =
          displayedShotRef.current?.primary.id === fileId ||
          nextPeekPhotoIdRef.current === fileId ||
          activeComparisonIdsRef.current.has(fileId);
        commitSharpMedia(fileId, resolved, isHot);
      },
      onAuthExpired: () => {
        if (!cancelled && !studioUnmountedRef.current) {
          onAuthExpired();
        }
      },
    });

    return () => {
      cancelled = true;
    };
  }, [
    ratingsHydrated,
    pendingResumeTarget,
    displayedShot,
    nextThreeQueueFiles,
    isComparisonActive,
    accessToken,
    folder.id,
    commitSharpMedia,
    onAuthExpired,
  ]);

  // Foreground P0 loader + immediate Undo (-1) neighbor warm-up:
  // Active image loads immediately with foreground priority; the next 3 images in the queue
  // are decoded off the main thread by `previewDecodeWorkerClient` above.
  useEffect(() => {
    if (
      !ratingsHydrated ||
      pendingResumeTarget ||
      !displayedShot ||
      isComparisonActive
    ) {
      return;
    }

    const queue: DrivePhotoFile[] = [displayedShot.primary];
    const allIdx = allOrderedShots.findIndex((s) => s.id === displayedShot.id);
    if (!isFolderFullyCulled && allIdx - 1 >= 0) {
      const prevFile = allOrderedShots[allIdx - 1].primary;
      if (prevFile.id !== displayedShot.primary.id) {
        queue.push(prevFile);
      }
    }

    let cancelled = false;

    void (async () => {
      for (let itemIdx = 0; itemIdx < queue.length; itemIdx++) {
        if (cancelled) return;
        const file = queue[itemIdx];
        const isForeground =
          itemIdx === 0 || file.id === displayedShot.primary.id;
        if (!isForeground) {
          await waitForBackgroundSlot();
          if (cancelled) return;
        }
        if (!sharpMediaMapRef.current[file.id]) {
          await loadPhotoProgressive(file, {
            background: !isForeground,
          });
          if (!cancelled && !isForeground) {
            await new Promise<void>((r) => window.setTimeout(r, 24));
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    ratingsHydrated,
    pendingResumeTarget,
    displayedShot,
    allOrderedShots,
    isComparisonActive,
    isFolderFullyCulled,
    loadPhotoProgressive,
    reconnectSeq,
  ]);

  // Pre-warm the 8 bottom-filmstrip thumbnails to the LEFT (+4 right) as soon as a resume target matches,
  // so reopening a folder on a mid-folder photo displays a clean populated filmstrip immediately.
  useEffect(() => {
    if (!pendingResumeTarget || !matchedResumeShot || allOrderedShots.length === 0) {
      return;
    }
    const resumeIdx = allOrderedShots.findIndex(
      (s) => s.id === matchedResumeShot.id
    );
    if (resumeIdx === -1) return;

    const controller = new AbortController();
    const stripTargets: PhotoShotItem[] = [];
    for (let i = Math.max(0, resumeIdx - 8); i <= Math.min(allOrderedShots.length - 1, resumeIdx + 4); i++) {
      stripTargets.push(allOrderedShots[i]);
    }
    // Order closest to left-context of resumeIdx first
    stripTargets.sort((a, b) => {
      const ia = allOrderedShots.indexOf(a);
      const ib = allOrderedShots.indexOf(b);
      return Math.abs(ia - resumeIdx) - Math.abs(ib - resumeIdx);
    });

    let cursor = 0;
    const warmWorker = async () => {
      while (!controller.signal.aborted && cursor < stripTargets.length) {
        const item = stripTargets[cursor++];
        await resolveFilmstripThumbnailUrl(
          accessToken,
          item.primary,
          controller.signal,
          {
            folderId: folder.id,
            preferMicroOnly: isFolderFullyCulled,
          }
        ).catch(() => null);
      }
    };

    void Promise.all(
      Array.from({ length: Math.min(3, stripTargets.length) }, () =>
        warmWorker()
      )
    );

    return () => {
      controller.abort();
    };
  }, [
    pendingResumeTarget,
    matchedResumeShot,
    allOrderedShots,
    accessToken,
    folder.id,
    isFolderFullyCulled,
  ]);

  // Resolve and complete resume gate quickly: show studio as soon as any cached/micro preview or 1.2s window elapses
  const resumeTargetFile = matchedResumeShot?.primary || null;
  const resumeDisplayUrl = resumeTargetFile
    ? sharpMediaMap[resumeTargetFile.id]?.url ||
      tempPreviewMap[resumeTargetFile.id] ||
      microThumbsMap[resumeTargetFile.id] ||
      getCachedFilmstripThumbnailUrl(resumeTargetFile.id) ||
      (!resumeTargetFile.sourceKind || resumeTargetFile.sourceKind === 'drive'
        ? getFastPreviewThumbnailUrl(resumeTargetFile.thumbnailLink)
        : undefined)
    : undefined;
  const resumeFatalError = resumeTargetFile
    ? Boolean(errorMap[resumeTargetFile.id] && !resumeDisplayUrl)
    : false;

  useEffect(() => {
    setResumeImageReady(false);
  }, [resumeTargetFile?.id]);

  // Off-DOM preload of the resumed target photo so it is decoded before opening the studio card
  useEffect(() => {
    if (!pendingResumeTarget || !matchedResumeShot || !resumeDisplayUrl) {
      return;
    }
    const targetFile = matchedResumeShot.primary;
    setTempPreviewMap((prev) =>
      prev[targetFile.id] ? prev : { ...prev, [targetFile.id]: resumeDisplayUrl }
    );
    let cancelled = false;
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    const markReady = () => {
      if (!cancelled) {
        setResumeImageReady(true);
      }
    };
    img.onload = markReady;
    img.onerror = () => {
      if (cancelled) return;
      invalidateThumbnailCache(targetFile.id);
      void deleteCachedDetailPreviewsForFile(targetFile.id);
      void loadPhotoProgressive(targetFile, {
        forceRawDecode: targetFile.isRaw,
        background: false,
      });
    };
    img.src = resumeDisplayUrl;
    if (img.complete && img.naturalWidth > 0) {
      markReady();
    }
    return () => {
      cancelled = true;
    };
  }, [
    pendingResumeTarget,
    matchedResumeShot,
    resumeDisplayUrl,
    loadPhotoProgressive,
  ]);

  useEffect(() => {
    if (!pendingResumeTarget || !ratingsHydrated) return;

    if (matchedResumeShot) {
      if (resumeImageReady || resumeFatalError) {
        setActiveShotId(matchedResumeShot.id);
        setPendingResumeTarget(null);
        return;
      }
      void loadPhotoProgressive(matchedResumeShot.primary, false);
      // Never block folder opening for more than 1.2s once the resume shot is found — open onto it and sharpen in place
      const fallbackOpenTimer = window.setTimeout(() => {
        setActiveShotId(matchedResumeShot.id);
        setPendingResumeTarget(null);
      }, 1200);
      return () => {
        window.clearTimeout(fallbackOpenTimer);
      };
    }

    // Saved photo doesn't exist anywhere in folder after full stream finished and settled
    if (
      !isLoadingMore &&
      !loadMoreError &&
      settledPhotos.length > 0 &&
      settledPhotos.length === activePhotos.length
    ) {
      setPendingResumeTarget(null);
    }
  }, [
    pendingResumeTarget,
    ratingsHydrated,
    matchedResumeShot,
    resumeImageReady,
    resumeFatalError,
    isLoadingMore,
    loadMoreError,
    settledPhotos.length,
    activePhotos.length,
    loadPhotoProgressive,
  ]);

  // Persist exact last viewed photo with a short debounce so scrubbing through series never stalls on synchronous localStorage
  useEffect(() => {
    if (!ratingsHydrated || pendingResumeTarget || !displayedShot) return;

    const nextCursor = {
      shotId: displayedShot.primary.id,
      fileName: displayedShot.primary.name,
      stem: displayedShot.stem,
    };
    const prev = currentResumeCursorRef.current;
    if (
      prev &&
      prev.shotId === nextCursor.shotId &&
      prev.fileName === nextCursor.fileName
    ) {
      return;
    }

    currentResumeCursorRef.current = nextCursor;
    const localTimer = window.setTimeout(() => {
      const resumeObj = {
        ...nextCursor,
        updatedAtMs: Date.now(),
      };
      writeLocalResumePosition(folder.id, resumeObj);
    }, 400);

    const parentSyncTimer = window.setTimeout(() => {
      const resumeObj = {
        ...nextCursor,
        updatedAtMs: Date.now(),
      };
      onPersistedStateChange?.(
        desiredEntriesRef.current,
        shardMapRef.current,
        resumeObj
      );
    }, 900);

    if (cursorSyncTimerRef.current !== null) {
      window.clearTimeout(cursorSyncTimerRef.current);
    }
    cursorSyncTimerRef.current = window.setTimeout(() => {
      cursorSyncTimerRef.current = null;
      void flushPersistence();
    }, 1100);

    return () => {
      window.clearTimeout(localTimer);
      window.clearTimeout(parentSyncTimer);
    };
  }, [
    ratingsHydrated,
    pendingResumeTarget,
    displayedShot,
    folder.id,
    flushPersistence,
    onPersistedStateChange,
  ]);

  const detailErrorRetryRef = useRef<Record<string, number>>({});

  // Automatically recover failed Drive loads when internet reconnects or when a refreshed OAuth token arrives
  useEffect(() => {
    if (isLocalSource) return;
    const triggerRecovery = () => {
      detailErrorRetryRef.current = {};
      loadingRef.current.clear();
      inFlightLoadsRef.current.clear();
      setErrorMap({});
      setReconnectSeq((n) => n + 1);
    };

    window.addEventListener('online', triggerRecovery);
    return () => {
      window.removeEventListener('online', triggerRecovery);
    };
  }, [isLocalSource]);

  useEffect(() => {
    const prevToken = prevAccessTokenRef.current;
    prevAccessTokenRef.current = accessToken;
    if (!isLocalSource && accessToken && prevToken && accessToken !== prevToken) {
      detailErrorRetryRef.current = {};
      loadingRef.current.clear();
      inFlightLoadsRef.current.clear();
      setErrorMap({});
      setReconnectSeq((n) => n + 1);
    }
  }, [accessToken, isLocalSource]);

  const handleImageElementError = useCallback(
    (file: DrivePhotoFile) => {
      const failedUrl =
        sharpMediaMapRef.current[file.id]?.url ||
        tempPreviewMapRef.current[file.id];
      invalidateThumbnailCache(file.id);
      // Only evict persisted IDB detail previews when a local blob URL itself failed to decode —
      // never wipe valid cached CR3 previews just because a remote Drive CDN thumbnail failed offline!
      if (failedUrl?.startsWith('blob:')) {
        void deleteCachedDetailPreviewsForFile(file.id);
      }
      delete bgSharpBufferRef.current[file.id];

      const attempt = (detailErrorRetryRef.current[file.id] || 0) + 1;
      detailErrorRetryRef.current[file.id] = attempt;

      if (attempt <= 2) {
        setSharpMediaMap((prev) => {
          if (!prev[file.id]) return prev;
          const next = { ...prev };
          delete next[file.id];
          return next;
        });
        setTempPreviewMap((prev) => {
          if (!prev[file.id]) return prev;
          const next = { ...prev };
          delete next[file.id];
          return next;
        });
        loadingRef.current.delete(file.id);
        loadingRef.current.delete(`${file.id}:raw`);
        inFlightLoadsRef.current.delete(file.id);
        inFlightLoadsRef.current.delete(`${file.id}:raw`);
        void loadPhotoProgressive(file, {
          forceRawDecode: file.isRaw || attempt >= 2,
          background: false,
        });
      } else {
        setErrorMap((prev) => ({
          ...prev,
          [file.id]: tr(
            `Aplikace nemohla zobrazit formát .${file.fileExtension.toUpperCase()}.`,
            `Unable to display .${file.fileExtension.toUpperCase()} format.`
          ),
        }));
      }
    },
    [loadPhotoProgressive]
  );

  // Foreground P0 watchdog: guarantees the currently open photo ALWAYS starts loading immediately
  // and automatically self-heals if a background decode stalled or yielded an empty URL.
  const activeDisplayedUrl = displayedPhoto
    ? sharpMediaMap[displayedPhoto.id]?.url || tempPreviewMap[displayedPhoto.id]
    : undefined;
  const activeDisplayedError = displayedPhoto
    ? errorMap[displayedPhoto.id]
    : undefined;

  useEffect(() => {
    if (
      !ratingsHydrated ||
      pendingResumeTarget ||
      !displayedPhoto ||
      activeDisplayedUrl ||
      activeDisplayedError
    ) {
      return;
    }

    void loadPhotoProgressive(displayedPhoto, false);

    const targetFile = displayedPhoto;
    const watchdogTimer = window.setTimeout(() => {
      if (studioUnmountedRef.current) return;
      if (displayedShotRef.current?.primary.id !== targetFile.id) return;
      if (
        sharpMediaMapRef.current[targetFile.id]?.url ||
        tempPreviewMapRef.current[targetFile.id]
      ) {
        return;
      }
      invalidateThumbnailCache(targetFile.id);
      loadingRef.current.delete(targetFile.id);
      loadingRef.current.delete(`${targetFile.id}:raw`);
      inFlightLoadsRef.current.delete(targetFile.id);
      inFlightLoadsRef.current.delete(`${targetFile.id}:raw`);
      void loadPhotoProgressive(targetFile, {
        forceRawDecode: targetFile.isRaw,
        background: false,
      });
    }, 12_000);

    return () => {
      window.clearTimeout(watchdogTimer);
    };
  }, [
    ratingsHydrated,
    pendingResumeTarget,
    displayedPhoto,
    activeDisplayedUrl,
    activeDisplayedError,
    loadPhotoProgressive,
    reconnectSeq,
  ]);

  // Build complete set of shot IDs belonging to the series being exited/skipped so we never land inside the same burst
  const buildFullSeriesSkipSet = useCallback(
    (
      explicitShots?: PhotoShotItem[],
      anchorShotId?: string
    ): Set<string> | undefined => {
      if (!explicitShots || explicitShots.length === 0) return undefined;
      const ids = new Set<string>();
      for (const s of explicitShots) {
        ids.add(s.id);
      }
      if (isSeriesOpen || activeSeriesShotIds.size > 0) {
        for (const id of activeSeriesShotIds) {
          ids.add(id);
        }
        for (const s of activeComparisonShots) {
          ids.add(s.id);
        }
      }
      const lookupId = anchorShotId || displayedShot?.id;
      if (lookupId) {
        const bg = burstGroupByShotId.get(lookupId);
        if (bg && (autoSeriesEnabled || bg.isManual)) {
          for (const s of bg.shots) {
            ids.add(s.id);
          }
        }
      }
      return ids;
    },
    [
      isSeriesOpen,
      activeSeriesShotIds,
      activeComparisonShots,
      displayedShot?.id,
      burstGroupByShotId,
      autoSeriesEnabled,
    ]
  );

  // Find next shot to advance to in the active workflow mode:
  // strictly jumps forward to the immediately following UNCULLED photo or series!
  const findNextAfterModeAction = useCallback(
    (actedShotId: string, skipShotIds?: Set<string>): string | null => {
      const isUnculledCandidate = (candidate: PhotoShotItem): boolean => {
        if (skipShotIds?.has(candidate.id)) return false;
        if (isDeleteMode) {
          return (deleteStateByShotId[candidate.id] || 'unrated') === 'unrated';
        }
        const sel = selectStateByShotId[candidate.id] || 'unrated';
        return sel === 'unrated' && !autoDimmedShotIds.has(candidate.id);
      };

      const canLandFallback = (candidate: PhotoShotItem): boolean => {
        if (skipShotIds?.has(candidate.id)) return false;
        if (isDeleteMode) {
          return (deleteStateByShotId[candidate.id] || 'unrated') !== 'trash';
        }
        const sel = selectStateByShotId[candidate.id] || 'unrated';
        return sel !== 'dimmed' && !autoDimmedShotIds.has(candidate.id);
      };

      if (isComparisonActive && !skipShotIds) {
        const compIdx = activeComparisonShots.findIndex(
          (s) => s.id === actedShotId
        );
        if (compIdx !== -1) {
          for (let i = compIdx + 1; i < activeComparisonShots.length; i++) {
            const candidate = activeComparisonShots[i];
            if (isUnculledCandidate(candidate)) return candidate.id;
          }
          for (let i = compIdx - 1; i >= 0; i--) {
            const candidate = activeComparisonShots[i];
            if (isUnculledCandidate(candidate)) return candidate.id;
          }
          for (let i = compIdx + 1; i < activeComparisonShots.length; i++) {
            const candidate = activeComparisonShots[i];
            if (canLandFallback(candidate)) return candidate.id;
          }
          for (let i = compIdx - 1; i >= 0; i--) {
            const candidate = activeComparisonShots[i];
            if (canLandFallback(candidate)) return candidate.id;
          }
          if (compIdx + 1 < activeComparisonShots.length) {
            return activeComparisonShots[compIdx + 1].id;
          }
          if (compIdx - 1 >= 0) {
            return activeComparisonShots[compIdx - 1].id;
          }
        }
      }

      const navList =
        statusFilter !== 'all' ? filteredOrderedShots : allOrderedShots;
      const startIdx = navList.findIndex((s) => s.id === actedShotId);
      if (startIdx === -1) return null;

      if (statusFilter !== 'all' && statusFilter !== 'unrated') {
        for (let i = startIdx + 1; i < navList.length; i++) {
          if (!skipShotIds?.has(navList[i].id)) return navList[i].id;
        }
        for (let i = startIdx - 1; i >= 0; i--) {
          if (!skipShotIds?.has(navList[i].id)) return navList[i].id;
        }
        return actedShotId;
      }

      if (skipShotIds && skipShotIds.size > 0) {
        let maxSkipIdx = startIdx;
        let minSkipIdx = startIdx;
        for (let i = 0; i < navList.length; i++) {
          if (skipShotIds.has(navList[i].id)) {
            if (i > maxSkipIdx) maxSkipIdx = i;
            if (i < minSkipIdx) minSkipIdx = i;
          }
        }
        // 1) Immediately following unculled photo or unculled series forward
        for (let i = maxSkipIdx + 1; i < navList.length; i++) {
          if (isUnculledCandidate(navList[i])) {
            return navList[i].id;
          }
        }
        // 2) Any remaining unculled photo earlier in the folder
        for (let i = minSkipIdx - 1; i >= 0; i--) {
          if (isUnculledCandidate(navList[i])) {
            return navList[i].id;
          }
        }
        // 3) Fallback if entire folder is already culled: immediate next non-skipped shot forward
        for (let i = maxSkipIdx + 1; i < navList.length; i++) {
          if (canLandFallback(navList[i])) return navList[i].id;
        }
        for (let i = maxSkipIdx + 1; i < navList.length; i++) {
          const cand = navList[i];
          if (
            !skipShotIds.has(cand.id) &&
            (!isDeleteMode ||
              (deleteStateByShotId[cand.id] || 'unrated') !== 'trash')
          ) {
            return cand.id;
          }
        }
        for (let i = minSkipIdx - 1; i >= 0; i--) {
          const cand = navList[i];
          if (
            !skipShotIds.has(cand.id) &&
            (!isDeleteMode ||
              (deleteStateByShotId[cand.id] || 'unrated') !== 'trash')
          ) {
            return cand.id;
          }
        }
        return actedShotId;
      }

      // Standalone single-shot action: jump to immediately following unculled photo/series forward
      for (let i = startIdx + 1; i < navList.length; i++) {
        if (isUnculledCandidate(navList[i])) {
          return navList[i].id;
        }
      }
      for (let i = startIdx - 1; i >= 0; i--) {
        if (isUnculledCandidate(navList[i])) {
          return navList[i].id;
        }
      }
      for (let i = startIdx + 1; i < navList.length; i++) {
        if (canLandFallback(navList[i])) return navList[i].id;
      }
      if (!isDeleteMode && startIdx + 1 < navList.length) {
        return navList[startIdx + 1].id;
      }
      for (let i = startIdx - 1; i >= 0; i--) {
        if (canLandFallback(navList[i])) return navList[i].id;
      }
      return actedShotId;
    },
    [
      isDeleteMode,
      deleteStateByShotId,
      selectStateByShotId,
      autoDimmedShotIds,
      isComparisonActive,
      activeComparisonShots,
      statusFilter,
      filteredOrderedShots,
      allOrderedShots,
    ]
  );

  const triggerCardExitGhost = useCallback(
    (dir: 'left' | 'right' | null, explicitStartX?: number) => {
      markInteractionActive(550);
      swipeAnimControlsRef.current?.stop();
      swipeAnimControlsRef.current = null;
      const startX =
        typeof explicitStartX === 'number' ? explicitStartX : dragX.get();
      dragX.jump(0);

      if (!dir || prefersReducedMotion || !displayedPhoto) {
        setExitingSwipeCard(null);
        return;
      }

      const url =
        sharpMediaMapRef.current[displayedPhoto.id]?.url ||
        tempPreviewMapRef.current[displayedPhoto.id];
      setExitingSwipeCard({
        key: `${displayedPhoto.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        url,
        name: displayedPhoto.name,
        dir,
        startX,
      });
    },
    [dragX, prefersReducedMotion, displayedPhoto]
  );

  // Update ONLY the current mode's state on a single shot (preserving the other mode's state!)
  const applyShotModePatch = useCallback(
    (
      shot: PhotoShotItem,
      patch: { selectState?: SelectModeState; deleteState?: DeleteModeState },
      options: {
        advance?: boolean;
        skipSeriesShots?: PhotoShotItem[];
        closeOpenSeries?: boolean;
        swipeExit?: 'left' | 'right' | null;
        startX?: number;
        springResetDrag?: boolean;
      } = {}
    ) => {
      const {
        advance = true,
        skipSeriesShots,
        closeOpenSeries = false,
        swipeExit = null,
        startX,
        springResetDrag = false,
      } = options;

      if (patch.selectState === 'selected' || patch.deleteState === 'spared') {
        triggerHaptic('keep', hapticSettingsRef.current);
      } else if (patch.deleteState === 'trash') {
        triggerHaptic('trash', hapticSettingsRef.current);
      } else {
        triggerHaptic('selection', hapticSettingsRef.current);
      }

      if (swipeExit) {
        triggerCardExitGhost(swipeExit, startX);
      } else if (springResetDrag) {
        setExitingSwipeCard(null);
        swipeAnimControlsRef.current?.stop();
        swipeAnimControlsRef.current = animate(dragX, 0, {
          type: 'spring',
          stiffness: 460,
          damping: 34,
        });
      } else {
        setExitingSwipeCard(null);
        dragX.jump(0);
      }

      const wasInActiveSeries =
        isSeriesOpen || activeComparisonIds.has(shot.id);
      const removedFromSeriesShotId =
        (isDeleteMode && patch.deleteState === 'trash' && wasInActiveSeries) ||
        (!isDeleteMode &&
          patch.selectState === 'dimmed' &&
          isSeriesOpen &&
          activeComparisonIds.has(shot.id))
          ? shot.id
          : undefined;

      const remainingSeriesIds = removedFromSeriesShotId
        ? activeComparisonShots
            .filter((s) => {
              if (s.id === shot.id) return false;
              if (isDeleteMode) {
                return (deleteStateByShotId[s.id] || 'unrated') !== 'trash';
              }
              return true;
            })
            .map((s) => s.id)
        : null;

      const isEmptyingOpenSeries = Boolean(
        removedFromSeriesShotId &&
          remainingSeriesIds &&
          remainingSeriesIds.length === 0
      );

      const skipSet = buildFullSeriesSkipSet(
        skipSeriesShots ||
          (isEmptyingOpenSeries ? activeComparisonShots : undefined),
        shot.id
      );
      const nextId = advance
        ? findNextAfterModeAction(shot.id, skipSet)
        : null;

      const prevSnapshot: Record<string, PersistedDecisionEntry | null> = {};
      for (const f of shot.files) {
        prevSnapshot[f.id] = ratingsMap[f.id] ?? null;
      }

      setUndoStack((prev) => [
        ...prev.slice(-39),
        {
          files: shot.files,
          prevEntries: prevSnapshot,
          prevActiveShotId: displayedShot?.id || shot.id,
          ...(closeOpenSeries && activeComparisonShots.length > 0
            ? {
                restoredSeriesShotIds: activeComparisonShots.map((s) => s.id),
                wasSeriesOpen: isSeriesOpen,
                wasManualSeriesPinned: activeSeriesShotIds.size > 0,
              }
            : removedFromSeriesShotId
              ? { removedFromSeriesShotId, wasSeriesOpen: isSeriesOpen }
              : {}),
        },
      ]);

      const batchId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const pairLabel = shot.files.length > 1 ? shot.formatSummary : undefined;
      const nowMs = Date.now();

      setRatingsMap((prev) => {
        const next = { ...prev };
        for (const f of shot.files) {
          const updated = buildUpdatedEntry(
            prev[f.id],
            f,
            patch,
            batchId,
            pairLabel,
            nowMs
          );
          if (updated) next[f.id] = updated;
          else delete next[f.id];
        }
        return next;
      });

      if (closeOpenSeries) {
        setActiveSeriesShotIds(new Set());
        setIsSeriesOpen(false);
        setIsEditingSeries(false);
        setSelectedSeriesMultiIds(new Set());
      } else if (removedFromSeriesShotId && remainingSeriesIds) {
        setSelectedSeriesMultiIds((curr) => {
          if (!curr.has(shot.id)) return curr;
          const next = new Set(curr);
          next.delete(shot.id);
          return next;
        });

        if (remainingSeriesIds.length === 0) {
          setActiveSeriesShotIds(new Set());
          setIsSeriesOpen(false);
          setIsEditingSeries(false);
        } else if (isSeriesOpen || activeSeriesShotIds.size > 0) {
          setActiveSeriesShotIds(new Set(remainingSeriesIds));
        }
      }

      if (advance && nextId && nextId !== shot.id) {
        if (
          !isSeriesOpen &&
          !isEditingSeries &&
          activeSeriesShotIds.size > 0 &&
          !activeSeriesShotIds.has(nextId)
        ) {
          setActiveSeriesShotIds(new Set());
        }
        setActiveShotId(nextId);
      }
    },
    [
      ratingsMap,
      isDeleteMode,
      deleteStateByShotId,
      displayedShot?.id,
      buildFullSeriesSkipSet,
      findNextAfterModeAction,
      isSeriesOpen,
      isEditingSeries,
      activeSeriesShotIds,
      activeComparisonIds,
      activeComparisonShots,
      triggerCardExitGhost,
      dragX,
    ]
  );

  // Batch series actions strictly scoped to active workflowMode:
  // - Výběr ('select'): marks positiveIds as selectState='selected', leaves unchecked siblings unrated (so autoDimmedShotIds grays them without condemning to trash!)
  // - Mazání ('delete'): marks positiveIds as deleteState='spared' (never 'selected'!), marks all other shots in targetShots as deleteState='trash'
  const resolveSeriesWithDecisions = useCallback(
    (
      targetShots: PhotoShotItem[],
      positiveIds: Set<string>,
      exitDir: 'left' | 'right',
      options: { preserveExistingSpared?: boolean; startX?: number } = {}
    ) => {
      if (!displayedShot || targetShots.length === 0) return;
      const { preserveExistingSpared = false, startX } = options;

      const targetShotIds =
        buildFullSeriesSkipSet(targetShots, displayedShot.id) ||
        new Set(targetShots.map((s) => s.id));
      const allTargetFiles: DrivePhotoFile[] = [];
      const prevSnapshot: Record<string, PersistedDecisionEntry | null> = {};

      for (const s of targetShots) {
        for (const f of s.files) {
          allTargetFiles.push(f);
          prevSnapshot[f.id] = ratingsMap[f.id] ?? null;
        }
      }

      triggerHaptic(exitDir === 'left' ? 'trash' : 'keep', hapticSettingsRef.current);
      triggerCardExitGhost(exitDir, startX);

      setUndoStack((prev) => [
        ...prev.slice(-39),
        {
          files: allTargetFiles,
          prevEntries: prevSnapshot,
          prevActiveShotId: displayedShot.id,
          restoredSeriesShotIds: targetShots.map((s) => s.id),
          wasSeriesOpen: isSeriesOpen,
          wasManualSeriesPinned: activeSeriesShotIds.size > 0,
        },
      ]);

      const batchId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const nowMs = Date.now();

      setRatingsMap((prev) => {
        const next = { ...prev };
        for (const s of targetShots) {
          const isPositive = positiveIds.has(s.id);
          const pairLabel = s.files.length > 1 ? s.formatSummary : undefined;

          let patch: {
            selectState?: SelectModeState;
            deleteState?: DeleteModeState;
          };
          if (isDeleteMode) {
            const alreadySpared =
              preserveExistingSpared && deleteStateByShotId[s.id] === 'spared';
            patch = {
              deleteState: isPositive || alreadySpared ? 'spared' : 'trash',
            };
          } else {
            patch = {
              selectState: isPositive ? 'selected' : 'unrated',
            };
          }

          for (const f of s.files) {
            const updated = buildUpdatedEntry(
              prev[f.id],
              f,
              patch,
              batchId,
              pairLabel,
              nowMs
            );
            if (updated) next[f.id] = updated;
            else delete next[f.id];
          }
        }
        return next;
      });

      const nextOutsideId = findNextAfterModeAction(
        displayedShot.id,
        targetShotIds
      );

      setActiveSeriesShotIds(new Set());
      setIsSeriesOpen(false);
      setIsEditingSeries(false);
      setSelectedSeriesMultiIds(new Set());
      if (nextOutsideId && nextOutsideId !== displayedShot.id) {
        setActiveShotId(nextOutsideId);
      }

      // Continuous subtle calibration reinforcement ONLY when user explicitly selects/keeps >=2 frames together in a series.
      // Never marks unselected siblings as 'different' because rejected frames in a burst are usually the same scene.
      if (positiveIds.size >= 2) {
        const positiveList = targetShots.filter((s) => positiveIds.has(s.id));
        const anchorShot = positiveList[0];
        const anchorFp = anchorShot
          ? fingerprintsRef.current[anchorShot.primary.id]
          : undefined;
        if (anchorShot && anchorFp) {
          const sameExamples: VisualCalibrationExample[] = [];
          for (let i = 1; i < positiveList.length && sameExamples.length < 3; i++) {
            const other = positiveList[i];
            const otherFp = fingerprintsRef.current[other.primary.id];
            if (!otherFp) continue;
            const metrics = computeVisualSimilarity(anchorFp, otherFp);
            if (!metrics.incompatible) {
              sameExamples.push({
                pairKey: `${anchorShot.primary.id}__${other.primary.id}`,
                idA: anchorShot.primary.id,
                idB: other.primary.id,
                label: 'same',
                metrics,
              });
            }
          }
          if (sameExamples.length > 0) {
            onAppendCalibrationFeedback(sameExamples, similaritySensitivity);
          }
        }
      }
    },
    [
      displayedShot,
      activeSeriesShotIds.size,
      ratingsMap,
      isSeriesOpen,
      isDeleteMode,
      deleteStateByShotId,
      buildFullSeriesSkipSet,
      findNextAfterModeAction,
      triggerCardExitGhost,
      onAppendCalibrationFeedback,
      similaritySensitivity,
    ]
  );

  const applySeriesBatchAction = useCallback(
    (action: 'keep-one' | 'reject-all' | 'skip-series', startX?: number) => {
      if (!displayedShot || activeComparisonShots.length === 0) return;
      if (action === 'reject-all') {
        if (!isDeleteMode) return;
        resolveSeriesWithDecisions(activeComparisonShots, new Set(), 'left', {
          startX,
        });
      } else if (action === 'skip-series') {
        if (isDeleteMode) return;
        const targetShotIds =
          buildFullSeriesSkipSet(activeComparisonShots, displayedShot.id) ||
          new Set(activeComparisonShots.map((s) => s.id));
        const targetShots = allOrderedShots.filter((s) =>
          targetShotIds.has(s.id)
        );
        const allTargetFiles: DrivePhotoFile[] = [];
        const prevSnapshot: Record<string, PersistedDecisionEntry | null> = {};
        for (const s of targetShots) {
          for (const f of s.files) {
            allTargetFiles.push(f);
            prevSnapshot[f.id] = ratingsMap[f.id] ?? null;
          }
        }

        triggerHaptic('selection', hapticSettingsRef.current);
        triggerCardExitGhost('left', startX);

        setUndoStack((prev) => [
          ...prev.slice(-39),
          {
            files: allTargetFiles,
            prevEntries: prevSnapshot,
            prevActiveShotId: displayedShot.id,
            restoredSeriesShotIds: targetShots.map((s) => s.id),
            wasSeriesOpen: isSeriesOpen,
            wasManualSeriesPinned: activeSeriesShotIds.size > 0,
          },
        ]);

        const batchId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const nowMs = Date.now();
        setRatingsMap((prev) => {
          const next = { ...prev };
          for (const s of targetShots) {
            const pairLabel = s.files.length > 1 ? s.formatSummary : undefined;
            for (const f of s.files) {
              const updated = buildUpdatedEntry(
                prev[f.id],
                f,
                { selectState: 'dimmed' },
                batchId,
                pairLabel,
                nowMs
              );
              if (updated) next[f.id] = updated;
              else delete next[f.id];
            }
          }
          return next;
        });

        const nextOutsideId = findNextAfterModeAction(
          displayedShot.id,
          targetShotIds
        );
        setActiveSeriesShotIds(new Set());
        setIsSeriesOpen(false);
        setIsEditingSeries(false);
        setSelectedSeriesMultiIds(new Set());
        if (nextOutsideId && nextOutsideId !== displayedShot.id) {
          setActiveShotId(nextOutsideId);
        }
      } else {
        if (isDeleteMode) {
          resolveSeriesWithDecisions(
            activeComparisonShots,
            new Set([displayedShot.id]),
            'right',
            { preserveExistingSpared: !isSeriesOpen, startX }
          );
        } else {
          // In Výběr ('select'), selecting 1 shot in a series ONLY selects that shot; siblings automatically dim gray via autoDimmedShotIds!
          applyShotModePatch(
            displayedShot,
            { selectState: 'selected' },
            {
              advance: true,
              skipSeriesShots: activeComparisonShots,
              closeOpenSeries: true,
              swipeExit: 'right',
              startX,
            }
          );
        }
      }
    },
    [
      displayedShot,
      activeComparisonShots,
      allOrderedShots,
      isDeleteMode,
      isSeriesOpen,
      activeSeriesShotIds.size,
      ratingsMap,
      buildFullSeriesSkipSet,
      findNextAfterModeAction,
      triggerCardExitGhost,
      resolveSeriesWithDecisions,
      applyShotModePatch,
    ]
  );

  const handleToggleMultiSelectShot = useCallback((shotId: string) => {
    triggerHaptic('selection', hapticSettingsRef.current);
    setSelectedSeriesMultiIds((prev) => {
      const next = new Set(prev);
      if (next.has(shotId)) {
        next.delete(shotId);
      } else {
        next.add(shotId);
      }
      return next;
    });
  }, []);

  const handleConfirmSeriesMultiSelect = useCallback(() => {
    const validSelected = new Set(
      activeComparisonShots
        .filter((s) => selectedSeriesMultiIds.has(s.id))
        .map((s) => s.id)
    );
    if (validSelected.size === 0) return;
    resolveSeriesWithDecisions(activeComparisonShots, validSelected, 'right');
  }, [
    activeComparisonShots,
    selectedSeriesMultiIds,
    resolveSeriesWithDecisions,
  ]);

  // Unified primary Left/Right actions strictly separated by workflowMode ('select' vs 'delete'):
  // - Výběr ('select'):
  //   * Right = select photo (selectState='selected'); if in a series, siblings automatically dim gray (never deleted!) and viewer steps past series.
  //   * Left = skip/dim photo (selectState='dimmed', never deleted!).
  // - Mazání ('delete'):
  //   * Right = spare photo (deleteState='spared', never selected!); if in a series, all other non-spared photos in that series are marked deleteState='trash' and viewer steps past series.
  //   * Left = mark photo for deletion (deleteState='trash').
  const handlePrimaryLeftAction = useCallback(
    (source: 'swipe' | 'tap', startX?: number) => {
      if (!displayedShot) return;

      if (isDeleteMode) {
        if (isSeriesOpen && activeComparisonShots.length >= 1) {
          applyShotModePatch(
            displayedShot,
            { deleteState: 'trash' },
            { advance: true, swipeExit: 'left', startX }
          );
          return;
        }
        const isAlreadyTrash =
          (deleteStateByShotId[displayedShot.id] || 'unrated') === 'trash';
        if (source === 'swipe' || !isAlreadyTrash) {
          applyShotModePatch(
            displayedShot,
            { deleteState: 'trash' },
            { advance: true, swipeExit: 'left', startX }
          );
        } else {
          applyShotModePatch(
            displayedShot,
            { deleteState: 'unrated' },
            { advance: false, swipeExit: null }
          );
        }
        return;
      }

      // Výběr ('select') mode: Left only dims/skips (never deletes!)
      const isAlreadyDimmed =
        (selectStateByShotId[displayedShot.id] || 'unrated') === 'dimmed';
      if (source === 'swipe' || isSeriesOpen || !isAlreadyDimmed) {
        applyShotModePatch(
          displayedShot,
          { selectState: 'dimmed' },
          { advance: true, swipeExit: 'left', startX }
        );
      } else {
        applyShotModePatch(
          displayedShot,
          { selectState: 'unrated' },
          { advance: false, swipeExit: null }
        );
      }
    },
    [
      displayedShot,
      isDeleteMode,
      isSeriesOpen,
      activeComparisonShots.length,
      deleteStateByShotId,
      selectStateByShotId,
      applyShotModePatch,
    ]
  );

  const handlePrimaryRightAction = useCallback(
    (source: 'swipe' | 'tap', startX?: number) => {
      if (!displayedShot) return;

      // Open series: swipe right / right button finishes the series, keeping all pinned shots + current shot
      if (isSeriesOpen && activeComparisonShots.length >= 2) {
        const validPinnedIds = activeComparisonShots
          .filter((s) => selectedSeriesMultiIds.has(s.id))
          .map((s) => s.id);
        const finalKeepIds = new Set<string>([
          ...validPinnedIds,
          displayedShot.id,
        ]);

        if (isDeleteMode) {
          resolveSeriesWithDecisions(
            activeComparisonShots,
            finalKeepIds,
            'right',
            { preserveExistingSpared: false, startX }
          );
          return;
        }

        if (validPinnedIds.length > 0) {
          resolveSeriesWithDecisions(
            activeComparisonShots,
            finalKeepIds,
            'right',
            { startX }
          );
          return;
        }

        applyShotModePatch(
          displayedShot,
          { selectState: 'selected' },
          {
            advance: true,
            skipSeriesShots: activeComparisonShots,
            closeOpenSeries: true,
            swipeExit: 'right',
            startX,
          }
        );
        return;
      }

      if (isDeleteMode) {
        const currDel = deleteStateByShotId[displayedShot.id] || 'unrated';
        const hasExistingSparedInSeries = Boolean(
          !isSeriesOpen &&
            activeBurstGroup &&
            activeBurstGroup.shots.length >= 2 &&
            activeBurstGroup.shots.some(
              (s) => (deleteStateByShotId[s.id] || 'unrated') === 'spared'
            )
        );

        if (source !== 'swipe' && !isSeriesOpen && currDel === 'spared') {
          applyShotModePatch(
            displayedShot,
            { deleteState: 'unrated' },
            { advance: false, swipeExit: null }
          );
          return;
        }

        // Closed series or trashed photo: rescuing/keeping inside an already-resolved series stays in place!
        if (!isSeriesOpen && (currDel === 'trash' || hasExistingSparedInSeries)) {
          if (currDel !== 'spared') {
            applyShotModePatch(
              displayedShot,
              { deleteState: 'spared' },
              {
                advance: false,
                swipeExit: null,
                springResetDrag: source === 'swipe',
              }
            );
          } else if (source === 'swipe') {
            swipeAnimControlsRef.current?.stop();
            swipeAnimControlsRef.current = animate(dragX, 0, {
              type: 'spring',
              stiffness: 460,
              damping: 34,
            });
          }
          return;
        }

        // Brand-new unresolved closed series: spare this photo and mark siblings for deletion, then advance
        if (
          !isSeriesOpen &&
          (autoSeriesEnabled || activeBurstGroup?.isManual) &&
          activeBurstGroup &&
          activeBurstGroup.shots.length >= 2
        ) {
          resolveSeriesWithDecisions(
            activeBurstGroup.shots,
            new Set([displayedShot.id]),
            'right',
            { preserveExistingSpared: true, startX }
          );
          return;
        }

        applyShotModePatch(
          displayedShot,
          { deleteState: 'spared' },
          {
            advance: true,
            closeOpenSeries: isSeriesOpen,
            swipeExit: 'right',
            startX,
          }
        );
        return;
      }

      // Výběr ('select'): Right selects this photo; in an already-resolved/skipped photo or series, stay in place!
      const currSel = selectStateByShotId[displayedShot.id] || 'unrated';
      const isAlreadySelected = currSel === 'selected';
      const isAutoDimmed = autoDimmedShotIds.has(displayedShot.id);
      const hasExistingSelectedInSeries = Boolean(
        !isSeriesOpen &&
          activeBurstGroup &&
          activeBurstGroup.shots.length >= 2 &&
          activeBurstGroup.shots.some(
            (s) => (selectStateByShotId[s.id] || 'unrated') === 'selected'
          )
      );

      if (source !== 'swipe' && !isSeriesOpen && isAlreadySelected) {
        applyShotModePatch(
          displayedShot,
          { selectState: 'unrated' },
          { advance: false, swipeExit: null }
        );
        return;
      }

      if (
        !isSeriesOpen &&
        (currSel === 'dimmed' || isAutoDimmed || hasExistingSelectedInSeries)
      ) {
        if (!isAlreadySelected) {
          applyShotModePatch(
            displayedShot,
            { selectState: 'selected' },
            {
              advance: false,
              swipeExit: null,
              springResetDrag: source === 'swipe',
            }
          );
        } else if (source === 'swipe') {
          swipeAnimControlsRef.current?.stop();
          swipeAnimControlsRef.current = animate(dragX, 0, {
            type: 'spring',
            stiffness: 460,
            damping: 34,
          });
        }
        return;
      }

      const seriesToAdvancePast =
        isSeriesOpen && activeComparisonShots.length >= 1
          ? activeComparisonShots
          : (autoSeriesEnabled || activeBurstGroup?.isManual) &&
              activeBurstGroup &&
              activeBurstGroup.shots.length >= 2
            ? activeBurstGroup.shots
            : undefined;

      applyShotModePatch(
        displayedShot,
        { selectState: 'selected' },
        {
          advance: true,
          skipSeriesShots: seriesToAdvancePast,
          closeOpenSeries: isSeriesOpen,
          swipeExit: 'right',
          startX,
        }
      );
    },
    [
      displayedShot,
      isDeleteMode,
      isSeriesOpen,
      activeComparisonShots,
      selectedSeriesMultiIds,
      autoSeriesEnabled,
      activeBurstGroup,
      deleteStateByShotId,
      selectStateByShotId,
      autoDimmedShotIds,
      resolveSeriesWithDecisions,
      applyShotModePatch,
      dragX,
    ]
  );

  handlePrimaryLeftActionRef.current = handlePrimaryLeftAction;
  handlePrimaryRightActionRef.current = handlePrimaryRightAction;

  // Navigate chronologically or inside active comparison set WITHOUT changing ratings
  const stepShot = useCallback(
    (delta: number) => {
      if (!displayedShot) return;
      markInteractionActive(240);

      if (isComparisonActive) {
        const idx = activeComparisonShots.findIndex(
          (s) => s.id === displayedShot.id
        );
        if (idx !== -1) {
          const nextIdx = Math.max(
            0,
            Math.min(activeComparisonShots.length - 1, idx + delta)
          );
          if (nextIdx !== idx) {
            triggerHaptic('selection', hapticSettingsRef.current);
            setExitingSwipeCard(null);
            dragX.jump(0);
            setActiveShotId(activeComparisonShots[nextIdx].id);
          }
          return;
        }
      }

      // Chronological navigation (respects active statusFilter; when unfiltered in Mazání skips already-trashed shots)
      const navList =
        statusFilter !== 'all' ? filteredOrderedShots : allOrderedShots;
      const currentIdx = navList.findIndex((s) => s.id === displayedShot.id);
      if (currentIdx === -1) return;

      const step = delta > 0 ? 1 : -1;
      for (
        let i = currentIdx + step;
        i >= 0 && i < navList.length;
        i += step
      ) {
        const candidate = navList[i];
        if (
          statusFilter !== 'all' ||
          !isDeleteMode ||
          (deleteStateByShotId[candidate.id] || 'unrated') !== 'trash'
        ) {
          triggerHaptic('selection', hapticSettingsRef.current);
          setExitingSwipeCard(null);
          dragX.jump(0);
          if (
            !isSeriesOpen &&
            !isEditingSeries &&
            activeSeriesShotIds.size > 0 &&
            !activeSeriesShotIds.has(candidate.id)
          ) {
            setActiveSeriesShotIds(new Set());
          }
          setActiveShotId(candidate.id);
          return;
        }
      }
    },
    [
      displayedShot,
      isComparisonActive,
      isSeriesOpen,
      isEditingSeries,
      activeSeriesShotIds,
      activeComparisonShots,
      statusFilter,
      filteredOrderedShots,
      allOrderedShots,
      isDeleteMode,
      deleteStateByShotId,
      dragX,
    ]
  );

  // Filmstrip or ScrubStrip direct click/glide
  const handleSelectShotFromStrip = useCallback(
    (shotId: string) => {
      markInteractionActive(160);
      triggerHaptic('selection', hapticSettingsRef.current);
      setExitingSwipeCard(null);
      dragX.jump(0);
      if (
        !isSeriesOpen &&
        !isEditingSeries &&
        activeSeriesShotIds.size > 0 &&
        !activeSeriesShotIds.has(shotId)
      ) {
        setActiveSeriesShotIds(new Set());
      }
      setActiveShotId(shotId);
    },
    [isSeriesOpen, isEditingSeries, activeSeriesShotIds, dragX]
  );

  // Create a manual editable series starting with the currently focused standalone shot (used from Gallery)
  const handleCreateSeriesAroundCurrent = useCallback(() => {
    if (!displayedShot) return;
    triggerHaptic('selection', hapticSettingsRef.current);
    setGallerySeriesEnabled(true);
    setActiveSeriesShotIds(new Set([displayedShot.id]));
    setIsSeriesOpen(false);
    setSelectedSeriesMultiIds(new Set());
    setIsEditingSeries(true);
  }, [displayedShot]);

  // Continuous adaptive learning when user adds or removes a shot from a series
  const learnFromManualSeriesEdit = useCallback(
    async (
      anchorShot: PhotoShotItem | null | undefined,
      editedShots: PhotoShotItem[],
      label: 'same' | 'different'
    ) => {
      if (!anchorShot || editedShots.length === 0) return;
      const getOrComputeFp = async (
        shot: PhotoShotItem
      ): Promise<VisualFingerprint | null> => {
        const cached = fingerprintsRef.current[shot.primary.id];
        if (cached) return cached;
        const localUrl =
          sharpMediaMapRef.current[shot.primary.id]?.url ||
          tempPreviewMapRef.current[shot.primary.id];
        const fp = await fingerprintWorkerClient.computeOffThread(
          accessToken,
          shot.primary,
          {
            existingLocalUrl: localUrl,
          }
        );
        if (fp && !studioUnmountedRef.current) {
          startTransition(() => {
            setFingerprintsMap((prev) =>
              prev[shot.primary.id] ? prev : { ...prev, [shot.primary.id]: fp }
            );
          });
        }
        return fp;
      };

      const anchorFp = await getOrComputeFp(anchorShot);
      if (!anchorFp || studioUnmountedRef.current) return;

      const pairsToLearn: VisualCalibrationExample[] = [];
      for (const other of editedShots.slice(0, 3)) {
        if (other.id === anchorShot.id || other.stem === anchorShot.stem) {
          continue;
        }
        const otherFp = await getOrComputeFp(other);
        if (!otherFp || studioUnmountedRef.current) continue;
        const metrics = computeVisualSimilarity(anchorFp, otherFp);
        if (metrics.incompatible) continue;
        pairsToLearn.push({
          pairKey: `${anchorShot.primary.id}__${other.primary.id}`,
          idA: anchorShot.primary.id,
          idB: other.primary.id,
          label,
          metrics,
        });
      }

      if (pairsToLearn.length > 0 && !studioUnmountedRef.current) {
        onAppendCalibrationFeedback(pairsToLearn, similaritySensitivity);
      }
    },
    [accessToken, onAppendCalibrationFeedback, similaritySensitivity]
  );

  // Toggle shots in or out of the editable active series, immediately locking it as an immutable ManualLockedSeries and learning calibration
  const handleToggleShotInSeries = useCallback(
    (shotId: string) => {
      triggerHaptic('selection', hapticSettingsRef.current);
      const base =
        activeSeriesShotIds.size > 0
          ? new Set(activeSeriesShotIds)
          : activeBurstGroup
            ? new Set(activeBurstGroup.shots.map((s) => s.id))
            : displayedShot
              ? new Set([displayedShot.id])
              : new Set<string>();

      const next = new Set(base);
      const wasInSeries = next.has(shotId);
      const addedShots: PhotoShotItem[] = [];
      const removedShots: PhotoShotItem[] = [];

      if (wasInSeries) {
        next.delete(shotId);
        const removed = shotsById.get(shotId);
        if (removed) removedShots.push(removed);
      } else {
        const neighborSeries = burstGroupByShotId.get(shotId);
        if (neighborSeries && neighborSeries.shots.length > 1) {
          let addedCount = 0;
          for (const member of neighborSeries.shots) {
            if (
              !isDeleteMode ||
              (deleteStateByShotId[member.id] || 'unrated') !== 'trash'
            ) {
              if (!next.has(member.id)) {
                next.add(member.id);
                addedShots.push(member);
              }
              addedCount++;
            }
          }
          if (addedCount === 0) {
            next.add(shotId);
            const single = shotsById.get(shotId);
            if (single) addedShots.push(single);
          }
        } else {
          next.add(shotId);
          const single = shotsById.get(shotId);
          if (single) addedShots.push(single);
        }
      }

      setActiveSeriesShotIds(next);
      if (next.size === 0) {
        setIsSeriesOpen(false);
        setIsEditingSeries(false);
        setSelectedSeriesMultiIds(new Set());
      }

      const orderedNextShots = allOrderedShots.filter((s) => next.has(s.id));
      if (
        wasInSeries &&
        isSeriesOpen &&
        !isEditingSeries &&
        displayedShot?.id === shotId &&
        orderedNextShots.length > 0
      ) {
        const oldIdx = allOrderedShots.findIndex((s) => s.id === shotId);
        const nextCandidate =
          orderedNextShots.find(
            (s) => allOrderedShots.findIndex((o) => o.id === s.id) > oldIdx
          ) || orderedNextShots[orderedNextShots.length - 1];
        if (nextCandidate) {
          setActiveShotId(nextCandidate.id);
        }
      }
      const anchorShot =
        (displayedShot && next.has(displayedShot.id) ? displayedShot : null) ||
        orderedNextShots[0] ||
        displayedShot;

      // Persist immutable locked manual series whenever series is edited
      const touchSet = new Set<string>([...base, ...next]);
      const existingMatch = manualSeriesRef.current.find((ms) =>
        ms.shotIds.some((id) => touchSet.has(id))
      );
      const remainingManual = manualSeriesRef.current.filter(
        (ms) => !ms.shotIds.some((id) => touchSet.has(id))
      );
      const distinctStems = Array.from(
        new Set(orderedNextShots.map((s) => s.stem))
      );
      if (orderedNextShots.length >= 2 && distinctStems.length >= 2) {
        const lockedId =
          existingMatch?.id ||
          `manual-${orderedNextShots[0].id}-${Date.now()}`;
        commitManualSeries([
          ...remainingManual,
          {
            id: lockedId,
            shotIds: orderedNextShots.map((s) => s.id),
            stems: distinctStems,
            updatedAtMs: Date.now(),
          },
        ]);
      } else {
        commitManualSeries(remainingManual);
      }

      if (addedShots.length > 0 && anchorShot) {
        void learnFromManualSeriesEdit(anchorShot, addedShots, 'same');
      } else if (removedShots.length > 0 && anchorShot) {
        void learnFromManualSeriesEdit(anchorShot, removedShots, 'different');
      }
    },
    [
      activeSeriesShotIds,
      activeBurstGroup,
      displayedShot,
      isSeriesOpen,
      isEditingSeries,
      shotsById,
      burstGroupByShotId,
      isDeleteMode,
      deleteStateByShotId,
      allOrderedShots,
      commitManualSeries,
      learnFromManualSeriesEdit,
    ]
  );

  const handleToggleEditingSeries = useCallback(() => {
    triggerHaptic('selection', hapticSettingsRef.current);
    setSelectedSeriesMultiIds(new Set());
    setIsEditingSeries((wasEditing) => {
      if (wasEditing) {
        setActiveSeriesShotIds((curr) =>
          curr.size <= 1 && !activeBurstGroup ? new Set() : curr
        );
        return false;
      }
      setActiveSeriesShotIds((prev) => {
        if (prev.size > 0) return prev;
        if (activeBurstGroup) {
          return new Set(activeBurstGroup.shots.map((s) => s.id));
        }
        return displayedShot ? new Set([displayedShot.id]) : prev;
      });
      return true;
    });
  }, [activeBurstGroup, displayedShot]);

  const handleOpenSeries = useCallback(() => {
    markInteractionActive(200);
    fingerprintWorkerClient.cancelAll();
    triggerHaptic('selection', hapticSettingsRef.current);
    const groupCandidate = activeBurstGroup || underlyingBurstGroup;
    const rawSeedIds =
      activeSeriesShotIds.size > 0
        ? Array.from(activeSeriesShotIds)
        : groupCandidate
          ? groupCandidate.shots.map((s) => s.id)
          : displayedShot
            ? [displayedShot.id]
            : [];

    if (rawSeedIds.length === 0) return;

    const filteredSeedIds = rawSeedIds.filter((id) =>
      isDeleteMode
        ? (deleteStateByShotId[id] || 'unrated') !== 'trash'
        : (selectStateByShotId[id] || 'unrated') !== 'dimmed'
    );
    const seedIds = new Set(
      filteredSeedIds.length > 0 ? filteredSeedIds : rawSeedIds
    );

    const preSeededPins = new Set<string>();
    for (const id of seedIds) {
      if (
        isDeleteMode
          ? deleteStateByShotId[id] === 'spared'
          : selectStateByShotId[id] === 'selected'
      ) {
        preSeededPins.add(id);
      }
    }

    setActiveSeriesShotIds(seedIds);
    setIsEditingSeries(false);
    setSelectedSeriesMultiIds(preSeededPins);
    setIsSeriesOpen(true);
    setStudioMode('detail');

    if (displayedShot && !seedIds.has(displayedShot.id)) {
      const firstInSeries = allOrderedShots.find((s) => seedIds.has(s.id));
      if (firstInSeries) {
        setActiveShotId(firstInSeries.id);
      }
    }
  }, [
    activeSeriesShotIds,
    activeBurstGroup,
    underlyingBurstGroup,
    displayedShot,
    allOrderedShots,
    isDeleteMode,
    deleteStateByShotId,
    selectStateByShotId,
  ]);

  // Immediately reveal ONLY the currently displayed photo's already-detected series when filmstrip series is OFF
  const handleRevealSinglePhotoSeries = useCallback(() => {
    if (!displayedShot || !underlyingBurstGroup) return;
    if (underlyingBurstGroup.shots.length < 2) return;
    markInteractionActive(200);
    fingerprintWorkerClient.cancelAll();
    triggerHaptic('selection', hapticSettingsRef.current);
    const rawSeedIds = underlyingBurstGroup.shots.map((s) => s.id);
    const filteredSeedIds = rawSeedIds.filter((id) =>
      isDeleteMode
        ? (deleteStateByShotId[id] || 'unrated') !== 'trash'
        : (selectStateByShotId[id] || 'unrated') !== 'dimmed'
    );
    const seedIds = new Set(
      filteredSeedIds.length > 0 ? filteredSeedIds : rawSeedIds
    );
    const preSeededPins = new Set<string>();
    for (const id of seedIds) {
      if (
        isDeleteMode
          ? deleteStateByShotId[id] === 'spared'
          : selectStateByShotId[id] === 'selected'
      ) {
        preSeededPins.add(id);
      }
    }
    setActiveSeriesShotIds(seedIds);
    setIsEditingSeries(false);
    setSelectedSeriesMultiIds(preSeededPins);
    setIsSeriesOpen(true);
    setStudioMode('detail');
    if (!seedIds.has(displayedShot.id)) {
      const firstInSeries = allOrderedShots.find((s) => seedIds.has(s.id));
      if (firstInSeries) {
        setActiveShotId(firstInSeries.id);
      }
    }
  }, [
    displayedShot,
    underlyingBurstGroup,
    allOrderedShots,
    isDeleteMode,
    deleteStateByShotId,
    selectStateByShotId,
  ]);

  // Second click on an already-centered thumbnail in the main bottom Filmstrip:
  // opens the series if part of a series, or directly selects/marks the standalone photo!
  const handleActivateCurrentShotFromFilmstrip = useCallback(
    (shotId: string) => {
      if (!displayedShot || displayedShot.id !== shotId) {
        handleSelectShotFromStrip(shotId);
        return;
      }
      if (
        activeComparisonShots.length >= 2 ||
        (activeBurstGroup && activeBurstGroup.shots.length >= 2)
      ) {
        handleOpenSeries();
        return;
      }
      if (isDeleteMode) {
        handlePrimaryLeftAction('tap');
      } else {
        handlePrimaryRightAction('tap');
      }
    },
    [
      displayedShot,
      handleSelectShotFromStrip,
      activeComparisonShots.length,
      activeBurstGroup,
      handleOpenSeries,
      isDeleteMode,
      handlePrimaryLeftAction,
      handlePrimaryRightAction,
    ]
  );

  const handleCancelAnalyzeSeriesFaces = useCallback(() => {
    faceAnalysisAbortRef.current?.abort();
    faceAnalysisAbortRef.current = null;
    setFaceAnalysisProgress(null);
  }, []);

  const handleAnalyzeSeriesFaces = useCallback(
    async (explicitShots?: PhotoShotItem[]) => {
      const targetShots = explicitShots ?? activeSeriesBaseShots;
      if (targetShots.length === 0) return;

      faceAnalysisAbortRef.current?.abort();
      const controller = new AbortController();
      faceAnalysisAbortRef.current = controller;
      setFaceAnalysisError(null);
      setFaceAnalysisProgress({
        phase: 'checking-cache',
        completed: 0,
        total: targetShots.length,
      });

      try {
        const analyzedMap = await analyzeSeriesPhotos({
          shots: targetShots,
          accessToken,
          folderId: folder.id,
          sharpMediaMap: sharpMediaMapRef.current,
          signal: controller.signal,
          onProgress: (progress) => {
            if (!controller.signal.aborted) {
              setFaceAnalysisProgress(progress);
            }
          },
        });

        if (controller.signal.aborted) return;

        if (Object.keys(analyzedMap).length === 0) {
          setFaceAnalysisError(
            t(
              'Nepodařilo se zanalyzovat žádný snímek v sérii.',
              'Could not analyze any photo in this series.'
            )
          );
          return;
        }

        const merged = { ...rawFaceCacheByPhotoId, ...analyzedMap };
        setRawFaceCacheByPhotoId(merged);
        setFaceSortByRank(true);

        const ranked = evaluateSeriesFaceAnalysis({
          shots: targetShots.map((s) => ({
            shotId: s.id,
            photoId: s.primary.id,
            raw: merged[s.primary.id] || null,
          })),
          blinkThreshold: faceAnalysisSettings.blinkThreshold,
        });

        if (ranked.length > 0) {
          setActiveShotId(ranked[0].shotId);
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        const message =
          err instanceof Error && err.message
            ? err.message
            : t(
                'Analýza obličejů selhala. Pro první stažení modelu zkontrolujte připojení.',
                'Face analysis failed. Check your connection for the first-time model download.'
              );
        setFaceAnalysisError(message);
      } finally {
        if (faceAnalysisAbortRef.current === controller) {
          faceAnalysisAbortRef.current = null;
          setFaceAnalysisProgress(null);
        }
      }
    },
    [
      activeSeriesBaseShots,
      accessToken,
      folder.id,
      rawFaceCacheByPhotoId,
      faceAnalysisSettings.blinkThreshold,
      t,
    ]
  );

  const handleCloseSeries = useCallback(() => {
    markInteractionActive(160);
    triggerHaptic('selection', hapticSettingsRef.current);
    faceAnalysisAbortRef.current?.abort();
    faceAnalysisAbortRef.current = null;
    setFaceAnalysisProgress(null);
    setFaceAnalysisError(null);
    setFaceSortByRank(false);
    setActiveSeriesShotIds(new Set());
    setIsSeriesOpen(false);
    setIsEditingSeries(false);
    setSelectedSeriesMultiIds(new Set());
  }, []);

  const handleSkipEntireSeries = useCallback(() => {
    applySeriesBatchAction('skip-series');
  }, [applySeriesBatchAction]);

  const handleRejectEntireSeries = useCallback(() => {
    applySeriesBatchAction('reject-all');
  }, [applySeriesBatchAction]);

  const handleToggleGallerySeriesEnabled = useCallback((nextEnabled: boolean) => {
    triggerHaptic('selection', hapticSettingsRef.current);
    setGallerySeriesEnabled(nextEnabled);
    setIsSeriesOpen(false);
    setIsEditingSeries(false);
    setSelectedSeriesMultiIds(new Set());
    if (!nextEnabled) {
      setActiveSeriesShotIds(new Set());
      setGalleryOnlySeriesFilter(false);
    }
  }, []);

  // Open a photo from Full Gallery into Detail + Filmstrip view with slide-down choreography
  const handleOpenShotFromGallery = useCallback(
    (shotId: string, sourceRect?: DOMRect) => {
      triggerHaptic('selection', hapticSettingsRef.current);
      setExitingSwipeCard(null);
      dragX.jump(0);

      const canvasRect = studioCanvasRef.current?.getBoundingClientRect();
      if (sourceRect && canvasRect && !prefersReducedMotion) {
        const targetCenterX = canvasRect.left + canvasRect.width / 2;
        const targetCenterY =
          canvasRect.top + Math.max(120, (canvasRect.height - 170) / 2);
        const tileCenterX = sourceRect.left + sourceRect.width / 2;
        const tileCenterY = sourceRect.top + sourceRect.height / 2;
        const startScale = Math.max(
          0.18,
          Math.min(0.65, sourceRect.width / Math.max(240, canvasRect.width))
        );
        setGalleryToDetailAnim({
          offsetX: tileCenterX - targetCenterX,
          offsetY: tileCenterY - targetCenterY,
          startScale,
          seq: Date.now(),
        });
      } else {
        setGalleryToDetailAnim(null);
      }

      setActiveShotId(shotId);
      setStudioMode('detail');
    },
    [prefersReducedMotion, dragX]
  );

  const handleSwitchStudioMode = useCallback(
    (nextMode: 'detail' | 'gallery') => {
      if (nextMode === studioMode) return;
      triggerHaptic('selection', hapticSettingsRef.current);
      setGalleryToDetailAnim(null);
      if (nextMode === 'gallery') {
        if (isZoomed) resetZoom();
        if (isPhotoFullscreen) exitPhotoFullscreen();
      }
      setStudioMode(nextMode);
    },
    [studioMode, isZoomed, resetZoom, isPhotoFullscreen, exitPhotoFullscreen]
  );

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) return;
    const last = stack[stack.length - 1];
    triggerHaptic('undo', hapticSettingsRef.current);
    setExitingSwipeCard(null);
    dragX.jump(0);
    setSelectedSeriesMultiIds(new Set());

    setUndoStack((prev) => prev.slice(0, -1));

    setRatingsMap((curr) => {
      const next = { ...curr };
      for (const f of last.files) {
        const oldEntry = last.prevEntries[f.id];
        if (oldEntry) {
          next[f.id] = oldEntry;
        } else {
          delete next[f.id];
        }
      }
      return next;
    });

    if (last.restoredSeriesShotIds && last.restoredSeriesShotIds.length > 0) {
      if (last.wasSeriesOpen) {
        setIsSeriesOpen(true);
      }
      if (last.wasSeriesOpen || last.wasManualSeriesPinned) {
        setActiveSeriesShotIds(new Set(last.restoredSeriesShotIds));
      } else {
        setActiveSeriesShotIds(new Set());
      }
    } else if (last.removedFromSeriesShotId) {
      const restoredId = last.removedFromSeriesShotId;
      if (last.wasSeriesOpen) {
        setIsSeriesOpen(true);
      }
      setActiveSeriesShotIds((currIds) => {
        const nextIds = new Set(currIds);
        nextIds.add(restoredId);
        return nextIds;
      });
    }

    if (last.prevActiveShotId) {
      setActiveShotId(last.prevActiveShotId);
    }
  }, [dragX]);

  const [resetScopeNotice, setResetScopeNotice] = useState<string | null>(null);
  const [confirmResetAllArmed, setConfirmResetAllArmed] = useState(false);
  const [armedResetScope, setArmedResetScope] =
    useState<PartialResetScope | null>(null);
  const [dismissedEndBanner, setDismissedEndBanner] = useState(false);
  const [furthestVisitedIdx, setFurthestVisitedIdx] = useState(-1);

  useEffect(() => {
    setDismissedEndBanner(false);
    setConfirmResetAllArmed(false);
    setArmedResetScope(null);
    setFurthestVisitedIdx(-1);
    setStatusFilter('all');
  }, [folder.id, workflowMode]);

  useEffect(() => {
    if (!isDrawerOpen) {
      setArmedResetScope(null);
    }
  }, [isDrawerOpen]);

  const handleChangeFormatFilter = useCallback(
    (next: FormatFilter) => {
      triggerHaptic('selection', hapticSettingsRef.current);
      setExitingSwipeCard(null);
      dragX.jump(0);
      setActiveSeriesShotIds(new Set());
      setIsSeriesOpen(false);
      setIsEditingSeries(false);
      setSelectedSeriesMultiIds(new Set());
      setFormatFilter(next);
    },
    [dragX]
  );

  const handleChangeStatusFilter = useCallback(
    (next: StatusFilter) => {
      triggerHaptic('selection', hapticSettingsRef.current);
      setExitingSwipeCard(null);
      dragX.jump(0);
      setActiveSeriesShotIds(new Set());
      setIsSeriesOpen(false);
      setIsEditingSeries(false);
      setSelectedSeriesMultiIds(new Set());
      setStatusFilter(next);
    },
    [dragX]
  );

  const handleResetAllFilters = useCallback(() => {
    triggerHaptic('selection', hapticSettingsRef.current);
    setExitingSwipeCard(null);
    dragX.jump(0);
    setActiveSeriesShotIds(new Set());
    setIsSeriesOpen(false);
    setIsEditingSeries(false);
    setSelectedSeriesMultiIds(new Set());
    setFormatFilter('all');
    setStatusFilter('all');
  }, [dragX]);

  useEffect(() => {
    if (isDeleteMode ? unratedDeleteCount > 0 : unratedSelectCount > 0) {
      setDismissedEndBanner(false);
    }
  }, [isDeleteMode, unratedDeleteCount, unratedSelectCount]);

  const handlePartialResetScope = useCallback(
    (scope: PartialResetScope) => {
      triggerHaptic('undo', hapticSettingsRef.current);
      setUndoStack([]);
      setExitingSwipeCard(null);
      dragX.jump(0);
      setConfirmResetAllArmed(false);
      setArmedResetScope(null);

      if (
        scope === 'everything' ||
        scope === 'all-delete' ||
        scope === 'all-select'
      ) {
        setFurthestVisitedIdx(-1);
      }

      if (scope === 'manual-series' || scope === 'everything') {
        commitManualSeries([]);
        setActiveSeriesShotIds(new Set());
        setIsSeriesOpen(false);
        setIsEditingSeries(false);
        setSelectedSeriesMultiIds(new Set());
      }

      if (scope === 'everything') {
        clearLocalResumePosition(folder.id);
        currentResumeCursorRef.current = null;
        lastSavedResumeShotIdRef.current = null;
        setPendingResumeTarget(null);
        setResumeImageReady(false);
        setIsZoomed(false);
        setShowExifPanel(false);
        const firstShot = allOrderedShots[0];
        if (firstShot) {
          setActiveShotId(firstShot.id);
        }
      }

      if (scope !== 'manual-series') {
        setRatingsMap((prev) => {
          const { nextEntries } = applyPartialResetToEntries(prev, scope);
          return nextEntries;
        });
      }

      const matchedOption = partialResetOptions.find((o) => o.scope === scope);
      setResetScopeNotice(
        matchedOption
          ? t(`Hotovo: ${matchedOption.label}`, `Done: ${matchedOption.label}`)
          : t(
              'Vybraná část postupu byla vyresetována.',
              'Selected progress was reset.'
            )
      );
      window.setTimeout(() => {
        setResetScopeNotice((curr) =>
          curr && matchedOption && curr.includes(matchedOption.label)
            ? null
            : curr
        );
      }, 3200);
    },
    [folder.id, dragX, commitManualSeries, allOrderedShots, partialResetOptions, t]
  );

  displayedShotRef.current = displayedShot;

  const enrichedAttemptedIdsRef = useRef<Set<string>>(new Set());
  const missingExifPhotosRef = useRef<DrivePhotoFile[]>(missingExifPhotos);
  missingExifPhotosRef.current = missingExifPhotos;
  const studioUnmountedRef = useRef(false);

  useEffect(() => {
    studioUnmountedRef.current = false;
    return () => {
      studioUnmountedRef.current = true;
    };
  }, []);

  // Automatic continuous off-thread high-quality CR3/RAW preview stream powered by
  // ResilientCr3BatchManager: tracks failing CR3/RAW items in a retry queue, pauses cleanly
  // if network is lost for >30s, persists the exact index position to localStorage, and
  // automatically resumes once connectivity is restored.
  useEffect(() => {
    if (
      !ratingsHydrated ||
      pendingResumeTarget ||
      isComparisonActive ||
      isFolderFullyCulled ||
      allOrderedShots.length === 0
    ) {
      return;
    }

    const controller = new AbortController();

    const abortableSleep = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        if (controller.signal.aborted) {
          resolve();
          return;
        }
        const t = window.setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          window.clearTimeout(t);
          resolve();
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });

    void (async () => {
      await abortableSleep(450);
      if (controller.signal.aborted || studioUnmountedRef.current) return;

      const { detailFileIds } = await getCachedFolderFileIds(folder.id);
      if (controller.signal.aborted || studioUnmountedRef.current) return;

      const shotsSnapshot = allOrderedShotsRef.current;
      if (shotsSnapshot.length === 0) return;

      const activeId = displayedShotRef.current?.id;
      const foundActiveIdx = activeId
        ? shotsSnapshot.findIndex((s) => s.id === activeId)
        : 0;
      const initialStartIndex =
        foundActiveIdx >= 0
          ? Math.min(shotsSnapshot.length - 1, foundActiveIdx + 4)
          : 0;

      const batchManager = new ResilientCr3BatchManager<PhotoShotItem>({
        folderId: folder.id,
        items: shotsSnapshot,
        getDescriptor: (shot) => ({
          fileId: shot.primary.id,
          fileName: shot.primary.name,
          fileExtension: shot.primary.fileExtension,
          isRaw: shot.primary.isRaw,
        }),
        requiresNetwork: !isLocalSource,
        concurrency: isLocalSource ? 2 : 1,
        itemSpacingMs: isLocalSource ? 20 : 350,
        networkPauseThresholdMs: 30_000,
        maxRawRetries: 5,
        maxStandardRetries: 3,
        initialStartIndex,
        shouldSkip: (shot) =>
          detailFileIds.has(shot.primary.id) ||
          previewDecodeWorkerClient.isFileDecoding(shot.primary.id),
        waitForSlot: (slotSignal) => waitForBackgroundSlot(slotSignal),
        onAuthExpired: () => {
          if (!controller.signal.aborted && !studioUnmountedRef.current) {
            onAuthExpired();
          }
        },
        processItem: async (shot, _index, { signal: itemSignal }) => {
          if (itemSignal.aborted || studioUnmountedRef.current) {
            return { outcome: 'skip' };
          }
          const res =
            await previewDecodeWorkerClient.prewarmFileToIdbCacheDetailed(
              shot.primary,
              {
                accessToken,
                folderId: folder.id,
                isCulled: culledFileIdsRef.current.has(shot.primary.id),
                signal: itemSignal,
                onAuthExpired,
              }
            );
          if (res.authExpired) {
            throw new AuthExpiredError();
          }
          if (res.ok) {
            detailFileIds.add(shot.primary.id);
            return { outcome: res.skipped ? 'skip' : 'success' };
          }
          if (res.skipped) {
            return { outcome: 'skip' };
          }
          if (res.networkError) {
            return {
              outcome: 'network-error',
              errorMessage: res.error,
            };
          }
          return {
            outcome: 'retryable-error',
            errorMessage: res.error,
          };
        },
      });

      await batchManager.run(controller.signal);
    })();

    return () => {
      controller.abort();
    };
  }, [
    ratingsHydrated,
    pendingResumeTarget,
    isComparisonActive,
    isFolderFullyCulled,
    allOrderedShots.length,
    folder.id,
    accessToken,
    onAuthExpired,
    isLocalSource,
  ]);

  // Incrementally enrich missing EXIF capture timestamps outward from the active photo
  // across both Drive and local sources (automatically pauses when a series is open)
  useEffect(() => {
    if (
      isComparisonActive ||
      pendingResumeTarget ||
      !isDecisionsLoaded ||
      !onUpdatePhotoTimestamps
    ) {
      return;
    }

    const hasPending = missingExifPhotos.some(
      (f) => !enrichedAttemptedIdsRef.current.has(f.id)
    );
    if (!hasPending) return;

    const controller = new AbortController();

    void (async () => {
      const batchSize = isLocalSource ? 3 : 2;
      while (
        !controller.signal.aborted &&
        !studioUnmountedRef.current &&
        !activeBurstRef.current
      ) {
        await waitForBackgroundSlot(controller.signal);
        if (
          controller.signal.aborted ||
          studioUnmountedRef.current ||
          activeBurstRef.current
        ) {
          break;
        }
        if (!isLocalSource) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            break;
          }
          await waitForDriveRateLimitClear(controller.signal);
          if (
            controller.signal.aborted ||
            studioUnmountedRef.current ||
            activeBurstRef.current
          ) {
            break;
          }
        }

        const pendingAll = missingExifPhotosRef.current.filter(
          (f) => !enrichedAttemptedIdsRef.current.has(f.id)
        );
        if (pendingAll.length === 0) break;

        const shots = allOrderedShotsRef.current;
        const activeId = displayedShotRef.current?.id;
        const centerIdx = activeId
          ? Math.max(0, shots.findIndex((s) => s.id === activeId))
          : 0;
        const indexByFileId = new Map<string, number>();
        for (let i = 0; i < shots.length; i++) {
          indexByFileId.set(shots[i].primary.id, i);
        }
        pendingAll.sort((a, b) => {
          const ia = indexByFileId.get(a.id) ?? 999999;
          const ib = indexByFileId.get(b.id) ?? 999999;
          return Math.abs(ia - centerIdx) - Math.abs(ib - centerIdx);
        });

        const nextBatch = pendingAll.slice(0, batchSize);
        const chunkUpdates: Record<string, { ms: number; label: string }> = {};
        await Promise.all(
          nextBatch.map(async (file) => {
            try {
              const parsed = await extractExifTimestampFromHeader(
                accessToken,
                file
              );
              if (!controller.signal.aborted) {
                enrichedAttemptedIdsRef.current.add(file.id);
                if (parsed) {
                  chunkUpdates[file.id] = parsed;
                }
              }
            } catch {
              const transientDriveErr =
                !isLocalSource &&
                ((typeof navigator !== 'undefined' && navigator.onLine === false) ||
                  getDriveRateLimitWaitMs() > 0);
              if (!controller.signal.aborted && !transientDriveErr) {
                enrichedAttemptedIdsRef.current.add(file.id);
              }
            }
          })
        );

        if (
          !controller.signal.aborted &&
          !studioUnmountedRef.current &&
          Object.keys(chunkUpdates).length > 0
        ) {
          onUpdatePhotoTimestamps(chunkUpdates);
        }

        if (!controller.signal.aborted && !studioUnmountedRef.current) {
          await new Promise((r) =>
            window.setTimeout(r, isLocalSource ? 40 : 180)
          );
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [
    isComparisonActive,
    pendingResumeTarget,
    isDecisionsLoaded,
    missingExifPhotos.length,
    onUpdatePhotoTimestamps,
    accessToken,
    isLocalSource,
    reconnectSeq,
  ]);

  const currentSharp = displayedPhoto
    ? sharpMediaMap[displayedPhoto.id]
    : undefined;
  const currentTempUrl = displayedPhoto
    ? tempPreviewMap[displayedPhoto.id]
    : undefined;
  const currentDisplayUrl = currentSharp?.url || currentTempUrl;
  currentDisplayUrlRef.current = currentDisplayUrl;
  const isShowingTempOnly = Boolean(currentTempUrl && !currentSharp?.url);
  const currentUpgrading = displayedPhoto
    ? upgradingMap[displayedPhoto.id]
    : false;
  const currentError = displayedPhoto
    ? errorMap[displayedPhoto.id]
    : undefined;

  useEffect(() => {
    if (!currentDisplayUrl || currentError) {
      setIsSlowImgDecode(false);
      return;
    }
    const imgEl = zoomImgRef.current;
    if (
      loadedDisplayUrl === currentDisplayUrl ||
      (imgEl &&
        imgEl.complete &&
        imgEl.naturalWidth > 0 &&
        (imgEl.currentSrc === currentDisplayUrl ||
          imgEl.getAttribute('src') === currentDisplayUrl))
    ) {
      setLoadedDisplayUrl(currentDisplayUrl);
      setIsSlowImgDecode(false);
      return;
    }
    setIsSlowImgDecode(false);
    const timer = window.setTimeout(() => {
      setIsSlowImgDecode(true);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [currentDisplayUrl, currentError, loadedDisplayUrl]);

  const isCurrentFrameWaitingForSeriesHq = Boolean(
    isComparisonActive &&
      seriesPreloadStatus &&
      seriesPreloadStatus.ready < seriesPreloadStatus.total &&
      displayedPhoto &&
      (!currentSharp ||
        (displayedPhoto.isRaw && currentSharp.source === 'drive-thumbnail') ||
        (!displayedPhoto.isRaw &&
          currentSharp.source === 'drive-thumbnail' &&
          !currentSharp.url.includes('=s2400')))
  );

  const isPhotoSharpening = Boolean(
    displayedPhoto &&
      currentDisplayUrl &&
      !currentError &&
      (isShowingTempOnly ||
        currentUpgrading ||
        isCurrentFrameWaitingForSeriesHq ||
        isSlowImgDecode)
  );
  const displayedSelectState: SelectModeState = displayedShot
    ? selectStateByShotId[displayedShot.id] || 'unrated'
    : 'unrated';
  const displayedDeleteState: DeleteModeState = displayedShot
    ? deleteStateByShotId[displayedShot.id] || 'unrated'
    : 'unrated';
  const isDisplayedAutoDimmed = displayedShot
    ? autoDimmedShotIds.has(displayedShot.id)
    : false;

  const nextDisplayUrl = nextPeekPhoto
    ? sharpMediaMap[nextPeekPhoto.id]?.url || tempPreviewMap[nextPeekPhoto.id]
    : undefined;

  // If user opens Photo Details on a photo whose EXIF capture timestamp hasn't been read yet
  // (e.g. local file loaded from older preview cache), read it on-demand from the file header.
  useEffect(() => {
    if ((!showExifPanel && !photoOverlaySettings.showDateTaken) || !displayedPhoto) {
      return;
    }
    const hasExactMs =
      (typeof currentSharp?.exif?.dateTakenMs === 'number' &&
        Number.isFinite(currentSharp.exif.dateTakenMs)) ||
      (typeof displayedShot?.takenAtMs === 'number' &&
        Number.isFinite(displayedShot.takenAtMs)) ||
      (typeof displayedPhoto.takenAtMs === 'number' &&
        Number.isFinite(displayedPhoto.takenAtMs)) ||
      Boolean(onDemandTakenMap[displayedPhoto.id]);
    if (hasExactMs) return;

    const controller = new AbortController();
    const photoId = displayedPhoto.id;
    void extractExifTimestampFromHeader(
      accessToken,
      displayedPhoto,
      controller.signal
    )
      .then((ts) => {
        if (!ts || controller.signal.aborted) return;
        setOnDemandTakenMap((prev) =>
          prev[photoId]?.ms === ts.ms ? prev : { ...prev, [photoId]: ts }
        );
        onUpdatePhotoTimestamps?.({ [photoId]: ts });
      })
      .catch(() => {
        // Ignore header read failures; panel falls back cleanly
      });

    return () => {
      controller.abort();
    };
  }, [
    showExifPanel,
    photoOverlaySettings.showDateTaken,
    displayedPhoto,
    displayedShot?.takenAtMs,
    currentSharp?.exif?.dateTakenMs,
    onDemandTakenMap,
    accessToken,
    onUpdatePhotoTimestamps,
  ]);

  const displayedTakenAtMeta = useMemo(() => {
    const exactMs =
      typeof currentSharp?.exif?.dateTakenMs === 'number' &&
      Number.isFinite(currentSharp.exif.dateTakenMs)
        ? currentSharp.exif.dateTakenMs
        : displayedPhoto && onDemandTakenMap[displayedPhoto.id]
          ? onDemandTakenMap[displayedPhoto.id].ms
          : typeof displayedShot?.takenAtMs === 'number' &&
              Number.isFinite(displayedShot.takenAtMs)
            ? displayedShot.takenAtMs
            : typeof displayedPhoto?.takenAtMs === 'number' &&
                Number.isFinite(displayedPhoto.takenAtMs)
              ? displayedPhoto.takenAtMs
              : null;

    if (exactMs !== null) {
      return { ms: exactMs, rawLabel: null as string | null };
    }

    const exifDate = currentSharp?.exif?.dateTaken?.trim();
    if (exifDate && /\d{1,2}:\d{2}/.test(exifDate)) {
      return { ms: null as number | null, rawLabel: exifDate };
    }

    if (displayedShot?.takenAtLabel) {
      return { ms: null as number | null, rawLabel: displayedShot.takenAtLabel };
    }
    if (displayedPhoto?.takenAtLabel) {
      return { ms: null as number | null, rawLabel: displayedPhoto.takenAtLabel };
    }

    if (displayedPhoto?.modifiedTime) {
      const modMs = Date.parse(displayedPhoto.modifiedTime);
      if (Number.isFinite(modMs) && modMs > 0) {
        return { ms: modMs, rawLabel: null as string | null };
      }
    }

    if (exifDate) {
      return { ms: null as number | null, rawLabel: exifDate };
    }

    return { ms: null as number | null, rawLabel: null as string | null };
  }, [
    currentSharp?.exif?.dateTakenMs,
    currentSharp?.exif?.dateTaken,
    displayedShot?.takenAtMs,
    displayedShot?.takenAtLabel,
    displayedPhoto,
    onDemandTakenMap,
  ]);

  const displayedTakenAtText = useMemo(() => {
    const locale = lang === 'en' ? 'en-US' : 'cs-CZ';
    if (displayedTakenAtMeta.ms !== null) {
      return new Date(displayedTakenAtMeta.ms).toLocaleString(locale, {
        day: 'numeric',
        month: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    }
    if (displayedTakenAtMeta.rawLabel) {
      return displayedTakenAtMeta.rawLabel;
    }
    return t('Neuvedeno', 'Not available');
  }, [lang, t, displayedTakenAtMeta]);

  const overlayGrayInfoParts = useMemo(() => {
    if (!displayedPhoto) return [] as string[];
    const parts: string[] = [];
    const exif = currentSharp?.exif;

    if (photoOverlaySettings.showExposure) {
      const formattedExp = formatOverlayExposure(
        {
          aperture: exif?.aperture ?? displayedPhoto.aperture,
          exposureTime: exif?.exposureTime ?? displayedPhoto.exposureTime,
          iso: exif?.iso ?? displayedPhoto.isoSpeed,
        },
        photoOverlaySettings
      );
      if (formattedExp) parts.push(formattedExp);
    }

    if (photoOverlaySettings.showFocalLength) {
      const formattedFocal = formatOverlayFocalLength(
        exif?.focalLength ?? displayedPhoto.focalLength,
        photoOverlaySettings
      );
      if (formattedFocal) parts.push(formattedFocal);
    }

    if (photoOverlaySettings.showCamera) {
      const formattedCam = formatOverlayCamera(
        exif?.model || displayedPhoto.cameraModel,
        photoOverlaySettings
      );
      if (formattedCam) parts.push(formattedCam);
    }

    if (photoOverlaySettings.showLens) {
      const formattedLens = formatOverlayLens(
        exif?.lens,
        photoOverlaySettings
      );
      if (formattedLens) parts.push(formattedLens);
    }

    if (photoOverlaySettings.showDateTaken) {
      const formattedDate = formatOverlayDateTaken(
        displayedTakenAtMeta,
        photoOverlaySettings,
        lang
      );
      if (formattedDate) parts.push(formattedDate);
    }

    if (photoOverlaySettings.showFileDetails) {
      const formattedDetails = formatOverlayFileDetails(
        {
          fileExtension: displayedPhoto.fileExtension,
          sizeBytes: displayedPhoto.sizeBytes,
          width: displayedPhoto.width,
          height: displayedPhoto.height,
        },
        photoOverlaySettings,
        lang
      );
      if (formattedDetails) parts.push(formattedDetails);
    }

    return parts;
  }, [
    displayedPhoto,
    currentSharp?.exif,
    photoOverlaySettings,
    displayedTakenAtMeta,
    lang,
  ]);

  // Keep zoomed focal crop synchronized ONLY when switching frames inside comparison or upgrading sharpness
  const prevZoomedSrcKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const srcKey = `${displayedPhoto?.id ?? ''}|${currentDisplayUrl ?? ''}`;
    if (prevZoomedSrcKeyRef.current === srcKey) return;
    prevZoomedSrcKeyRef.current = srcKey;

    const curr = zoomTransformRef.current;
    if (curr.scale <= 1.001) return;

    const metrics = getBaseImageMetrics();
    if (!metrics) return;
    const focus = zoomFocusNormRef.current;
    const focusX0 = metrics.imgLeft0 + focus.relX * metrics.imgW0;
    const focusY0 = metrics.imgTop0 + focus.relY * metrics.imgH0;
    const rawTx = metrics.cw / 2 - focusX0 * curr.scale;
    const rawTy = metrics.ch / 2 - focusY0 * curr.scale;
    const next = clampZoomTransform(rawTx, rawTy, curr.scale, metrics);
    applyZoomTransformDom(next, metrics);
  }, [
    displayedPhoto?.id,
    currentDisplayUrl,
    getBaseImageMetrics,
    clampZoomTransform,
    applyZoomTransformDom,
  ]);

  const activeShotIndex = displayedShot
    ? allOrderedShots.findIndex((s) => s.id === displayedShot.id)
    : -1;

  const visibleShotIndex = displayedShot
    ? filteredOrderedShots.findIndex((s) => s.id === displayedShot.id)
    : -1;

  useEffect(() => {
    if (pendingResumeTarget || activeShotIndex <= 0) return;
    setFurthestVisitedIdx((prev) =>
      activeShotIndex - 1 > prev ? activeShotIndex - 1 : prev
    );
  }, [activeShotIndex, pendingResumeTarget]);

  // Mid-album Google Photos export set: ONLY non-deleted photos up to (and to the left of)
  // the furthest shot on the filmstrip that the user has passed, kept, or deleted.
  // Unreviewed photos to the right are strictly excluded.
  const {
    reviewedTotalShotCount,
    reviewedKeptFiles,
    reviewedKeptShotCount,
    reviewedKeptBytes,
  } = useMemo(() => {
    if (allOrderedShots.length === 0) {
      return {
        reviewedTotalShotCount: 0,
        reviewedKeptFiles: [] as DrivePhotoFile[],
        reviewedKeptShotCount: 0,
        reviewedKeptBytes: 0,
      };
    }

    let lastActedIdx = -1;
    for (let i = allOrderedShots.length - 1; i >= 0; i--) {
      const shotId = allOrderedShots[i].id;
      const acted = isDeleteMode
        ? (deleteStateByShotId[shotId] || 'unrated') !== 'unrated'
        : (selectStateByShotId[shotId] || 'unrated') !== 'unrated';
      if (acted) {
        lastActedIdx = i;
        break;
      }
    }

    const clampedVisited = Math.min(
      allOrderedShots.length - 1,
      furthestVisitedIdx
    );
    const cutoff = Math.max(lastActedIdx, clampedVisited);

    if (cutoff < 0) {
      return {
        reviewedTotalShotCount: 0,
        reviewedKeptFiles: [] as DrivePhotoFile[],
        reviewedKeptShotCount: 0,
        reviewedKeptBytes: 0,
      };
    }

    const trashIdSet = new Set(trashFiles.map((f) => f.id));
    const seenIds = new Set<string>();
    const outFiles: DrivePhotoFile[] = [];
    let outShots = 0;
    let outBytes = 0;

    for (let i = 0; i <= cutoff; i++) {
      const shot = allOrderedShots[i];
      if ((deleteStateByShotId[shot.id] || 'unrated') === 'trash') {
        continue;
      }
      let addedForShot = false;
      for (const f of shot.files) {
        if (trashIdSet.has(f.id) || seenIds.has(f.id)) continue;
        seenIds.add(f.id);
        outFiles.push(f);
        outBytes += f.sizeBytes || 0;
        addedForShot = true;
      }
      if (addedForShot) {
        outShots++;
      }
    }

    return {
      reviewedTotalShotCount: cutoff + 1,
      reviewedKeptFiles: outFiles,
      reviewedKeptShotCount: outShots,
      reviewedKeptBytes: outBytes,
    };
  }, [
    allOrderedShots,
    isDeleteMode,
    deleteStateByShotId,
    selectStateByShotId,
    furthestVisitedIdx,
    trashFiles,
  ]);

  const comparisonIndex =
    isComparisonActive && displayedShot
      ? activeComparisonShots.findIndex((s) => s.id === displayedShot.id)
      : -1;

  const overlayPrimaryTitle = (() => {
    if (!photoOverlaySettings.showFileName || !displayedShot) return null;
    const indexLabel =
      isComparisonActive && comparisonIndex >= 0
        ? `${comparisonIndex + 1}/${activeComparisonShots.length}${
            activeBurstGroup?.matchReason === 'visual'
              ? t(' · podobný vzhled', ' · similar look')
              : activeBurstGroup?.matchReason === 'mixed'
                ? t(' · čas i vzhled', ' · time & look')
                : ''
          }`
        : visibleShotIndex >= 0
          ? `#${visibleShotIndex + 1}/${filteredOrderedShots.length}`
          : null;
    return formatOverlayPrimaryTitle(
      { indexLabel, fileName: displayedShot.primary.name },
      photoOverlaySettings
    );
  })();

  const overlayShowPairBadge = Boolean(
    photoOverlaySettings.showFileName &&
      photoOverlaySettings.fileShowPairBadge &&
      displayedShot?.isPaired
  );

  const overlayHasHeader = Boolean(overlayPrimaryTitle || overlayShowPairBadge);

  const canStepPrev = isComparisonActive
    ? comparisonIndex > 0
    : statusFilter !== 'all'
      ? visibleShotIndex > 0
      : activeShotIndex > 0 &&
        (!isDeleteMode ||
          allOrderedShots
            .slice(0, activeShotIndex)
            .some((s) => (deleteStateByShotId[s.id] || 'unrated') !== 'trash'));

  const canStepNext = isComparisonActive
    ? comparisonIndex >= 0 &&
      comparisonIndex < activeComparisonShots.length - 1
    : statusFilter !== 'all'
      ? visibleShotIndex >= 0 &&
        visibleShotIndex < filteredOrderedShots.length - 1
      : activeShotIndex >= 0 &&
        (!isDeleteMode
          ? activeShotIndex < allOrderedShots.length - 1
          : allOrderedShots
              .slice(activeShotIndex + 1)
              .some(
                (s) => (deleteStateByShotId[s.id] || 'unrated') !== 'trash'
              ));

  const visiblePickedFiles = pickedFiles.slice(0, pickedVisibleLimit);
  const hiddenPickedCount = Math.max(
    0,
    pickedFiles.length - pickedVisibleLimit
  );

  const renderPhotoStage = () => {
    if (!displayedShot || !displayedPhoto) return null;
    return (
      <div className="flex-1 min-h-0 w-full relative select-none overflow-hidden">
        {/* Underlying Next Card Preview */}
        {nextPeekPhoto && (
          <div
            aria-hidden="true"
            className="absolute inset-0 rounded-2xl border border-zinc-800/70 bg-[#121215] scale-[0.97] translate-y-1.5 opacity-60 overflow-hidden flex items-center justify-center pointer-events-none p-2 sm:p-4"
          >
            {nextDisplayUrl ? (
              <img
                src={nextDisplayUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="h-full w-full object-contain opacity-45"
              />
            ) : (
              <span className="text-xs text-zinc-600 font-mono">
                {nextPeekPhoto.name}
              </span>
            )}
          </div>
        )}

        {/* Active Photo Card (decoupled from exiting fly-out overlay to eliminate dragX glitching) */}
        <div className="relative h-full w-full">
          <motion.div
            key={displayedPhoto.id}
            style={{
              x:
                isZoomed || isMultiTouchPinching || isPhotoFullscreen
                  ? 0
                  : dragX,
              rotate:
                isZoomed || isMultiTouchPinching || isPhotoFullscreen
                  ? 0
                  : cardRotate,
              touchAction: 'none',
              willChange: 'transform',
            }}
            className={`relative h-full w-full overflow-hidden ${
              isPhotoFullscreen
                ? 'rounded-none border-0 bg-black'
                : `rounded-2xl border bg-[#0D0D10] shadow-2xl ${
                    isDeleteMode
                      ? displayedDeleteState === 'trash'
                        ? 'border-rose-500/80 shadow-[0_0_24px_rgba(244,63,94,0.16)]'
                        : 'border-zinc-800'
                      : displayedSelectState === 'selected'
                        ? 'border-amber-400/80 shadow-[0_0_24px_rgba(245,158,11,0.16)]'
                        : 'border-zinc-800'
                  }`
            }`}
          >
            {/* Subtle top-edge progress bar while the visible photo is still sharpening */}
            {isPhotoSharpening && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 z-20 h-[2px] overflow-hidden bg-amber-500/20"
              >
                <div className="h-full w-full bg-amber-400/85 animate-pulse" />
              </div>
            )}

            {/* Top Status Indicators */}
            {!isZoomed && (
              <div
                className={`pointer-events-none absolute z-20 flex items-start justify-between gap-2 ${
                  isPhotoFullscreen
                    ? 'top-[calc(var(--selectra-safe-top)+0.75rem)] left-3 right-3'
                    : 'top-3.5 left-3.5 right-3.5'
                }`}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  {isDeleteMode ? (
                    displayedDeleteState === 'trash' && (
                      <span className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-2.5 py-1 text-xs font-bold text-white shadow-lg">
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{t('KE SMAZÁNÍ', 'TO DELETE')}</span>
                      </span>
                    )
                  ) : displayedSelectState === 'selected' ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-2.5 py-1 text-xs font-bold text-zinc-950 shadow-lg">
                      <Star className="w-3.5 h-3.5 fill-zinc-950" />
                      <span>{t('VYBRÁNO', 'PICKED')}</span>
                    </span>
                  ) : displayedSelectState === 'dimmed' ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900/90 border border-zinc-700 px-2.5 py-1 text-xs font-semibold text-zinc-400 shadow-lg">
                      <X className="w-3.5 h-3.5" />
                      <span>{t('PŘESKOČENO', 'SKIPPED')}</span>
                    </span>
                  ) : isDisplayedAutoDimmed ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900/90 border border-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-400 shadow-lg">
                      <span>{t('NEVYBRÁNO V SÉRII', 'NOT PICKED IN SERIES')}</span>
                    </span>
                  ) : null}

                  {isPhotoSharpening && (
                    <span
                      role="status"
                      aria-live="polite"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/45 bg-black/80 backdrop-blur-sm px-2.5 py-1 text-[11px] font-medium text-amber-200 shadow-lg"
                    >
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] border-amber-400/35 border-t-amber-300 animate-spin" />
                      <span>
                        {currentUpgrading && displayedPhoto.isRaw
                          ? t('Doostřuji RAW…', 'Sharpening RAW…')
                          : t('Načítám a doostřuji…', 'Loading & sharpening…')}
                      </span>
                    </span>
                  )}

                  {displayedFaceAnalysis && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      onTouchStart={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="pointer-events-auto inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-zinc-700/90 bg-black/82 backdrop-blur-sm px-2 py-1 text-[11px] text-zinc-100 shadow-lg max-w-[calc(100vw-8rem)]"
                    >
                      <span
                        className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums leading-none ${
                          displayedFaceAnalysis.isBest
                            ? 'bg-amber-400 text-zinc-950'
                            : 'bg-zinc-800 text-zinc-200 border border-zinc-600/80'
                        }`}
                      >
                        {displayedFaceAnalysis.isBest
                          ? `★ #1 ${t('Nejlepší', 'Best')}`
                          : `#${displayedFaceAnalysis.rank}/${evaluatedSeriesFaces.length}`}
                      </span>
                      <span className="truncate font-medium tabular-nums">
                        {lang === 'en'
                          ? displayedFaceAnalysis.summaryEn
                          : displayedFaceAnalysis.summaryCs}
                      </span>
                      {displayedFaceAnalysis.faces.length > 0 && (
                        <button
                          type="button"
                          onClick={handleToggleFaceBoxes}
                          aria-pressed={faceAnalysisSettings.showFaceBoxes}
                          title={t(
                            'Přepnout zobrazení barevných rámečků přes obličeje',
                            'Toggle color-coded face boxes'
                          )}
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                            faceAnalysisSettings.showFaceBoxes
                              ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                              : 'border-zinc-700 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          <ScanFace className="w-3 h-3 shrink-0" aria-hidden="true" />
                          <span>{t('Rámečky', 'Boxes')}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
                  {(isSeriesOpen || isEditingSeries) &&
                    activeComparisonIds.size > 0 &&
                    displayedShot && (
                      <>
                        {isComparisonActive &&
                          seriesPreloadStatus &&
                          seriesPreloadStatus.ready <
                            seriesPreloadStatus.total && (
                            <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-black/80 px-2 py-1 font-mono text-[11px] font-medium text-amber-200 tabular-nums">
                              <span className="h-2.5 w-2.5 rounded-full border-[1.5px] border-amber-400/35 border-t-amber-300 animate-spin" />
                              <span>
                                {t('Kvalita série', 'Series quality')}{' '}
                                {seriesPreloadStatus.ready}/
                                {seriesPreloadStatus.total}
                              </span>
                            </span>
                          )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleShotInSeries(displayedShot.id);
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
                            activeComparisonIds.has(displayedShot.id)
                              ? 'bg-amber-500/20 border-amber-400/70 text-amber-200 hover:bg-amber-500/30'
                              : 'bg-black/80 border-zinc-700 text-zinc-200 hover:border-amber-400/60 hover:text-amber-200'
                          }`}
                        >
                          {activeComparisonIds.has(displayedShot.id) && (
                            <Check className="w-3 h-3" />
                          )}
                          <span>
                            {activeComparisonIds.has(displayedShot.id)
                              ? t('V sérii', 'In series')
                              : t('Zařadit do série', 'Add to series')}
                          </span>
                        </button>
                      </>
                    )}

                  {isPhotoFullscreen && (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setIsHistogramExpanded(false);
                          setShowExifPanel((s) => !s);
                        }}
                        onTouchStart={(e) => e.stopPropagation()}
                        onPointerDown={(e) => e.stopPropagation()}
                        title={t('Detaily snímku', 'Photo details')}
                        aria-label={t(
                          'Zobrazit EXIF detaily',
                          'Show EXIF details'
                        )}
                        aria-pressed={showExifPanel || isHistogramExpanded}
                        className={`min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border backdrop-blur-sm transition-colors cursor-pointer shadow-lg ${
                          showExifPanel || isHistogramExpanded
                            ? 'bg-amber-500/25 border-amber-400/80 text-amber-200'
                            : 'bg-black/70 border-zinc-700/80 text-zinc-100 hover:bg-black/90 hover:text-white'
                        }`}
                      >
                        <Info className="w-4 h-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          exitPhotoFullscreen();
                        }}
                        onTouchStart={(e) => e.stopPropagation()}
                        onPointerDown={(e) => e.stopPropagation()}
                        title={t('Ukončit celou obrazovku', 'Exit fullscreen')}
                        aria-label={t(
                          'Ukončit celou obrazovku',
                          'Exit fullscreen'
                        )}
                        className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl bg-black/70 border border-zinc-700/80 text-zinc-100 hover:bg-black/90 hover:text-white backdrop-blur-sm transition-colors cursor-pointer shadow-lg"
                      >
                        <Minimize2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Directional Swipe Stamps (disabled in fullscreen inspection mode) */}
            {!isZoomed && !isPhotoFullscreen && (
              <>
                <motion.div
                  style={{ opacity: pickOpacity }}
                  className={`pointer-events-none absolute top-14 left-5 z-20 flex items-center gap-2 rounded-xl border-2 px-4 py-2 shadow-lg ${
                    isSeriesOpen && openSeriesPinnedCount > 0
                      ? 'border-emerald-400 bg-emerald-950/90 text-emerald-200'
                      : isDeleteMode
                        ? 'border-zinc-400 bg-zinc-950/90 text-zinc-200'
                        : 'border-amber-400 bg-amber-950/90 text-amber-300'
                  }`}
                >
                  {isDeleteMode ? (
                    <Check
                      className={`w-5 h-5 stroke-[2.75] ${
                        isSeriesOpen && openSeriesPinnedCount > 0
                          ? 'text-emerald-300'
                          : 'text-zinc-200'
                      }`}
                    />
                  ) : (
                    <Star
                      className={`w-5 h-5 ${
                        isSeriesOpen && openSeriesPinnedCount > 0
                          ? 'fill-emerald-400 text-emerald-300'
                          : 'fill-amber-400 text-amber-400'
                      }`}
                    />
                  )}
                  <span className="font-display text-sm sm:text-base font-bold tracking-wide">
                    {isDeleteMode
                      ? isSeriesOpen && activeComparisonShots.length > 1
                        ? openSeriesPinnedCount > 0
                          ? t(
                              `NEMAZAT ${openSeriesSwipeFinalCount} (OSTATNÍ SMAZAT)`,
                              `KEEP ${openSeriesSwipeFinalCount} (DELETE OTHERS)`
                            )
                          : t(
                              'NEMAZAT (OSTATNÍ V SÉRII SMAZAT)',
                              'KEEP (DELETE OTHERS)'
                            )
                        : t('NEMAZAT', 'KEEP')
                      : isSeriesOpen && activeComparisonShots.length > 1
                        ? openSeriesPinnedCount > 0
                          ? t(
                              `VYBRAT ${openSeriesSwipeFinalCount} ★ (OSTATNÍ ZEŠEDNOU)`,
                              `PICK ${openSeriesSwipeFinalCount} ★ (DIM OTHERS)`
                            )
                          : t(
                              'VYBRAT ★ (OSTATNÍ ZEŠEDNOU)',
                              'PICK ★ (DIM OTHERS)'
                            )
                        : t('VYBRAT ★', 'PICK ★')}
                  </span>
                </motion.div>

                <motion.div
                  style={{ opacity: rejectOpacity }}
                  className={`pointer-events-none absolute top-14 right-5 z-20 flex items-center gap-2 rounded-xl border-2 px-4 py-2 shadow-lg ${
                    isDeleteMode
                      ? 'border-rose-500 bg-rose-950/90 text-rose-200'
                      : 'border-zinc-500 bg-zinc-950/90 text-zinc-300'
                  }`}
                >
                  {isDeleteMode ? (
                    <Trash2 className="w-5 h-5 text-rose-400" />
                  ) : (
                    <X className="w-5 h-5" />
                  )}
                  <span className="font-display text-sm sm:text-base font-bold tracking-wide">
                    {isDeleteMode
                      ? t('SMAZAT', 'DELETE')
                      : isSeriesOpen
                        ? t('VYŘADIT ZE SÉRIE', 'DROP FROM SERIES')
                        : t('PŘESKOČIT', 'SKIP')}
                  </span>
                </motion.div>
              </>
            )}

            {/* Photo Viewport (transform-based 1:1 anchor zoom + 1-finger pan + 2-finger pinch up to 6x) */}
            <div
              ref={zoomContainerRefCallback}
              className="relative h-full w-full overflow-hidden select-none touch-none"
            >
              <div
                ref={zoomLayerRefCallback}
                style={{
                  transformOrigin: '0 0',
                  transform: `translate3d(${zoomTransformRef.current.tx}px, ${zoomTransformRef.current.ty}px, 0) scale(${zoomTransformRef.current.scale})`,
                }}
                className={`relative h-full w-full flex items-center justify-center will-change-transform ${
                  isPhotoFullscreen ? 'p-0' : 'p-1.5 sm:p-4'
                }`}
              >
                {currentError && !currentDisplayUrl ? (
                  <div className="max-w-sm text-center space-y-3 p-6 mx-auto">
                    <ImageOff className="w-8 h-8 text-zinc-500 mx-auto" />
                    <p className="text-sm text-zinc-300">{currentError}</p>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        detailErrorRetryRef.current[displayedPhoto.id] = 0;
                        loadingRef.current.delete(displayedPhoto.id);
                        loadingRef.current.delete(`${displayedPhoto.id}:raw`);
                        inFlightLoadsRef.current.delete(displayedPhoto.id);
                        inFlightLoadsRef.current.delete(`${displayedPhoto.id}:raw`);
                        void loadPhotoProgressive(displayedPhoto, {
                          forceRawDecode: displayedPhoto.isRaw,
                          background: false,
                        });
                      }}
                      className="px-4 py-2 rounded-lg bg-zinc-800 text-xs font-medium text-zinc-100 hover:bg-zinc-700 cursor-pointer"
                    >
                      {t('Zkusit znovu dekódovat RAW', 'Retry RAW decode')}
                    </button>
                  </div>
                ) : currentDisplayUrl ? (
                  <>
                  <img
                    ref={zoomImgRefCallback}
                    data-zoom-img="true"
                    src={currentDisplayUrl}
                    alt={displayedPhoto.name}
                    referrerPolicy="no-referrer"
                    draggable={false}
                    decoding="async"
                    onLoad={() => {
                      detailErrorRetryRef.current[displayedPhoto.id] = 0;
                      setLoadedDisplayUrl(currentDisplayUrl);
                      setIsSlowImgDecode(false);
                      setStageImgLoadSeq((s) => s + 1);
                      const curr = zoomTransformRef.current;
                      if (curr.scale > 1.001) {
                        const metrics = getBaseImageMetrics();
                        if (metrics) {
                          const focus = zoomFocusNormRef.current;
                          const focusX0 =
                            metrics.imgLeft0 + focus.relX * metrics.imgW0;
                          const focusY0 =
                            metrics.imgTop0 + focus.relY * metrics.imgH0;
                          const rawTx = metrics.cw / 2 - focusX0 * curr.scale;
                          const rawTy = metrics.ch / 2 - focusY0 * curr.scale;
                          const next = clampZoomTransform(
                            rawTx,
                            rawTy,
                            curr.scale,
                            metrics
                          );
                          applyZoomTransformDom(next, metrics);
                        }
                      }
                    }}
                    onError={() => handleImageElementError(displayedPhoto)}
                    className={`w-full h-full object-contain select-none pointer-events-none transition-opacity ${
                      isPhotoFullscreen ? 'rounded-none' : 'rounded-lg'
                    } ${
                      isDeleteMode && displayedDeleteState === 'trash'
                        ? 'opacity-45 grayscale'
                        : ''
                    }`}
                  />
                  {displayedFaceAnalysis && (
                    <FaceAnalysisOverlay
                      faces={displayedFaceAnalysis.faces}
                      imageRect={faceOverlayImageRect}
                      visible={
                        faceAnalysisSettings.showFaceBoxes &&
                        displayedFaceAnalysis.faces.length > 0
                      }
                      lang={lang}
                    />
                  )}
                  </>
                ) : (
                  <div className="flex flex-col items-center gap-3 text-zinc-400">
                    <div className="h-8 w-8 rounded-full border-2 border-zinc-700 border-t-amber-400 animate-spin" />
                    <p className="text-xs sm:text-sm">
                      {displayedPhoto.isRaw
                        ? t(
                            `Načítám rychlý náhled ${displayedPhoto.fileExtension.toUpperCase()}…`,
                            `Loading quick ${displayedPhoto.fileExtension.toUpperCase()} preview…`
                          )
                        : t('Načítám rychlý náhled…', 'Loading quick preview…')}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Zoomed-in HUD (placed outside zoomContainerRefCallback so interactive buttons never pan/reset zoom) */}
            {isZoomed && (
              <div
                className={`pointer-events-none absolute z-20 flex items-center justify-between gap-2 ${
                  isPhotoFullscreen
                    ? 'top-[calc(var(--selectra-safe-top)+0.75rem)] left-3 right-3'
                    : 'top-2.5 left-3 right-3'
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  {isPhotoSharpening && (
                    <span
                      role="status"
                      aria-live="polite"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/45 bg-black/80 backdrop-blur-sm px-2.5 py-1 text-[11px] font-medium text-amber-200 shadow-lg"
                    >
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] border-amber-400/35 border-t-amber-300 animate-spin" />
                      <span>
                        {currentUpgrading && displayedPhoto.isRaw
                          ? t('Doostřuji RAW…', 'Sharpening RAW…')
                          : t('Načítám a doostřuji…', 'Loading & sharpening…')}
                      </span>
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span
                    ref={zoomReadoutRef}
                    aria-hidden="true"
                    className="pointer-events-none font-mono text-xs font-semibold text-amber-300 tabular-nums drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]"
                  >
                    {zoomTransformRef.current.scale.toFixed(1)}×
                  </span>

                  {isPhotoFullscreen && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      onTouchStart={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                      className="pointer-events-auto flex items-center gap-1.5"
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setIsHistogramExpanded(false);
                          setShowExifPanel((s) => !s);
                        }}
                        title={t('Detaily snímku', 'Photo details')}
                        aria-label={t(
                          'Zobrazit EXIF detaily',
                          'Show EXIF details'
                        )}
                        aria-pressed={showExifPanel || isHistogramExpanded}
                        className={`min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border backdrop-blur-sm transition-colors cursor-pointer shadow-lg ${
                          showExifPanel || isHistogramExpanded
                            ? 'bg-amber-500/25 border-amber-400/80 text-amber-200'
                            : 'bg-black/70 border-zinc-700/80 text-zinc-100 hover:bg-black/90 hover:text-white'
                        }`}
                      >
                        <Info className="w-4 h-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          exitPhotoFullscreen();
                        }}
                        title={t('Ukončit celou obrazovku', 'Exit fullscreen')}
                        aria-label={t(
                          'Ukončit celou obrazovku',
                          'Exit fullscreen'
                        )}
                        className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl bg-black/70 border border-zinc-700/80 text-zinc-100 hover:bg-black/90 hover:text-white backdrop-blur-sm transition-colors cursor-pointer shadow-lg"
                      >
                        <Minimize2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Frame Stepping Overlay Arrows (browse series/comparison or folder chronologically) */}
            {!isZoomed && canStepPrev && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  stepShot(-1);
                }}
                aria-label={t('Předchozí snímek', 'Previous photo')}
                className="absolute left-1.5 sm:left-2.5 top-1/2 -translate-y-1/2 z-20 min-h-[38px] min-w-[38px] sm:min-h-[44px] sm:min-w-[44px] inline-flex items-center justify-center rounded-full bg-black/65 border border-zinc-700 text-zinc-100 hover:bg-black/85 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>
            )}

            {!isZoomed && canStepNext && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  stepShot(1);
                }}
                aria-label={t('Další snímek', 'Next photo')}
                className="absolute right-1.5 sm:right-2.5 top-1/2 -translate-y-1/2 z-20 min-h-[38px] min-w-[38px] sm:min-h-[44px] sm:min-w-[44px] inline-flex items-center justify-center rounded-full bg-black/65 border border-zinc-700 text-zinc-100 hover:bg-black/85 cursor-pointer"
              >
                <ArrowRight className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>
            )}

            {/* Subtle Scrim Metadata & Histogram Overlay at Bottom of Card */}
            {!isZoomed &&
              !showExifPanel &&
              !isHistogramExpanded &&
              (overlayHasHeader ||
                overlayGrayInfoParts.length > 0 ||
                photoOverlaySettings.showHistogram ||
                (currentSharp?.source === 'drive-thumbnail' &&
                  displayedPhoto.isRaw)) && (
                <div
                  className={`pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-3 sm:px-5 pt-8 flex items-end justify-between gap-2.5 sm:gap-3 ${
                    isPhotoFullscreen
                      ? 'pb-[calc(var(--selectra-safe-bottom)+0.75rem)]'
                      : 'pb-2.5 sm:pb-3.5'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    {(overlayHasHeader || overlayGrayInfoParts.length > 0) && (
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        {overlayHasHeader && (
                          <p className="text-xs sm:text-sm font-semibold text-zinc-100 flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                            {overlayPrimaryTitle && (
                              <span className="break-all sm:truncate">
                                {overlayPrimaryTitle}
                              </span>
                            )}
                            {overlayShowPairBadge && (
                              <span className="shrink-0 inline-flex items-center gap-1 text-[11px] sm:text-xs font-medium text-amber-300">
                                <Link2
                                  className="w-3.5 h-3.5"
                                  aria-hidden="true"
                                />
                                {t('Pár', 'Pair')}: {displayedShot.formatSummary}
                              </span>
                            )}
                          </p>
                        )}

                        {overlayGrayInfoParts.length > 0 && (
                          <p className="font-mono text-[11px] sm:text-xs text-zinc-400 tabular-nums leading-snug break-words">
                            {overlayGrayInfoParts.join(' · ')}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="shrink-0 flex flex-col items-end gap-1.5">
                    {photoOverlaySettings.showHistogram && currentDisplayUrl && (
                      <PhotoHistogram
                        imageUrl={currentDisplayUrl}
                        imageEl={zoomImgRef.current}
                        imageVersion={stageImgLoadSeq}
                        mode={photoOverlaySettings.histogramMode}
                        size={photoOverlaySettings.histogramSize}
                        showClipping={photoOverlaySettings.histogramShowClipping}
                        variant="overlay"
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerHaptic('selection', hapticSettingsRef.current);
                          setIsHistogramExpanded(true);
                        }}
                      />
                    )}

                    {currentSharp?.source === 'drive-thumbnail' &&
                      displayedPhoto.isRaw && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void loadPhotoProgressive(displayedPhoto, true);
                          }}
                          disabled={currentUpgrading}
                          className="pointer-events-auto shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-black/75 border border-zinc-700 text-[11px] font-medium text-amber-300 hover:bg-zinc-900 cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span className="hidden sm:inline">
                            {currentUpgrading
                              ? t('Dekóduji RAW…', 'Decoding RAW…')
                              : t('Načíst RAW náhled', 'Load RAW preview')}
                          </span>
                          <span className="sm:hidden">RAW</span>
                        </button>
                      )}
                  </div>
                </div>
              )}

            {/* Enlarged Interactive Histogram Overlay (available both unzoomed and zoomed) */}
            {isHistogramExpanded && currentDisplayUrl && (
              <div
                onClick={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onTouchMove={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onWheel={(e) => e.stopPropagation()}
                className={`absolute inset-x-2 sm:inset-x-4 z-30 mx-auto w-auto max-w-md rounded-2xl border border-zinc-700/80 bg-black/92 backdrop-blur-md p-3.5 sm:p-4 shadow-2xl ${
                  isPhotoFullscreen
                    ? 'bottom-[calc(var(--selectra-safe-bottom)+0.75rem)]'
                    : 'bottom-2 sm:bottom-4'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-zinc-100">
                      {t('Histogram', 'Histogram')}
                    </span>
                    <p className="text-[11px] text-zinc-400 leading-tight mt-0.5">
                      {t(
                        'Klepnutím na graf ho zmenšíte',
                        'Tap graph to shrink'
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg border border-zinc-800 bg-zinc-950">
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic('selection', hapticSettingsRef.current);
                          handleUpdatePhotoOverlaySettings({
                            ...photoOverlaySettings,
                            histogramMode: 'rgb',
                          });
                        }}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                          photoOverlaySettings.histogramMode === 'rgb'
                            ? 'bg-zinc-800 text-zinc-100'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        RGB
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic('selection', hapticSettingsRef.current);
                          handleUpdatePhotoOverlaySettings({
                            ...photoOverlaySettings,
                            histogramMode: 'luma',
                          });
                        }}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                          photoOverlaySettings.histogramMode === 'luma'
                            ? 'bg-zinc-800 text-zinc-100'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {t('Jas', 'Luma')}
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('selection', hapticSettingsRef.current);
                        setIsHistogramExpanded(false);
                      }}
                      aria-label={t('Zmenšit histogram', 'Shrink histogram')}
                      className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:text-white hover:border-zinc-700 cursor-pointer"
                    >
                      <Minimize2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <PhotoHistogram
                  imageUrl={currentDisplayUrl}
                  imageEl={zoomImgRef.current}
                  imageVersion={stageImgLoadSeq}
                  mode={photoOverlaySettings.histogramMode}
                  variant="expanded"
                  onClick={(e) => {
                    e.stopPropagation();
                    triggerHaptic('selection', hapticSettingsRef.current);
                    setIsHistogramExpanded(false);
                  }}
                />
              </div>
            )}

            {/* Floating EXIF & Histogram Overlay Inside Card (available both unzoomed and zoomed) */}
            {showExifPanel && !isHistogramExpanded && (
              <div
                onClick={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                onTouchMove={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onWheel={(e) => e.stopPropagation()}
                className={`absolute inset-x-2 sm:inset-x-4 z-30 rounded-xl border border-zinc-700/80 bg-black/92 backdrop-blur-md p-3 sm:p-3.5 shadow-2xl max-h-[75%] overflow-y-auto ${
                  isPhotoFullscreen
                    ? 'bottom-[calc(var(--selectra-safe-bottom)+0.75rem)]'
                    : 'bottom-2 sm:bottom-4'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <span className="text-xs font-semibold text-zinc-200 break-all sm:truncate">
                    {displayedShot.primary.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowExifPanel(false)}
                    aria-label={t('Zavřít EXIF detaily', 'Close EXIF details')}
                    className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {currentDisplayUrl && (
                  <div className="mb-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                      <span>Histogram</span>
                      <div className="inline-flex items-center gap-1 p-0.5 rounded-md border border-zinc-800 bg-zinc-950">
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdatePhotoOverlaySettings({
                              ...photoOverlaySettings,
                              histogramMode: 'rgb',
                            })
                          }
                          className={`px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors ${
                            photoOverlaySettings.histogramMode === 'rgb'
                              ? 'bg-zinc-800 text-zinc-100'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          RGB
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdatePhotoOverlaySettings({
                              ...photoOverlaySettings,
                              histogramMode: 'luma',
                            })
                          }
                          className={`px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors ${
                            photoOverlaySettings.histogramMode === 'luma'
                              ? 'bg-zinc-800 text-zinc-100'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {t('Jas', 'Luma')}
                        </button>
                      </div>
                    </div>
                    <PhotoHistogram
                      imageUrl={currentDisplayUrl}
                      imageEl={zoomImgRef.current}
                      imageVersion={stageImgLoadSeq}
                      mode={photoOverlaySettings.histogramMode}
                      variant="panel"
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerHaptic('selection', hapticSettingsRef.current);
                        setShowExifPanel(false);
                        setIsHistogramExpanded(true);
                      }}
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                  <div className="col-span-2 sm:col-span-4 pb-2 border-b border-zinc-800/80">
                    <p className="text-zinc-500">{t('Pořízeno', 'Taken')}</p>
                    <p className="mt-0.5 font-mono font-medium text-zinc-100 tabular-nums">
                      {displayedTakenAtText}
                    </p>
                  </div>
                  <div>
                    <p className="text-zinc-500">{t('Fotoaparát', 'Camera')}</p>
                    <p className="mt-0.5 font-medium text-zinc-200 break-words sm:truncate">
                      {currentSharp?.exif?.model ||
                        displayedPhoto.cameraModel ||
                        t('Neuvedeno', 'Not available')}
                    </p>
                  </div>
                  <div>
                    <p className="text-zinc-500">{t('Objektiv', 'Lens')}</p>
                    <p className="mt-0.5 font-medium text-zinc-200 break-words sm:truncate">
                      {currentSharp?.exif?.lens ||
                        t('Neuvedeno', 'Not available')}
                    </p>
                  </div>
                  <div>
                    <p className="text-zinc-500">{t('Expozice', 'Exposure')}</p>
                    <p className="mt-0.5 font-mono text-zinc-200 tabular-nums break-words">
                      {[
                        (currentSharp?.exif?.aperture ?? displayedPhoto.aperture)
                          ? `f/${Number((currentSharp?.exif?.aperture ?? displayedPhoto.aperture)!.toFixed(1))}`
                          : null,
                        formatShutterSpeed(
                          currentSharp?.exif?.exposureTime ??
                            displayedPhoto.exposureTime
                        ),
                        (currentSharp?.exif?.iso ?? displayedPhoto.isoSpeed)
                          ? `ISO ${currentSharp?.exif?.iso ?? displayedPhoto.isoSpeed}`
                          : null,
                        (currentSharp?.exif?.focalLength ??
                          displayedPhoto.focalLength)
                          ? `${Math.round((currentSharp?.exif?.focalLength ?? displayedPhoto.focalLength)!)} mm`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || t('Neuvedeno', 'Not available')}
                    </p>
                  </div>
                  <div>
                    <p className="text-zinc-500">
                      {t('Zdroj náhledu', 'Preview source')}
                    </p>
                    <p className="mt-0.5 font-medium text-zinc-200 break-words">
                      {isPhotoSharpening ? (
                        <span className="inline-flex items-center gap-1.5 text-amber-300">
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] border-amber-400/35 border-t-amber-300 animate-spin" />
                          <span>
                            {t('Načítá a doostřuje se…', 'Loading & sharpening…')}
                          </span>
                        </span>
                      ) : isShowingTempOnly ? (
                        t('Dočasný náhled', 'Temp preview')
                      ) : currentSharp?.source === 'raw-embedded' ? (
                        t(
                          `Extrahováno z ${displayedPhoto.fileExtension.toUpperCase()}`,
                          `Extracted from ${displayedPhoto.fileExtension.toUpperCase()}`
                        )
                      ) : currentSharp?.source === 'local-media' ? (
                        t('Lokální soubor', 'Local file')
                      ) : currentSharp?.source === 'drive-media' ? (
                        t('Plný soubor', 'Full file')
                      ) : (
                        t('Ostrý náhled Drive', 'Sharp Drive preview')
                      )}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </motion.div>

          {/* Exiting Swipe Fly-Out Ghost (isolated from live dragX so incoming card never flickers) */}
          {exitingSwipeCard && (
            <motion.div
              key={exitingSwipeCard.key}
              initial={{
                x: exitingSwipeCard.startX,
                rotate: Math.max(
                  -12,
                  Math.min(12, exitingSwipeCard.startX / 24)
                ),
                opacity: 1,
              }}
              animate={{
                x: exitingSwipeCard.dir === 'right' ? 440 : -440,
                rotate: exitingSwipeCard.dir === 'right' ? 14 : -14,
                opacity: 0,
              }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              onAnimationComplete={() => {
                setExitingSwipeCard((curr) =>
                  curr?.key === exitingSwipeCard.key ? null : curr
                );
              }}
              className={`pointer-events-none absolute inset-0 z-30 rounded-2xl border bg-[#0D0D10] shadow-2xl overflow-hidden flex items-center justify-center p-1.5 sm:p-4 ${
                exitingSwipeCard.dir === 'right'
                  ? isDeleteMode
                    ? 'border-zinc-500/80'
                    : 'border-amber-400/75'
                  : isDeleteMode
                    ? 'border-rose-500/75'
                    : 'border-zinc-600/80'
              }`}
            >
              {exitingSwipeCard.url && (
                <img
                  src={exitingSwipeCard.url}
                  alt={exitingSwipeCard.name}
                  referrerPolicy="no-referrer"
                  draggable={false}
                  decoding="async"
                  className="w-full h-full object-contain rounded-lg"
                />
              )}
            </motion.div>
          )}
        </div>
      </div>
    );
  };

  const buildExifHintsForFile = useCallback(
    (file: DrivePhotoFile): NativePhotoExifHints | null => {
      const resolved = sharpMediaMap[file.id];
      const exif = resolved?.exif;
      const hints: NativePhotoExifHints = {};
      const make = exif?.make || file.cameraMake;
      const model = exif?.model || file.cameraModel;
      if (make) hints.cameraMake = make;
      if (model) hints.cameraModel = model;
      if (exif?.lens) hints.lensModel = exif.lens;
      if (exif?.dateTaken && /^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}/.test(exif.dateTaken)) {
        hints.dateTimeOriginal = exif.dateTaken.slice(0, 19);
      } else {
        const bestMs =
          typeof exif?.dateTakenMs === 'number' && Number.isFinite(exif.dateTakenMs)
            ? exif.dateTakenMs
            : typeof file.takenAtMs === 'number' && Number.isFinite(file.takenAtMs)
              ? file.takenAtMs
              : null;
        if (bestMs !== null) {
          const d = new Date(bestMs);
          const pad = (n: number) => String(n).padStart(2, '0');
          hints.dateTimeOriginal = `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        }
      }
      const iso =
        typeof exif?.iso === 'number' && exif.iso > 0
          ? exif.iso
          : file.isoSpeed;
      if (typeof iso === 'number' && iso > 0) {
        hints.iso = Math.round(iso);
      }
      const aperture =
        typeof exif?.aperture === 'number' && exif.aperture > 0
          ? exif.aperture
          : file.aperture;
      if (typeof aperture === 'number' && aperture > 0) {
        hints.fNumber = aperture;
      }
      const exposure =
        typeof exif?.exposureTime === 'number' && exif.exposureTime > 0
          ? exif.exposureTime
          : file.exposureTime;
      if (typeof exposure === 'number' && exposure > 0) {
        hints.exposureTime = exposure;
      }
      const focal =
        typeof exif?.focalLength === 'number' && exif.focalLength > 0
          ? exif.focalLength
          : file.focalLength;
      if (typeof focal === 'number' && focal > 0) {
        hints.focalLength = focal;
      }
      if (typeof exif?.orientation === 'number' && exif.orientation >= 1) {
        hints.orientation = exif.orientation;
      }
      return Object.keys(hints).length > 0 ? hints : null;
    },
    [sharpMediaMap]
  );

  const executeShareFile = useCallback(
    async (file: DrivePhotoFile, convertRawToJpg: boolean) => {
      if (photoActionBusy) return;
      setPhotoActionNotice(null);

      if (window.FrameCullNative?.sharePhoto) {
        setPhotoActionBusy('share');
        startShareProgressTracking();
        if (window.FrameCullNative.onSharePhotoProgress) {
          try {
            const unsub = await window.FrameCullNative.onSharePhotoProgress(
              ({ progress }) => {
                updateShareProgress(progress, true);
              }
            );
            shareProgressNativeUnsubRef.current = unsub;
          } catch {
            // Fall back to smooth timer progress on older native builds
          }
        }
        try {
          const isDriveFile = !file.sourceKind || file.sourceKind === 'drive';
          await window.FrameCullNative.sharePhoto({
            uri: file.nativeUri || null,
            driveFileId: isDriveFile ? file.id : null,
            accessToken: isDriveFile ? accessToken : null,
            fileName: file.name,
            mimeType: file.mimeType || null,
            convertRawToJpg,
            exifHints: convertRawToJpg ? buildExifHintsForFile(file) : null,
            chooserTitle: t('Sdílet fotografii', 'Share photo'),
          });
          updateShareProgress(1);
        } catch (err) {
          showPhotoActionNotice(
            err instanceof Error
              ? err.message
              : t('Nepodařilo se nasdílet fotografii.', 'Failed to share photo.'),
            'error'
          );
        } finally {
          stopShareProgressTracking();
          setPhotoActionBusy(null);
        }
        return;
      }

      // PWA / Web sharing path (supports iOS/iPadOS Share Sheet + Safari gesture fallback)
      setPhotoActionBusy('share');
      startShareProgressTracking();

      try {
        const preparedFile = await prepareWebPhotoFileForShare({
          file,
          convertRawToJpg,
          accessToken,
          onProgress: updateShareProgress,
        });
        updateShareProgress(1);
        const result = await tryWebShareFile(preparedFile);
        if (result.status === 'needs-gesture') {
          setPendingWebShare({
            file: result.file,
            candidates: result.candidates,
            sourcePhoto: file,
            canShareFiles: true,
            isRawOriginal: file.isRaw && !convertRawToJpg,
          });
        } else if (result.status === 'unsupported') {
          setPendingWebShare({
            file: result.file,
            sourcePhoto: file,
            canShareFiles: false,
            isRawOriginal: file.isRaw && !convertRawToJpg,
          });
        }
      } catch (err) {
        showPhotoActionNotice(
          err instanceof Error
            ? err.message
            : t(
                'Nepodařilo se připravit fotografii ke sdílení.',
                'Failed to prepare photo for sharing.'
              ),
          'error'
        );
      } finally {
        stopShareProgressTracking();
        setPhotoActionBusy(null);
      }
    },
    [
      photoActionBusy,
      accessToken,
      buildExifHintsForFile,
      showPhotoActionNotice,
      startShareProgressTracking,
      updateShareProgress,
      stopShareProgressTracking,
      t,
    ]
  );

  const handleShareCurrentPhoto = useCallback(() => {
    if (!displayedShot || photoActionBusy) return;
    const jpgFile = displayedShot.files.find((f) => !f.isRaw) || null;
    const rawFile = displayedShot.files.find((f) => f.isRaw) || null;

    if (jpgFile && rawFile) {
      setShareChooserShot(displayedShot);
      return;
    }
    if (jpgFile) {
      void executeShareFile(jpgFile, false);
      return;
    }
    if (rawFile) {
      setShareChooserShot(displayedShot);
    }
  }, [displayedShot, photoActionBusy, executeShareFile]);

  const launchFileInEditor = useCallback(
    async (file: DrivePhotoFile, editor: PreferredPhotoEditor) => {
      if (photoActionBusy) return;
      setPhotoActionNotice(null);
      if (!window.FrameCullNative?.openPhotoInEditor) {
        showPhotoActionNotice(
          t(
            'Otevírání v externím editoru je dostupné v Android aplikaci Selectra.',
            'Opening in an external editor is available in the Android Selectra app.'
          ),
          'error'
        );
        return;
      }
      setPhotoActionBusy('edit');
      startShareProgressTracking();
      if (window.FrameCullNative.onSharePhotoProgress) {
        try {
          const unsub = await window.FrameCullNative.onSharePhotoProgress(
            ({ progress }) => {
              updateShareProgress(progress, true);
            }
          );
          shareProgressNativeUnsubRef.current = unsub;
        } catch {
          // Fall back to smooth timer progress on older native builds
        }
      }
      const isDriveFile = !file.sourceKind || file.sourceKind === 'drive';
      try {
        await window.FrameCullNative.openPhotoInEditor({
          packageName: editor.packageName,
          uri: file.nativeUri || null,
          driveFileId: isDriveFile ? file.id : null,
          accessToken: isDriveFile ? accessToken : null,
          fileName: file.name,
          mimeType: file.mimeType || null,
        });
        updateShareProgress(1, true);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('EDITOR_NOT_INSTALLED') ||
          msg.includes('EDITOR_CANNOT_OPEN_FILE')
        ) {
          setPendingEditFile(file);
          setIsEditorPickerOpen(true);
          showPhotoActionNotice(
            t(
              `Aplikace ${editor.label} nemohla soubor otevřít — vyberte jiný editor.`,
              `${editor.label} could not open this file — choose another editor.`
            ),
            'error'
          );
        } else {
          showPhotoActionNotice(
            msg ||
              t(
                'Nepodařilo se otevřít fotografii v editoru.',
                'Failed to open photo in editor.'
              ),
            'error'
          );
        }
      } finally {
        stopShareProgressTracking();
        setPhotoActionBusy(null);
      }
    },
    [
      photoActionBusy,
      accessToken,
      showPhotoActionNotice,
      startShareProgressTracking,
      updateShareProgress,
      stopShareProgressTracking,
      t,
    ]
  );

  const getEditTargetFileForShot = useCallback(
    (shot: PhotoShotItem): DrivePhotoFile | null => {
      // Rule: if RAW exists (RAW-only or JPG+RAW pair), always share RAW; if only JPG, share JPG.
      const rawFile = shot.files.find((f) => f.isRaw) || null;
      if (rawFile) return rawFile;
      return shot.files.find((f) => !f.isRaw) || shot.primary || null;
    },
    []
  );

  const handleEditCurrentPhoto = useCallback(
    (forceChooseEditor = false) => {
      if (!displayedShot || photoActionBusy) return;
      const targetFile = getEditTargetFileForShot(displayedShot);
      if (!targetFile) return;

      const savedEditor = readPreferredPhotoEditor();
      setPreferredEditor(savedEditor);

      if (forceChooseEditor || !savedEditor) {
        setPendingEditFile(targetFile);
        setIsEditorPickerOpen(true);
        return;
      }
      void launchFileInEditor(targetFile, savedEditor);
    },
    [
      displayedShot,
      photoActionBusy,
      getEditTargetFileForShot,
      launchFileInEditor,
    ]
  );

  // Register hierarchical Android system back handler so system back NEVER closes the app
  useEffect(() => {
    if (!onRegisterBackHandler) return;
    const handler = (): boolean => {
      if (pendingWebShare) {
        setPendingWebShare(null);
        return true;
      }
      if (isEditorPickerOpen) {
        setIsEditorPickerOpen(false);
        setPendingEditFile(null);
        return true;
      }
      if (shareChooserShot) {
        setShareChooserShot(null);
        return true;
      }
      if (isDeleteFinishMenuOpen) {
        setIsDeleteFinishMenuOpen(false);
        return true;
      }
      if (isCalibrationOpen) {
        setIsCalibrationOpen(false);
        return true;
      }
      if (isDrawerOpen) {
        setIsDrawerOpen(false);
        return true;
      }
      if (isHistogramExpanded) {
        setIsHistogramExpanded(false);
        return true;
      }
      if (showExifPanel) {
        setShowExifPanel(false);
        return true;
      }
      if (isZoomed) {
        resetZoom();
        return true;
      }
      if (isPhotoFullscreen) {
        exitPhotoFullscreen();
        return true;
      }
      if (isEditingSeries) {
        setIsEditingSeries(false);
        return true;
      }
      if (isSeriesOpen) {
        handleCloseSeries();
        return true;
      }
      if (studioMode === 'gallery') {
        setStudioMode('detail');
        return true;
      }
      void flushPersistence();
      onBackToFolders();
      return true;
    };
    onRegisterBackHandler(handler);
    return () => {
      onRegisterBackHandler(null);
    };
  }, [
    onRegisterBackHandler,
    pendingWebShare,
    isEditorPickerOpen,
    shareChooserShot,
    isDeleteFinishMenuOpen,
    isCalibrationOpen,
    isDrawerOpen,
    isHistogramExpanded,
    showExifPanel,
    isZoomed,
    resetZoom,
    isPhotoFullscreen,
    exitPhotoFullscreen,
    isEditingSeries,
    isSeriesOpen,
    handleCloseSeries,
    studioMode,
    flushPersistence,
    onBackToFolders,
  ]);

  const renderActionControls = () => {
    if (!displayedShot) return null;
    const isSelected = displayedSelectState === 'selected';
    const isDimmed = displayedSelectState === 'dimmed';
    const isTrashed = displayedDeleteState === 'trash';
    const isSpared = displayedDeleteState === 'spared';
    const seriesCount = activeComparisonShots.length;
    const inOpenSeries = isSeriesOpen && seriesCount >= 1;

    return (
      <div className="shrink-0 w-full flex items-center justify-between md:grid md:grid-cols-[1fr_auto_1fr] gap-1.5 sm:gap-2 min-h-[44px]">
        {/* Left: Direct Click Equivalent of Swipe LEFT */}
        <div className="flex items-center justify-start shrink-0">
          <button
            type="button"
            onClick={() => handlePrimaryLeftAction('tap')}
            aria-label={
              isDeleteMode
                ? inOpenSeries
                  ? t(
                      'Označit tento snímek ze série ke smazání (swipe doleva)',
                      'Mark this series photo for deletion (swipe left)'
                    )
                  : isTrashed
                    ? t('Zrušit označení ke smazání', 'Remove from delete queue')
                    : t(
                        'Smazat tento snímek (swipe vlevo)',
                        'Delete this photo (swipe left)'
                      )
                : inOpenSeries
                  ? t(
                      'Vyřadit tento snímek z otevřené série (zmizí z porovnání, nesmaže se)',
                      'Drop this photo from the open series (removes from comparison, does not delete)'
                    )
                  : isDimmed
                    ? t('Zrušit zešednutí snímku', 'Clear skipped mark')
                    : t(
                        'Přeskočit snímek bez výběru (swipe vlevo)',
                        'Skip photo without picking (swipe left)'
                      )
            }
            title={
              isDeleteMode
                ? isTrashed
                  ? t('Zrušit označení ke smazání', 'Remove from delete queue')
                  : t(
                      'Smazat tento snímek (swipe vlevo)',
                      'Delete this photo (swipe left)'
                    )
                : inOpenSeries
                  ? t(
                      'Vyřadit z otevřené série — fotka zmizí z porovnání, nesmaže se (swipe vlevo)',
                      'Drop from open series — hides from comparison, does not delete (swipe left)'
                    )
                  : isDimmed
                    ? t('Zrušit zešednutí', 'Clear skip')
                    : t(
                        'Přeskočit bez výběru — fotka jen zešedne, nesmaže se (swipe vlevo)',
                        'Skip without picking — dims the photo without deleting (swipe left)'
                      )
            }
            className={`min-h-[44px] min-w-[44px] px-2.5 sm:px-3.5 inline-flex items-center justify-center gap-1.5 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
              isDeleteMode
                ? !inOpenSeries && isTrashed
                  ? 'border-rose-400 bg-rose-500 text-white hover:bg-rose-400'
                  : 'border-rose-500/50 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25 hover:text-rose-200'
                : !inOpenSeries && isDimmed
                  ? 'border-zinc-600 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                  : 'border-zinc-700/80 bg-[#141417] text-zinc-300 hover:border-zinc-600 hover:text-zinc-100 hover:bg-zinc-800/80'
            }`}
          >
            {isDeleteMode ? (
              <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <X className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span className="hidden sm:inline whitespace-nowrap">
              {isDeleteMode
                ? !inOpenSeries && isTrashed
                  ? t('Zrušit smazání', 'Undo delete')
                  : t('Smazat', 'Delete')
                : inOpenSeries
                  ? t('Vyřadit', 'Drop')
                  : isDimmed
                    ? t('Zrušit', 'Clear')
                    : t('Přeskočit', 'Skip')}
            </span>
          </button>
        </div>

        {/* Center: Step Prev + Undo + Zoom + EXIF + Share + Edit + Step Next */}
        <div className="flex items-center justify-center gap-1 sm:gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => stepShot(-1)}
            disabled={!canStepPrev}
            title={t('Předchozí snímek', 'Previous photo')}
            aria-label={t('Předchozí snímek', 'Previous photo')}
            className="hidden md:inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            title={t('Krok zpět', 'Undo')}
            aria-label={t('Krok zpět', 'Undo')}
            className="min-h-[44px] min-w-[38px] sm:min-w-[44px] inline-flex items-center justify-center rounded-xl border border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={togglePhotoFullscreen}
            title={
              isPhotoFullscreen
                ? t('Ukončit celou obrazovku', 'Exit fullscreen')
                : t('Celá obrazovka', 'Fullscreen')
            }
            aria-label={
              isPhotoFullscreen
                ? t('Ukončit celou obrazovku', 'Exit fullscreen')
                : t('Přepnout na celou obrazovku', 'Enter fullscreen')
            }
            aria-pressed={isPhotoFullscreen}
            className={`min-h-[44px] min-w-[38px] sm:min-w-[44px] inline-flex items-center justify-center rounded-xl border transition-colors cursor-pointer ${
              isPhotoFullscreen
                ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                : 'border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700'
            }`}
          >
            {isPhotoFullscreen ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              if (isHistogramExpanded) {
                setIsHistogramExpanded(false);
                setShowExifPanel(false);
              } else {
                setShowExifPanel((s) => !s);
              }
            }}
            title={t('Detaily snímku', 'Photo details')}
            aria-label={t('Zobrazit EXIF detaily', 'Show EXIF details')}
            aria-pressed={showExifPanel || isHistogramExpanded}
            className={`min-h-[44px] min-w-[38px] sm:min-w-[44px] inline-flex items-center justify-center rounded-xl border transition-colors cursor-pointer ${
              showExifPanel || isHistogramExpanded
                ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                : 'border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700'
            }`}
          >
            <Info className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleShareCurrentPhoto}
            disabled={photoActionBusy !== null}
            title={
              hasNativePhotoEditor
                ? t('Sdílet fotografii', 'Share photo')
                : t('Sdílet fotografii (JPG / RAW)', 'Share photo (JPG / RAW)')
            }
            aria-label={
              photoActionBusy === 'share'
                ? t(
                    `Připravuji sdílení (${Math.round(shareProgress * 100)} %)`,
                    `Preparing share (${Math.round(shareProgress * 100)}%)`
                  )
                : hasNativePhotoEditor
                  ? t('Sdílet fotografii', 'Share photo')
                  : t('Sdílet fotografii (JPG / RAW)', 'Share photo (JPG / RAW)')
            }
            className={`min-h-[44px] min-w-[38px] sm:min-w-[44px] inline-flex items-center justify-center rounded-xl border transition-colors ${
              photoActionBusy === 'share'
                ? 'border-amber-500/50 bg-amber-500/12 text-amber-400 cursor-wait'
                : 'border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700 cursor-pointer disabled:opacity-50'
            }`}
          >
            {photoActionBusy === 'share' ? (() => {
              const radius = 9;
              const circumference = 2 * Math.PI * radius;
              const clamped = Math.max(0.08, Math.min(1, shareProgress));
              const dashOffset = circumference * (1 - clamped);
              return (
                <svg
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(clamped * 100)}
                  viewBox="0 0 24 24"
                  className="w-[18px] h-[18px] shrink-0"
                >
                  <circle
                    cx="12"
                    cy="12"
                    r={radius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.6"
                    className="text-zinc-700/80"
                  />
                  <circle
                    cx="12"
                    cy="12"
                    r={radius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={dashOffset}
                    transform="rotate(-90 12 12)"
                    className="text-amber-400 transition-[stroke-dashoffset] duration-150 ease-out"
                  />
                </svg>
              );
            })() : (
              <Share2 className="w-4 h-4" />
            )}
          </button>

          {hasNativePhotoEditor && (
            <button
              type="button"
              onClick={() => {
                if (pencilLongPressTriggeredRef.current) {
                  pencilLongPressTriggeredRef.current = false;
                  return;
                }
                handleEditCurrentPhoto(false);
              }}
              onPointerDown={() => {
                if (photoActionBusy !== null) return;
                pencilLongPressTriggeredRef.current = false;
                if (pencilLongPressTimerRef.current !== null) {
                  window.clearTimeout(pencilLongPressTimerRef.current);
                }
                pencilLongPressTimerRef.current = window.setTimeout(() => {
                  pencilLongPressTriggeredRef.current = true;
                  pencilLongPressTimerRef.current = null;
                  handleEditCurrentPhoto(true);
                }, 520);
              }}
              onPointerUp={() => {
                if (pencilLongPressTimerRef.current !== null) {
                  window.clearTimeout(pencilLongPressTimerRef.current);
                  pencilLongPressTimerRef.current = null;
                }
              }}
              onPointerCancel={() => {
                if (pencilLongPressTimerRef.current !== null) {
                  window.clearTimeout(pencilLongPressTimerRef.current);
                  pencilLongPressTimerRef.current = null;
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (photoActionBusy !== null) return;
                handleEditCurrentPhoto(true);
              }}
              disabled={photoActionBusy !== null}
              title={
                preferredEditor
                  ? t(
                      `Upravit v ${preferredEditor.label} (podržením změnit editor)`,
                      `Edit in ${preferredEditor.label} (hold to change editor)`
                    )
                  : t(
                      'Upravit fotografii (vybrat výchozí editor)',
                      'Edit photo (choose default editor)'
                    )
              }
              aria-label={
                photoActionBusy === 'edit'
                  ? t(
                      `Připravuji úpravu (${Math.round(shareProgress * 100)} %)`,
                      `Preparing editor (${Math.round(shareProgress * 100)}%)`
                    )
                  : preferredEditor
                    ? t(
                        `Upravit v ${preferredEditor.label}`,
                        `Edit in ${preferredEditor.label}`
                      )
                    : t('Upravit fotografii', 'Edit photo')
              }
              className={`min-h-[44px] min-w-[38px] sm:min-w-[44px] inline-flex items-center justify-center rounded-xl border transition-colors ${
                photoActionBusy === 'edit'
                  ? 'border-amber-500/50 bg-amber-500/12 text-amber-400 cursor-wait'
                  : 'border-zinc-800 bg-[#141417] text-zinc-300 hover:text-amber-300 hover:border-amber-500/50 cursor-pointer disabled:opacity-50'
              }`}
            >
              {photoActionBusy === 'edit' ? (() => {
                const radius = 9;
                const circumference = 2 * Math.PI * radius;
                const clamped = Math.max(0.08, Math.min(1, shareProgress));
                const dashOffset = circumference * (1 - clamped);
                return (
                  <svg
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(clamped * 100)}
                    viewBox="0 0 24 24"
                    className="w-[18px] h-[18px] shrink-0"
                  >
                    <circle
                      cx="12"
                      cy="12"
                      r={radius}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.6"
                      className="text-zinc-700/80"
                    />
                    <circle
                      cx="12"
                      cy="12"
                      r={radius}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.6"
                      strokeLinecap="round"
                      strokeDasharray={circumference}
                      strokeDashoffset={dashOffset}
                      transform="rotate(-90 12 12)"
                      className="text-amber-400 transition-[stroke-dashoffset] duration-150 ease-out"
                    />
                  </svg>
                );
              })() : (
                <Pencil className="w-4 h-4" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => stepShot(1)}
            disabled={!canStepNext}
            title={t('Další snímek', 'Next photo')}
            aria-label={t('Další snímek', 'Next photo')}
            className="hidden md:inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {/* Right: Direct Click Equivalent of Swipe RIGHT */}
        <div className="flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={() => handlePrimaryRightAction('tap')}
            aria-label={
              isDeleteMode
                ? inOpenSeries && seriesCount >= 2
                  ? openSeriesPinnedCount > 0
                    ? t(
                        `Nemazat ${openSeriesSwipeFinalCount} označených snímků (připnuté + aktuální) a ostatní v této sérii označit ke smazání`,
                        `Keep ${openSeriesSwipeFinalCount} photos (pinned + current) and mark the rest of this series for deletion`
                      )
                    : t(
                        `Nemazat tento 1 snímek a ostatních ${seriesCount - 1} v této sérii označit ke smazání`,
                        `Keep this 1 photo and mark the other ${seriesCount - 1} in this series for deletion`
                      )
                  : t(
                      'Nemazat tento snímek (neznamená vybrání do Liked)',
                      'Keep this photo (does not add it to Liked)'
                    )
                : inOpenSeries && seriesCount >= 2
                  ? openSeriesPinnedCount > 0
                    ? t(
                        `Vybrat ${openSeriesSwipeFinalCount} snímků ★ (připnuté + aktuální; ostatní v sérii jen zešednou)`,
                        `Pick ${openSeriesSwipeFinalCount} photos ★ (pinned + current; others in series dim)`
                      )
                    : t(
                        'Vybrat tento snímek ★ (ostatní v sérii jen zešednou, nesmažou se)',
                        'Pick this photo ★ (others in series dim without deleting)'
                      )
                  : isSelected
                    ? t('Odebrat z výběru', 'Remove from picks')
                    : t(
                        'Vybrat snímek do Liked (swipe vpravo)',
                        'Pick photo for Liked (swipe right)'
                      )
            }
            title={
              isDeleteMode
                ? inOpenSeries && seriesCount >= 2
                  ? openSeriesPinnedCount > 0
                    ? t(
                        `Nemazat ${openSeriesSwipeFinalCount} fotek (připnuté + aktuální) — ostatní v sérii se označí ke smazání`,
                        `Keep ${openSeriesSwipeFinalCount} photos (pinned + current) — marks others in series for deletion`
                      )
                    : t(
                        `Nemazat tuto fotku — ostatních ${seriesCount - 1} v této sérii se označí ke smazání`,
                        `Keep this photo — marks the other ${seriesCount - 1} in this series for deletion`
                      )
                  : t(
                      'Nemazat tuto fotku (nepřidává ji do výběru Liked)',
                      'Keep this photo (does not add it to Liked)'
                    )
                : inOpenSeries && seriesCount >= 2
                  ? openSeriesPinnedCount > 0
                    ? t(
                        `Vybrat ${openSeriesSwipeFinalCount} fotek ★ (připnuté + aktuální) — ostatní v sérii zešednou`,
                        `Pick ${openSeriesSwipeFinalCount} photos ★ (pinned + current) — dims others in series`
                      )
                    : t(
                        'Vybrat tuto fotku ★ — ostatní v sérii jen zešednou, nesmažou se',
                        'Pick this photo ★ — dims others in the series without deleting'
                      )
                  : t(
                      'Vybrat do Liked (swipe vpravo)',
                      'Pick for Liked (swipe right)'
                    )
            }
            className={`min-h-[44px] min-w-[44px] px-2.5 sm:px-3.5 inline-flex items-center justify-center gap-1.5 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
              inOpenSeries && seriesCount >= 2 && openSeriesPinnedCount > 0
                ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30 hover:text-emerald-100'
                : isDeleteMode
                  ? !inOpenSeries && isSpared
                    ? 'border-zinc-500 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                    : 'border-zinc-700 bg-[#141417] text-zinc-200 hover:border-zinc-500 hover:bg-zinc-800/90 hover:text-white'
                  : !inOpenSeries && isSelected
                    ? 'border-amber-400 bg-amber-500 text-zinc-950 hover:bg-amber-400'
                    : 'border-amber-500/50 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 hover:text-amber-200'
            }`}
          >
            {isDeleteMode ? (
              <>
                {inOpenSeries && seriesCount >= 2 && (
                  <span className="font-mono text-[11px] font-bold leading-none tabular-nums">
                    {openSeriesSwipeFinalCount}
                  </span>
                )}
                <Check className="w-4 h-4 stroke-[2.5] shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline whitespace-nowrap">
                  {inOpenSeries && seriesCount >= 2
                    ? t(
                        `Nemazat ${openSeriesSwipeFinalCount}`,
                        `Keep ${openSeriesSwipeFinalCount}`
                      )
                    : t('Nemazat', 'Keep')}
                </span>
              </>
            ) : (
              <>
                {inOpenSeries && seriesCount >= 2 && openSeriesPinnedCount > 0 && (
                  <span className="font-mono text-[11px] font-bold leading-none tabular-nums">
                    {openSeriesSwipeFinalCount}
                  </span>
                )}
                <Star
                  className={`w-4 h-4 shrink-0 ${
                    inOpenSeries && seriesCount >= 2 && openSeriesPinnedCount > 0
                      ? 'fill-emerald-300/40'
                      : !inOpenSeries && isSelected
                        ? 'fill-zinc-950'
                        : 'fill-amber-400/30'
                  }`}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline whitespace-nowrap">
                  {inOpenSeries && seriesCount >= 2
                    ? t(
                        `Vybrat ${openSeriesSwipeFinalCount}`,
                        `Pick ${openSeriesSwipeFinalCount}`
                      )
                    : isSelected
                      ? t('Vybráno', 'Picked')
                      : t('Vybrat', 'Pick')}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    );
  };

  return (
    <section
      className={`h-full w-full flex flex-col min-h-0 overflow-hidden overscroll-none ${
        isPhotoFullscreen
          ? 'bg-black px-0 pt-0 pb-0 gap-0'
          : 'max-w-7xl mx-auto pl-[calc(var(--selectra-safe-left)+0.75rem)] pr-[calc(var(--selectra-safe-right)+0.75rem)] sm:pl-[calc(var(--selectra-safe-left)+1.25rem)] sm:pr-[calc(var(--selectra-safe-right)+1.25rem)] pt-[calc(var(--selectra-safe-top)+0.5rem)] pb-[calc(var(--selectra-safe-bottom)+0.5rem)] gap-1.5 sm:gap-2'
      }`}
    >
      {/* Compact Modular Studio Top Bar (hidden in fullscreen mode) */}
      {!isPhotoFullscreen && (
      <div className="shrink-0 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-1.5 lg:gap-2 pb-1.5 sm:pb-2 border-b border-zinc-800/80">
        {/* Tier 1: Back + Generous Folder Name & Counter + Mobile Primary Export/Filters */}
        <div className="flex items-center justify-between gap-2 min-w-0 lg:flex-1">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => {
                void flushPersistence();
                onBackToFolders();
              }}
              aria-label={t('Zpět na seznam složek', 'Back to folders')}
              className="inline-flex items-center gap-1.5 min-h-[38px] min-w-[38px] lg:min-h-[40px] justify-center px-2 sm:px-3 py-1.5 rounded-lg border border-zinc-800 bg-[#141417] text-xs font-medium text-zinc-300 hover:text-white hover:border-zinc-700 transition-colors shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden lg:inline">{t('Složky', 'Folders')}</span>
            </button>

            <div className="min-w-0 flex-1">
              <h1 className="font-display text-sm sm:text-base font-semibold text-zinc-100 truncate">
                {folder.name}
              </h1>
              <div className="flex items-center gap-1.5 font-mono text-[11px] sm:text-xs text-zinc-400 tabular-nums truncate">
                {isDeleteMode ? (
                  <span className="text-rose-300 font-medium whitespace-nowrap">
                    {t('Smazat', 'Delete')}{' '}
                    {formatNumber(trashShotsList.length)}
                  </span>
                ) : (
                  <span className="text-amber-300 font-medium whitespace-nowrap">
                    ★ {formatNumber(pickedShotsList.length)}
                  </span>
                )}
                <span className="whitespace-nowrap">
                  / {formatNumber(allOrderedShots.length)}
                </span>
                {syncStatus === 'saving' && (
                  <span
                    className="inline-flex items-center text-amber-300 shrink-0"
                    title={t('Ukládám…', 'Saving…')}
                    aria-label={t('Ukládám…', 'Saving…')}
                  >
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  </span>
                )}
                {syncStatus === 'saved' && (
                  <span
                    className="inline-flex items-center text-emerald-400/90 shrink-0"
                    title={
                      isLocalSource
                        ? t('Uloženo lokálně', 'Saved locally')
                        : t('Uloženo v cloudu', 'Saved to cloud')
                    }
                    aria-label={
                      isLocalSource
                        ? t('Uloženo lokálně', 'Saved locally')
                        : t('Uloženo v cloudu', 'Saved to cloud')
                    }
                  >
                    {isLocalSource ? (
                      <HardDrive className="w-3.5 h-3.5" />
                    ) : (
                      <Cloud className="w-3.5 h-3.5" />
                    )}
                  </span>
                )}
                {syncStatus === 'error' && (
                  <span
                    className="inline-flex items-center text-rose-400 shrink-0"
                    title={t('Čeká na synchronizaci', 'Pending sync')}
                    aria-label={t('Čeká na synchronizaci', 'Pending sync')}
                  >
                    <CloudOff className="w-3.5 h-3.5" />
                  </span>
                )}
                {isLoadingMore && (
                  <span className="text-amber-400">
                    ·{' '}
                    <span className="hidden sm:inline">
                      {t('Načteno ', 'Loaded ')}
                    </span>
                    {formatNumber(activePhotos.length)}…
                  </span>
                )}
                {loadMoreError && (
                  <button
                    type="button"
                    onClick={onRetryLoadMore}
                    className="inline-flex items-center gap-1 text-rose-400 hover:text-rose-300 underline cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    {t('Obnovit', 'Retry')}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Mobile/Tablet Primary Quick Controls (Filters + Finish CTA) */}
          <div className="flex lg:hidden items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setIsDrawerOpen(true)}
              aria-expanded={isDrawerOpen}
              aria-label={t(
                'Otevřít filtry, nastavení a vybrané snímky',
                'Open filters, settings, and selected photos'
              )}
              className={`min-h-[38px] min-w-[38px] inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                formatFilter !== 'all' ||
                statusFilter !== 'all' ||
                (isDeleteMode
                  ? trashShotsList.length > 0
                  : pickedShotsList.length > 0)
                  ? 'border-zinc-700 bg-zinc-800/80 text-zinc-100'
                  : 'border-zinc-800 bg-[#141417] text-zinc-300'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{t('Nastavení', 'Settings')}</span>
            </button>

            {isDeleteMode ? (
              <button
                type="button"
                disabled={
                  trashFiles.length === 0 && reviewedKeptFiles.length === 0
                }
                onClick={() => setIsDeleteFinishMenuOpen(true)}
                aria-haspopup="menu"
                aria-expanded={isDeleteFinishMenuOpen}
                className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold hover:bg-amber-400 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed tabular-nums"
              >
                <FolderCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t('Dokončit', 'Finish')}</span>
                <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-80" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                disabled={pickedFiles.length === 0}
                onClick={() =>
                  onRequestFinishSelection(
                    pickedFiles,
                    pickedShotsList.length,
                    thumbnailUrlLookup
                  )
                }
                className="min-h-[38px] inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed tabular-nums"
              >
                <FolderCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Liked</span>
                <span>({formatNumber(pickedShotsList.length)})</span>
              </button>
            )}
          </div>
        </div>

        {/* Tier 2 on Mobile/Tablet (scroll-safe horizontal strip) / Right Unified Row on Desktop */}
        <div className="flex items-center lg:justify-end gap-1.5 sm:gap-2 w-full lg:w-auto min-w-0 overflow-x-auto no-scrollbar">
          {/* Mode indicator (interactive Výběr | Mazání toggle for gallery-shared sessions) */}
          {onSwitchWorkflowMode ? (
            <div
              className="flex items-center p-0.5 rounded-lg border border-zinc-800 bg-[#09090B] shrink-0"
              role="group"
              aria-label={t('Režim práce', 'Workflow mode')}
            >
              <button
                type="button"
                onClick={() => {
                  if (workflowMode !== 'select') {
                    void flushPersistence();
                    onSwitchWorkflowMode('select');
                  }
                }}
                className={`min-h-[30px] lg:min-h-[36px] inline-flex items-center gap-1 px-2 py-0.5 lg:py-1 text-[11px] sm:text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  !isDeleteMode
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Star
                  className={`w-3.5 h-3.5 shrink-0 ${
                    !isDeleteMode ? 'fill-amber-400/35' : ''
                  }`}
                  aria-hidden="true"
                />
                <span>{t('Výběr', 'Select')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (workflowMode !== 'delete') {
                    void flushPersistence();
                    onSwitchWorkflowMode('delete');
                  }
                }}
                className={`min-h-[30px] lg:min-h-[36px] inline-flex items-center gap-1 px-2 py-0.5 lg:py-1 text-[11px] sm:text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isDeleteMode
                    ? 'bg-rose-500/15 text-rose-300'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t('Mazání', 'Delete')}</span>
              </button>
            </div>
          ) : (
            <span
              title={
                isDeleteMode
                  ? t('Režim mazání', 'Delete mode')
                  : t('Režim výběru', 'Select mode')
              }
              aria-label={
                isDeleteMode
                  ? t('Režim mazání', 'Delete mode')
                  : t('Režim výběru', 'Select mode')
              }
              className={`inline-flex items-center justify-center px-1 shrink-0 select-none ${
                isDeleteMode ? 'text-rose-400' : 'text-amber-400'
              }`}
            >
              {isDeleteMode ? (
                <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              ) : (
                <Star
                  className="w-4 h-4 fill-amber-400/35 shrink-0"
                  aria-hidden="true"
                />
              )}
            </span>
          )}

          {/* Detail vs Full Gallery View Segmented Switcher */}
          {allOrderedShots.length > 0 && (
            <div
              className="flex items-center p-0.5 rounded-lg border border-zinc-800 bg-[#09090B] shrink-0"
              role="group"
              aria-label={t('Režim zobrazení studia', 'Studio view mode')}
            >
              <button
                type="button"
                onClick={() => handleSwitchStudioMode('detail')}
                title={t(
                  'Detailní porovnání a lišta',
                  'Detail view and filmstrip'
                )}
                className={`min-h-[30px] lg:min-h-[36px] inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 lg:py-1 text-[11px] sm:text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  studioMode === 'detail'
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Detail</span>
              </button>
              <button
                type="button"
                onClick={() => handleSwitchStudioMode('gallery')}
                title={t(
                  'Celá galerie složky s úrovněmi přiblížení',
                  'Full folder gallery with zoom presets'
                )}
                className={`min-h-[30px] lg:min-h-[36px] inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 lg:py-1 text-[11px] sm:text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  studioMode === 'gallery'
                    ? 'bg-amber-500 text-zinc-950 font-semibold'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t('Galerie', 'Gallery')}</span>
              </button>
            </div>
          )}

          {/* Quick Inline Filter Bar Toggle (RAW vs JPG + Selection/Delete Status) */}
          {activePhotos.length > 0 && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic('selection', hapticSettingsRef.current);
                setIsQuickFilterBarOpen((v) => !v);
              }}
              aria-expanded={isQuickFilterBarOpen}
              aria-label={t(
                'Filtrovat podle typu souboru (RAW/JPG) nebo stavu výběru',
                'Filter by file type (RAW/JPG) or selection state'
              )}
              className={`min-h-[32px] lg:min-h-[38px] inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] sm:text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                formatFilter !== 'all' || statusFilter !== 'all'
                  ? 'border-amber-500/70 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                  : isQuickFilterBarOpen
                    ? 'border-zinc-600 bg-zinc-800 text-zinc-100'
                    : 'border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700'
              }`}
            >
              <ListFilter className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{t('Filtr', 'Filter')}</span>
              {(formatFilter !== 'all' || statusFilter !== 'all') && (
                <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500 text-zinc-950 leading-none">
                  {(formatFilter !== 'all' ? 1 : 0) +
                    (statusFilter !== 'all' ? 1 : 0)}
                </span>
              )}
            </button>
          )}

          <div className="flex items-center gap-1 shrink-0">
            {activeComparisonShots.length > 0 &&
            (!isSeriesOpen || studioMode === 'gallery') ? (
              <button
                type="button"
                onClick={handleOpenSeries}
                className="min-h-[32px] lg:min-h-[38px] inline-flex items-center gap-1.5 px-2 sm:px-3 py-1 text-[11px] sm:text-xs font-medium rounded-lg border border-amber-500/60 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums"
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {t('Otevřít', 'Open')} ({activeComparisonShots.length})
                </span>
              </button>
            ) : !autoSeriesEnabled &&
              !isSeriesOpen &&
              studioMode === 'detail' &&
              underlyingBurstGroup &&
              underlyingBurstGroup.shots.length >= 2 ? (
              <button
                type="button"
                onClick={handleRevealSinglePhotoSeries}
                title={t(
                  'Okamžitě ukáže již nalezenou sérii pouze u této fotky',
                  'Instantly reveal the detected series for this photo only'
                )}
                className="min-h-[32px] lg:min-h-[38px] inline-flex items-center gap-1.5 px-2 sm:px-3 py-1 text-[11px] sm:text-xs font-medium rounded-lg border border-amber-500/60 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums"
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {t('Zobrazit sérii', 'Show series')} (
                  {underlyingBurstGroup.shots.length})
                </span>
              </button>
            ) : null}

            {(isSeriesOpen || activeSeriesShotIds.size > 0) && (
              <button
                type="button"
                onClick={handleCloseSeries}
                title={t(
                  'Ukončit nebo zrušit výběr',
                  'Exit or cancel selection'
                )}
                className={`min-h-[32px] lg:min-h-[38px] inline-flex items-center gap-1 px-2 sm:px-3 py-1 text-[11px] sm:text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                  isSeriesOpen && studioMode === 'detail'
                    ? 'border-amber-400 bg-amber-500 text-zinc-950 font-semibold hover:bg-amber-400'
                    : 'border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700'
                }`}
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {isSeriesOpen
                    ? t('Ukončit', 'Exit')
                    : t('Zrušit', 'Cancel')}
                </span>
                {isSeriesOpen && studioMode === 'detail' && (
                  <span>({activeComparisonShots.length})</span>
                )}
              </button>
            )}
          </div>

          {/* Desktop Filters & Finish CTA */}
          <div className="hidden lg:flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsDrawerOpen(true)}
              aria-expanded={isDrawerOpen}
              aria-label={t(
                'Otevřít filtry, nastavení a vybrané snímky',
                'Open filters, settings, and selected photos'
              )}
              className={`min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer tabular-nums ${
                formatFilter !== 'all' ||
                statusFilter !== 'all' ||
                (isDeleteMode
                  ? trashShotsList.length > 0
                  : pickedShotsList.length > 0)
                  ? 'border-zinc-700 bg-zinc-800/80 text-zinc-100 hover:border-zinc-600'
                  : 'border-zinc-800 bg-[#141417] text-zinc-300 hover:text-white hover:border-zinc-700'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('Nastavení', 'Settings')}</span>
            </button>

            {isDeleteMode ? (
              <button
                type="button"
                disabled={
                  trashFiles.length === 0 && reviewedKeptFiles.length === 0
                }
                onClick={() => setIsDeleteFinishMenuOpen(true)}
                aria-haspopup="menu"
                aria-expanded={isDeleteFinishMenuOpen}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold hover:bg-amber-400 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed tabular-nums"
              >
                <FolderCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t('Dokončit', 'Finish')}</span>
                <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-80" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                disabled={pickedFiles.length === 0}
                onClick={() =>
                  onRequestFinishSelection(
                    pickedFiles,
                    pickedShotsList.length,
                    thumbnailUrlLookup
                  )
                }
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed tabular-nums"
              >
                <FolderCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t('Dokončit výběr', 'Finish selection')}</span>
                <span>({formatNumber(pickedShotsList.length)})</span>
              </button>
            )}
          </div>
        </div>
      </div>
      )}

      {/* Quick Inline Filter Bar (open) OR Slim Active Filter Strip (when closed with active filter) */}
      {!isPhotoFullscreen &&
        activePhotos.length > 0 &&
        (isQuickFilterBarOpen ? (
          <div className="shrink-0 rounded-xl border border-zinc-800 bg-[#121216] px-2.5 sm:px-3.5 py-2 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2">
            {/* Group 1: File Type (RAW vs JPG) */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 min-w-0">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 shrink-0">
                {t('Typ souboru', 'File type')}
              </span>
              <div
                className="flex flex-wrap items-center gap-1"
                role="group"
                aria-label={t('Filtr typu souboru', 'File type filter')}
              >
                {(
                  [
                    {
                      id: 'all' as FormatFilter,
                      label: t('Vše', 'All'),
                      count: filterCounts.all,
                    },
                    {
                      id: 'raw' as FormatFilter,
                      label: 'RAW',
                      count: filterCounts.raw,
                    },
                    {
                      id: 'standard' as FormatFilter,
                      label: 'JPG',
                      count: filterCounts.standard,
                    },
                  ] as const
                ).map((opt) => {
                  const active = formatFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleChangeFormatFilter(opt.id)}
                      aria-pressed={active}
                      className={`min-h-[34px] px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer tabular-nums whitespace-nowrap ${
                        active
                          ? 'border-amber-500/70 bg-amber-500/18 text-amber-200 font-semibold'
                          : 'border-zinc-800 bg-[#09090B] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100'
                      }`}
                    >
                      {opt.label}{' '}
                      <span className="font-mono text-[11px] opacity-80">
                        ({formatNumber(opt.count)})
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Group 2: Selection / Delete State */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 min-w-0">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 shrink-0">
                {isDeleteMode
                  ? t('Stav mazání', 'Delete state')
                  : t('Stav výběru', 'Selection state')}
              </span>
              <div
                className="flex flex-wrap items-center gap-1"
                role="group"
                aria-label={
                  isDeleteMode
                    ? t('Filtr stavu mazání', 'Delete state filter')
                    : t('Filtr stavu výběru', 'Selection state filter')
                }
              >
                {(isDeleteMode
                  ? ([
                      {
                        id: 'all' as StatusFilter,
                        label: t('Vše', 'All'),
                        count: statusFilterCounts.all,
                        tone: 'neutral',
                      },
                      {
                        id: 'unrated' as StatusFilter,
                        label: t('Nehodnocené', 'Unrated'),
                        count: statusFilterCounts.unrated,
                        tone: 'neutral',
                      },
                      {
                        id: 'spared' as StatusFilter,
                        label: t('Nemazat', 'Kept'),
                        count: statusFilterCounts.spared,
                        tone: 'emerald',
                      },
                      {
                        id: 'trash' as StatusFilter,
                        label: t('Ke smazání', 'To delete'),
                        count: statusFilterCounts.trash,
                        tone: 'rose',
                      },
                    ] as const)
                  : ([
                      {
                        id: 'all' as StatusFilter,
                        label: t('Vše', 'All'),
                        count: statusFilterCounts.all,
                        tone: 'neutral',
                      },
                      {
                        id: 'unrated' as StatusFilter,
                        label: t('Nehodnocené', 'Unrated'),
                        count: statusFilterCounts.unrated,
                        tone: 'neutral',
                      },
                      {
                        id: 'selected' as StatusFilter,
                        label: t('Vybrané ★', 'Picked ★'),
                        count: statusFilterCounts.selected,
                        tone: 'amber',
                      },
                      {
                        id: 'dimmed' as StatusFilter,
                        label: t('Přeskočené', 'Skipped'),
                        count: statusFilterCounts.dimmed,
                        tone: 'neutral',
                      },
                    ] as const)
                ).map((opt) => {
                  const active = statusFilter === opt.id;
                  const activeClass =
                    opt.tone === 'amber'
                      ? 'border-amber-500/70 bg-amber-500/18 text-amber-200 font-semibold'
                      : opt.tone === 'rose'
                        ? 'border-rose-500/70 bg-rose-500/18 text-rose-200 font-semibold'
                        : opt.tone === 'emerald'
                          ? 'border-emerald-500/70 bg-emerald-500/18 text-emerald-200 font-semibold'
                          : 'border-zinc-500 bg-zinc-800 text-zinc-100 font-semibold';
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleChangeStatusFilter(opt.id)}
                      aria-pressed={active}
                      className={`min-h-[34px] px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer tabular-nums whitespace-nowrap ${
                        active
                          ? activeClass
                          : 'border-zinc-800 bg-[#09090B] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100'
                      }`}
                    >
                      {opt.label}{' '}
                      <span className="font-mono text-[11px] opacity-80">
                        ({formatNumber(opt.count)})
                      </span>
                    </button>
                  );
                })}

                {(formatFilter !== 'all' || statusFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={handleResetAllFilters}
                    className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-zinc-700/80 bg-zinc-900 text-xs font-medium text-zinc-300 hover:text-white hover:border-zinc-500 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{t('Zrušit', 'Clear')}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : formatFilter !== 'all' || statusFilter !== 'all' ? (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/[0.08] px-3 py-1.5 text-xs">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0 text-amber-100 tabular-nums">
              <ListFilter
                className="w-3.5 h-3.5 text-amber-400 shrink-0"
                aria-hidden="true"
              />
              <span className="font-medium">
                {t('Aktivní filtr:', 'Active filter:')}
              </span>
              {formatFilter !== 'all' && (
                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 font-mono text-[11px] text-amber-200">
                  {formatFilter === 'raw' ? 'RAW' : 'JPG'}
                </span>
              )}
              {statusFilter !== 'all' && (
                <span className="px-1.5 py-0.5 rounded bg-zinc-900/90 border border-zinc-700 text-[11px] text-zinc-100">
                  {statusFilter === 'unrated'
                    ? t('Nehodnocené', 'Unrated')
                    : statusFilter === 'selected'
                      ? t('Vybrané ★', 'Picked ★')
                      : statusFilter === 'dimmed'
                        ? t('Přeskočené', 'Skipped')
                        : statusFilter === 'spared'
                          ? t('Nemazat', 'Kept')
                          : t('Ke smazání', 'To delete')}
                </span>
              )}
              <span className="font-mono text-[11px] text-zinc-300">
                ({formatNumber(filteredOrderedShots.length)} /{' '}
                {formatNumber(allOrderedShots.length)})
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setIsQuickFilterBarOpen(true)}
                className="min-h-[28px] px-2 py-0.5 rounded-md border border-amber-500/40 bg-black/30 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20 transition-colors cursor-pointer"
              >
                {t('Upravit', 'Edit')}
              </button>
              <button
                type="button"
                onClick={handleResetAllFilters}
                className="min-h-[28px] inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-zinc-700 bg-zinc-900/80 text-[11px] font-medium text-zinc-200 hover:text-white hover:border-zinc-500 transition-colors cursor-pointer"
              >
                <X className="w-3 h-3" aria-hidden="true" />
                <span>{t('Zrušit', 'Clear')}</span>
              </button>
            </div>
          </div>
        ) : null)}

      {/* Feedback Banner after successful Liked export */}
      {!isPhotoFullscreen && lastActionSummary && (
        <div className="shrink-0 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1.5 text-xs text-emerald-200">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="break-words sm:truncate">{lastActionSummary}</span>
        </div>
      )}

      {/* End-of-Folder Completion Banner (all photos reviewed -> delete or export kept photos to Google Photos) */}
      {!isPhotoFullscreen &&
        !isLoadingMore &&
        isDecisionsLoaded &&
        ratingsHydrated &&
        allOrderedShots.length > 0 &&
        !dismissedEndBanner &&
        ((isDeleteMode && unratedDeleteCount === 0) ||
          (!isDeleteMode &&
            unratedSelectCount === 0 &&
            pickedFiles.length > 0)) && (
          <div className="shrink-0 rounded-xl border border-sky-500/40 bg-gradient-to-r from-sky-500/12 via-[#141418] to-emerald-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-zinc-100 truncate">
                  {t(
                    'Celá složka je projitá!',
                    'All photos in this folder reviewed!'
                  )}
                </p>
                <p className="text-[11px] text-zinc-400 truncate tabular-nums">
                  {isDeleteMode
                    ? t(
                        `Nesmazáno ${formatNumber(keptShotCount)} · ke smazání ${formatNumber(trashShotsList.length)}`,
                        `Kept ${formatNumber(keptShotCount)} · to delete ${formatNumber(trashShotsList.length)}`
                      )
                    : t(
                        `Vybráno ${formatNumber(pickedShotsList.length)} ★ z ${formatNumber(allOrderedShots.length)} snímků`,
                        `Picked ${formatNumber(pickedShotsList.length)} ★ of ${formatNumber(allOrderedShots.length)} shots`
                      )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isDeleteMode && trashFiles.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    onRequestFinishTrash(
                      trashFiles,
                      trashShotsList.length,
                      thumbnailUrlLookup
                    )
                  }
                  className="min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-500 text-white text-xs font-semibold hover:bg-rose-400 transition-colors cursor-pointer tabular-nums"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {t('Smazat', 'Delete')} ({formatNumber(trashShotsList.length)})
                  </span>
                </button>
              )}

              {((isDeleteMode && keptFiles.length > 0) ||
                (!isDeleteMode && pickedFiles.length > 0)) && (
                <button
                  type="button"
                  onClick={() =>
                    isDeleteMode
                      ? onRequestFinishSelection(
                          keptFiles,
                          keptShotCount,
                          thumbnailUrlLookup,
                          {
                            initialDestinationMode: 'google-photos',
                            selectionKind: 'kept',
                          }
                        )
                      : onRequestFinishSelection(
                          pickedFiles,
                          pickedShotsList.length,
                          thumbnailUrlLookup,
                          {
                            initialDestinationMode: 'google-photos',
                            selectionKind: 'picked',
                          }
                        )
                  }
                  className="min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-500 text-zinc-950 text-xs font-semibold hover:bg-sky-400 transition-colors cursor-pointer tabular-nums"
                >
                  <CloudUpload className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {isDeleteMode
                      ? t(
                          `Google Fotky (${formatNumber(keptShotCount)})`,
                          `Google Photos (${formatNumber(keptShotCount)})`
                        )
                      : t(
                          `Google Fotky (${formatNumber(pickedShotsList.length)})`,
                          `Google Photos (${formatNumber(pickedShotsList.length)})`
                        )}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setDismissedEndBanner(true)}
                aria-label={t('Skrýt lištu', 'Dismiss banner')}
                className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

      {/* Main Scroll-Locked Studio Canvas + Continuous Bottom Filmstrip / Full Gallery */}
      <div
        ref={studioCanvasRef}
        className="relative flex-1 min-h-0 flex flex-col overflow-hidden"
      >
        {!isDecisionsLoaded || !ratingsHydrated ? (
          <div className="flex-1 flex items-center justify-center p-4">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#141417] p-8 sm:p-10 text-center space-y-3">
              <div className="mx-auto h-8 w-8 rounded-full border-2 border-zinc-700 border-t-amber-400 animate-spin" />
              <p className="text-sm text-zinc-300">
                {t(
                  'Načítám uloženou pozici a výběr fotografií…',
                  'Loading saved position and photo selection…'
                )}
              </p>
            </div>
          </div>
        ) : activePhotos.length === 0 ? (
          <div className="flex-1 min-h-0 w-full flex items-center justify-center overflow-y-auto p-2">
            <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-[#141417] p-8 sm:p-10 text-center space-y-4">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-zinc-800 text-zinc-400">
                <FolderOpen className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h2 className="font-display text-lg font-semibold text-zinc-100">
                  {t(
                    'Složka neobsahuje žádné podporované fotografie',
                    'No supported photos in this folder'
                  )}
                </h2>
                <p className="text-sm text-zinc-400 max-w-md mx-auto">
                  {t(
                    'V této složce nebyly nalezeny obrázky ani RAW soubory (CR3, CR2, NEF, ARW, DNG, JPG, PNG, HEIC). Videa se záměrně přeskakují.',
                    'No images or RAW files (CR3, CR2, NEF, ARW, DNG, JPG, PNG, HEIC) were found in this folder. Videos are intentionally skipped.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={onBackToFolders}
                className="min-h-[44px] px-5 py-2 rounded-lg bg-zinc-100 text-zinc-950 text-sm font-semibold hover:bg-white transition-colors cursor-pointer"
              >
                {t('Vybrat jinou složku', 'Choose another folder')}
              </button>
            </div>
          </div>
        ) : pendingResumeTarget ? (
          <div className="flex-1 min-h-0 w-full flex items-center justify-center p-4">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#141417] p-6 sm:p-8 text-center space-y-4 shadow-2xl">
              <div className="mx-auto h-9 w-9 rounded-full border-2 border-zinc-700 border-t-amber-400 animate-spin" />
              <div className="space-y-1.5">
                <h2 className="font-display text-base sm:text-lg font-semibold text-zinc-100">
                  {matchedResumeShot
                    ? t(
                        'Načítám fotku, kde jste skončil…',
                        'Loading where you left off…'
                      )
                    : t(
                        'Hledám fotku, kde jste skončil…',
                        'Finding where you left off…'
                      )}
                </h2>
                {(pendingResumeTarget.fileName ||
                  matchedResumeShot?.primary.name) && (
                  <p className="font-mono text-xs text-amber-300 truncate px-2">
                    {matchedResumeShot?.primary.name ||
                      pendingResumeTarget.fileName}
                  </p>
                )}
                <p className="text-xs text-zinc-400 tabular-nums">
                  {matchedResumeShot
                    ? matchedResumeShot.primary.isRaw
                      ? t(
                          'Připravuji náhled RAW snímku před zobrazením…',
                          'Preparing RAW preview before display…'
                        )
                      : t(
                          'Čekám na dokončení načtení správné fotky…',
                          'Waiting for the photo to finish loading…'
                        )
                    : loadMoreError
                      ? loadMoreError
                      : t(
                          `Načteno ${formatNumber(activePhotos.length)} snímků ze složky…`,
                          `Loaded ${formatNumber(activePhotos.length)} photos from folder…`
                        )}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {loadMoreError && (
                  <button
                    type="button"
                    onClick={onRetryLoadMore}
                    className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold hover:bg-amber-400 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {t('Zkusit načíst znovu', 'Try loading again')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSkipResume}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 text-xs font-medium text-zinc-300 hover:text-white hover:border-zinc-600 transition-colors cursor-pointer"
                >
                  {t('Začít od první fotky', 'Start from first photo')}
                </button>
              </div>
            </div>
          </div>
        ) : filteredOrderedShots.length === 0 || !displayedShot || !displayedPhoto ? (
          <div className="flex-1 min-h-0 w-full flex items-center justify-center overflow-y-auto p-2">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#141417] p-6 sm:p-8 text-center space-y-4">
              <ListFilter
                className="w-8 h-8 text-zinc-500 mx-auto"
                aria-hidden="true"
              />
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-zinc-200">
                  {t(
                    'Žádné fotografie neodpovídají aktivnímu filtru.',
                    'No photos match the active filter.'
                  )}
                </p>
                <p className="text-xs text-zinc-400">
                  {[
                    formatFilter === 'raw'
                      ? t('Typ: jen RAW', 'Type: RAW only')
                      : formatFilter === 'standard'
                        ? t('Typ: jen JPG/PNG', 'Type: JPG/PNG only')
                        : null,
                    statusFilter === 'unrated'
                      ? t('Stav: Nehodnocené', 'State: Unrated')
                      : statusFilter === 'selected'
                        ? t('Stav: Vybrané ★', 'State: Picked ★')
                        : statusFilter === 'dimmed'
                          ? t('Stav: Přeskočené', 'State: Skipped')
                          : statusFilter === 'spared'
                            ? t('Stav: Nemazat', 'State: Kept')
                            : statusFilter === 'trash'
                              ? t('Stav: Ke smazání', 'State: To delete')
                              : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              <button
                type="button"
                onClick={handleResetAllFilters}
                className="min-h-[42px] px-4 py-2 rounded-lg bg-amber-500 text-zinc-950 text-xs font-semibold hover:bg-amber-400 cursor-pointer"
              >
                {t('Zrušit filtry a zobrazit vše', 'Clear filters and show all')}
              </button>
            </div>
          </div>
        ) : (
          <AnimatePresence mode="sync" initial={false}>
            {studioMode === 'gallery' ? (
              <motion.div
                key="gallery-view"
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { y: 84, scale: 0.97, opacity: 0 }
                }
                animate={{ y: 0, scale: 1, opacity: 1 }}
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { y: 150, scale: 0.94, opacity: 0 }
                }
                transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                className="absolute inset-0 z-10 flex flex-col min-h-0 overflow-hidden bg-[#09090B]"
              >
                <GalleryGridView
                  workflowMode={workflowMode}
                  folderId={folder.id}
                  shots={filteredOrderedShots}
                  activeShotId={displayedShot.id}
                  selectStateByShotId={selectStateByShotId}
                  deleteStateByShotId={deleteStateByShotId}
                  autoDimmedShotIds={autoDimmedShotIds}
                  burstGroupByShotId={burstGroupByShotId}
                  seriesEnabled={gallerySeriesEnabled}
                  onlySeriesFilter={galleryOnlySeriesFilter}
                  activeComparisonIds={activeComparisonIds}
                  isEditingSeries={isEditingSeries}
                  isFolderFullyCulled={isFolderFullyCulled}
                  zoomLevel={galleryZoomLevel}
                  accessToken={accessToken}
                  tempPreviewMap={tempPreviewMap}
                  sharpMediaMap={sharpMediaMap}
                  microThumbsMap={microThumbsMap}
                  onChangeZoomLevel={setGalleryZoomLevel}
                  onToggleSeriesEnabled={handleToggleGallerySeriesEnabled}
                  onToggleOnlySeriesFilter={setGalleryOnlySeriesFilter}
                  onSelectShot={handleSelectShotFromStrip}
                  onOpenShotDetail={handleOpenShotFromGallery}
                  onToggleShotInSeries={handleToggleShotInSeries}
                  onToggleEditingSeries={handleToggleEditingSeries}
                  onOpenSeries={handleOpenSeries}
                  onCreateSeries={handleCreateSeriesAroundCurrent}
                />
              </motion.div>
            ) : (
              <motion.div
                key="detail-view"
                className="absolute inset-0 flex flex-col items-center justify-between gap-1.5 sm:gap-2 overflow-hidden"
              >
                <motion.div
                  key={`stage-${galleryToDetailAnim?.seq ?? 0}`}
                  initial={
                    prefersReducedMotion || !galleryToDetailAnim
                      ? { opacity: 0.92 }
                      : {
                          x: galleryToDetailAnim.offsetX,
                          y: galleryToDetailAnim.offsetY,
                          scale: galleryToDetailAnim.startScale,
                          opacity: 0.55,
                        }
                  }
                  animate={{ x: 0, y: 0, scale: 1, opacity: 1 }}
                  transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
                  className="flex-1 min-h-0 w-full flex flex-col overflow-hidden"
                >
                  {renderPhotoStage()}
                </motion.div>

                {!isPhotoFullscreen && (
                <motion.div
                  key={`dock-${galleryToDetailAnim?.seq ?? 0}`}
                  initial={
                    prefersReducedMotion
                      ? false
                      : galleryToDetailAnim
                        ? { y: -115, opacity: 0.15, scale: 0.98 }
                        : { y: 20, opacity: 0 }
                  }
                  animate={{ y: 0, opacity: 1, scale: 1 }}
                  transition={{ duration: 0.34, ease: [0.16, 1, 0.3, 1] }}
                  className="w-full shrink-0 flex flex-col gap-1.5 sm:gap-2"
                >
                  <div className="w-full shrink-0">{renderActionControls()}</div>

                  {isSeriesOpen && activeComparisonIds.size > 0 ? (
                    <SeriesScrubStrip
                      workflowMode={workflowMode}
                      allOrderedShots={allOrderedShots}
                      seriesShotIds={activeComparisonIds}
                      burstGroupByShotId={burstGroupByShotId}
                      activeShotId={displayedShot.id}
                      selectStateByShotId={selectStateByShotId}
                      deleteStateByShotId={deleteStateByShotId}
                      autoDimmedShotIds={autoDimmedShotIds}
                      isEditingSeries={isEditingSeries}
                      isLockedManual={Boolean(
                        activeBurstGroup?.isManual ||
                          (activeBurstSeriesIndex >= 0 &&
                            burstGroups[activeBurstSeriesIndex]?.isManual)
                      )}
                      seriesPositionLabel={
                        activeBurstSeriesIndex >= 0
                          ? `${activeBurstSeriesIndex + 1}/${burstGroups.length}`
                          : undefined
                      }
                      selectedMultiIds={selectedSeriesMultiIds}
                      accessToken={accessToken}
                      tempPreviewMap={tempPreviewMap}
                      sharpMediaMap={sharpMediaMap}
                      onSelectShot={handleSelectShotFromStrip}
                      onToggleShotInSeries={handleToggleShotInSeries}
                      onToggleEditingSeries={handleToggleEditingSeries}
                      onToggleMultiSelectShot={handleToggleMultiSelectShot}
                      onConfirmMultiSelect={handleConfirmSeriesMultiSelect}
                      onSkipEntireSeries={handleSkipEntireSeries}
                      onDeleteEntireSeries={handleRejectEntireSeries}
                      onCloseSeries={handleCloseSeries}
                      faceAnalysisByShotId={evaluatedFaceByShotId}
                      faceAnalysisProgress={faceAnalysisProgress}
                      faceAnalysisError={faceAnalysisError}
                      faceSortMode={faceSortByRank ? 'best' : 'chronological'}
                      onAnalyzeSeriesFaces={() => void handleAnalyzeSeriesFaces()}
                      onCancelAnalyzeSeriesFaces={handleCancelAnalyzeSeriesFaces}
                      onDismissFaceAnalysisError={() => setFaceAnalysisError(null)}
                      onToggleFaceSortMode={() => setFaceSortByRank((v) => !v)}
                    />
                  ) : (
                    <Filmstrip
                      workflowMode={workflowMode}
                      folderId={folder.id}
                      shots={filteredOrderedShots}
                      activeShotId={displayedShot.id}
                      selectStateByShotId={selectStateByShotId}
                      deleteStateByShotId={deleteStateByShotId}
                      autoDimmedShotIds={autoDimmedShotIds}
                      burstGroupByShotId={burstGroupByShotId}
                      seriesEnabled={autoSeriesEnabled}
                      activeComparisonIds={activeComparisonIds}
                      isEditingSeries={isEditingSeries}
                      isFolderFullyCulled={isFolderFullyCulled}
                      resumeLeftContextCount={8}
                      accessToken={accessToken}
                      tempPreviewMap={tempPreviewMap}
                      sharpMediaMap={sharpMediaMap}
                      microThumbsMap={microThumbsMap}
                      singlePhotoSeriesCount={
                        !autoSeriesEnabled &&
                        !isSeriesOpen &&
                        underlyingBurstGroup &&
                        underlyingBurstGroup.shots.length >= 2
                          ? underlyingBurstGroup.shots.length
                          : 0
                      }
                      onRevealSinglePhotoSeries={handleRevealSinglePhotoSeries}
                      onSelectShot={handleSelectShotFromStrip}
                      onActivateCurrentShot={
                        handleActivateCurrentShotFromFilmstrip
                      }
                      onToggleShotInSeries={handleToggleShotInSeries}
                      onToggleEditingSeries={handleToggleEditingSeries}
                      onOpenSeries={handleOpenSeries}
                      onSkipEntireSeries={handleSkipEntireSeries}
                      onRejectEntireSeries={handleRejectEntireSeries}
                    />
                  )}
                </motion.div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </div>

      {/* Slide-Over Drawer: Filters, Series, Haptics & Picked List */}
      {isDrawerOpen &&
        (() => {
          const selectTotalCount = pickedShotsList.length + dimmedCount;
          const deleteTotalCount = trashShotsList.length + sparedCount;
          const totalMarkedCount =
            selectTotalCount + deleteTotalCount + manualSeries.length;

          const activeThresholdPct =
            calibrationMode === 'manual'
              ? manualThresholdPct
              : autoRecommendedThresholdPct;

          const seriesSummary = !autoSeriesEnabled
            ? t('Vypnuto', 'Off')
            : visualSimilarityEnabled
              ? `${t('Zapnuto', 'On')} · ${
                  calibrationMode === 'manual'
                    ? `${activeThresholdPct} %`
                    : `${t('Auto', 'Auto')} ${activeThresholdPct} %`
                }`
              : t('Pouze podle času', 'Time-based only');

          const overlayFieldCount = [
            photoOverlaySettings.showFileName,
            photoOverlaySettings.showExposure,
            photoOverlaySettings.showFocalLength,
            photoOverlaySettings.showCamera,
            photoOverlaySettings.showLens,
            photoOverlaySettings.showDateTaken,
            photoOverlaySettings.showFileDetails,
          ].filter(Boolean).length;

          const drawerOverlaySummary = (() => {
            const histLabel =
              photoOverlaySettings.histogramMode === 'rgb'
                ? 'RGB'
                : t('Jas', 'Luma');
            if (overlayFieldCount === 0 && !photoOverlaySettings.showHistogram) {
              return t('Vše skryto', 'All hidden');
            }
            if (overlayFieldCount > 0 && photoOverlaySettings.showHistogram) {
              return `${plural(
                overlayFieldCount,
                ['údaj', 'údaje', 'údajů'],
                ['field', 'fields']
              )} · ${t('Histogram', 'Histogram')} ${histLabel}`;
            }
            if (overlayFieldCount > 0) {
              return plural(
                overlayFieldCount,
                ['údaj na fotce', 'údaje na fotce', 'údajů na fotce'],
                ['field on photo', 'fields on photo']
              );
            }
            return `${t('Pouze histogram', 'Histogram only')} (${histLabel})`;
          })();

          const pairingHapticsSummary = `${
            pairSelectEnabled
              ? t('JPG+RAW zap.', 'JPG+RAW on')
              : t('JPG+RAW vyp.', 'JPG+RAW off')
          } · ${
            hapticSettings.enabled
              ? t('Vibrace zap.', 'Haptics on')
              : t('Vibrace vyp.', 'Haptics off')
          }`;

          const statusFilterLabel =
            statusFilter === 'all'
              ? null
              : statusFilter === 'unrated'
                ? t('Nehodnocené', 'Unrated')
                : statusFilter === 'selected'
                  ? t('Vybrané ★', 'Picked ★')
                  : statusFilter === 'dimmed'
                    ? t('Přeskočené', 'Skipped')
                    : statusFilter === 'spared'
                      ? t('Nemazat', 'Kept')
                      : t('Ke smazání', 'To delete');

          const formatLabel =
            formatFilter === 'all'
              ? `${t('Vše', 'All')} (${formatNumber(filterCounts.all)})`
              : formatFilter === 'raw'
                ? `RAW (${formatNumber(filterCounts.raw)})`
                : `JPG (${formatNumber(filterCounts.standard)})`;

          const formatSummary = statusFilterLabel
            ? `${formatFilter === 'all' ? t('Vše', 'All') : formatFilter === 'raw' ? 'RAW' : 'JPG'} · ${statusFilterLabel}`
            : formatLabel;

          const queueSummary = isDeleteMode
            ? `${plural(
                trashShotsList.length,
                ['snímek', 'snímky', 'snímků'],
                ['shot', 'shots']
              )}${trashBytes > 0 ? ` · ${formatBytes(trashBytes)}` : ''}`
            : `${plural(
                pickedShotsList.length,
                ['snímek', 'snímky', 'snímků'],
                ['shot', 'shots']
              )}${pickedBytes > 0 ? ` · ${formatBytes(pickedBytes)}` : ''}`;

          const renderResetRow = (
            scope: PartialResetScope,
            title: string,
            hint: string,
            count: number,
            accent: 'neutral' | 'amber' | 'rose' = 'neutral'
          ) => {
            const isEmpty = count === 0;
            const requiresConfirm =
              scope === 'selected' ||
              scope === 'all-select' ||
              scope === 'trashed' ||
              scope === 'all-delete' ||
              scope === 'manual-series';
            const isArmed =
              !isEmpty && requiresConfirm && armedResetScope === scope;
            if (isArmed) {
              return (
                <div
                  key={scope}
                  className="w-full px-3 py-2.5 rounded-xl border border-rose-500/60 bg-rose-500/15 space-y-2"
                >
                  <p className="text-xs font-semibold text-rose-100">
                    {t('Potvrdit reset?', 'Confirm reset?')}{' '}
                    <span className="font-normal text-rose-200/90">
                      ({title})
                    </span>
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setArmedResetScope(null)}
                      className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 text-xs font-medium text-zinc-200 hover:text-white cursor-pointer"
                    >
                      {t('Zrušit', 'Cancel')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePartialResetScope(scope)}
                      className="min-h-[36px] px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
                    >
                      {t('Resetovat', 'Reset')}
                    </button>
                  </div>
                </div>
              );
            }
            return (
              <button
                key={scope}
                type="button"
                disabled={isEmpty}
                onClick={() => {
                  setConfirmResetAllArmed(false);
                  if (requiresConfirm) {
                    setArmedResetScope(scope);
                    return;
                  }
                  setArmedResetScope(null);
                  handlePartialResetScope(scope);
                }}
                className={`w-full px-3 py-2.5 rounded-xl border text-left transition-colors flex items-start justify-between gap-2.5 ${
                  isEmpty
                    ? 'border-zinc-800/60 bg-[#09090B]/40 text-zinc-500 opacity-50 cursor-not-allowed'
                    : accent === 'rose'
                      ? 'border-rose-500/30 bg-rose-500/[0.07] text-zinc-100 hover:border-rose-500/60 hover:bg-rose-500/15 cursor-pointer'
                      : accent === 'amber'
                        ? 'border-amber-500/30 bg-amber-500/[0.06] text-zinc-100 hover:border-amber-500/60 hover:bg-amber-500/15 cursor-pointer'
                        : 'border-zinc-800 bg-[#09090B] text-zinc-200 hover:border-zinc-600 cursor-pointer'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold break-words">
                      {title}
                    </span>
                    <span
                      className={`font-mono text-[10px] px-1.5 py-0.5 rounded-md tabular-nums shrink-0 ${
                        isEmpty
                          ? 'bg-zinc-900 text-zinc-500'
                          : accent === 'rose'
                            ? 'bg-rose-500/20 text-rose-200'
                            : accent === 'amber'
                              ? 'bg-amber-500/20 text-amber-200'
                              : 'bg-zinc-800 text-zinc-300'
                      }`}
                    >
                      {formatNumber(count)}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-zinc-400 leading-snug">
                    {hint}
                  </p>
                </div>
                <RotateCcw
                  className="w-3.5 h-3.5 mt-0.5 shrink-0 text-zinc-400"
                  aria-hidden="true"
                />
              </button>
            );
          };

          const selectGroup = (
            <div className="space-y-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-300/80 px-0.5">
                {isDeleteMode
                  ? t('Druhý režim: Výběr ★', 'Other mode: Select ★')
                  : t('Aktuální režim: Výběr ★', 'Current mode: Select ★')}
              </p>
              {renderResetRow(
                'skipped',
                t('Vrátit přeskočené', 'Restore skipped'),
                t(
                  'Zešedlé fotky budou znovu nehodnocené. Hvězdičky ★ zůstanou.',
                  'Dimmed photos become unrated again. ★ picks stay.'
                ),
                dimmedCount,
                'neutral'
              )}
              {renderResetRow(
                'selected',
                t('Zrušit hvězdičky ★', 'Clear ★ picks'),
                t(
                  'Odznačí vybrané fotky. Přeskočené zůstanou.',
                  'Clears picked ★ stars. Skipped shots stay.'
                ),
                pickedShotsList.length,
                'amber'
              )}
              {renderResetRow(
                'all-select',
                t('Vyčistit celý Výběr', 'Reset all Select'),
                t(
                  'Smaže hvězdičky ★ i přeskočené. Mazání a série zůstanou.',
                  'Clears both ★ picks and skipped. Delete & series stay.'
                ),
                selectTotalCount,
                'amber'
              )}
            </div>
          );

          const deleteGroup = (
            <div className="space-y-1.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-rose-300/80 px-0.5">
                {isDeleteMode
                  ? t('Aktuální režim: Mazání', 'Current mode: Delete')
                  : t('Druhý režim: Mazání', 'Other mode: Delete')}
              </p>
              {renderResetRow(
                'trashed',
                t('Vyprázdnit frontu ke smazání', 'Clear delete queue'),
                t(
                  'Zruší jen značky „Ke smazání“. Ponechané („Nemazat“) zůstanou.',
                  'Removes delete marks only. Kept shots stay.'
                ),
                trashShotsList.length,
                'rose'
              )}
              {renderResetRow(
                'all-delete',
                t('Vyčistit celé Mazání', 'Reset all Delete'),
                t(
                  'Vrátí „Ke smazání“ i „Nemazat“ zpět na nehodnoceno. Výběr zůstane.',
                  'Clears Delete & Keep marks. Select progress stays.'
                ),
                deleteTotalCount,
                'rose'
              )}
            </div>
          );

          return (
            <div className="fixed inset-0 z-40 flex justify-end">
              <div
                onClick={() => setIsDrawerOpen(false)}
                className="fixed inset-0 bg-black/70 backdrop-blur-sm"
              />
              <aside
                role="dialog"
                aria-modal="true"
                aria-label={t('Nastavení a výběr', 'Settings & Selection')}
                className="relative z-10 w-full sm:max-w-md h-full bg-[#141417] border-l border-zinc-800 flex flex-col overflow-hidden shadow-2xl"
              >
                <div className="shrink-0 drawer-header-safe px-3.5 sm:px-5 pb-3.5 sm:pb-4 border-b border-zinc-800 flex items-center justify-between gap-3 bg-[#141417]">
                  <div className="min-w-0">
                    <h2 className="font-display text-base sm:text-lg font-semibold text-zinc-100 leading-tight">
                      {t('Nastavení a výběr', 'Settings & Selection')}
                    </h2>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      {t(
                        'Klepnutím na řádek rozbalíte možnosti',
                        'Tap any row to expand options'
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsDrawerOpen(false)}
                    aria-label={t('Zavřít panel', 'Close panel')}
                    className="min-h-[42px] min-w-[42px] shrink-0 inline-flex items-center justify-center rounded-xl border border-zinc-800 bg-[#09090B] text-zinc-300 hover:text-white hover:border-zinc-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto overscroll-contain px-3.5 sm:px-5 pt-3.5 sm:pt-4 drawer-body-safe space-y-4">
                  {/* Compact Glanceable Session Progress (tap any card to filter by that state) */}
                  <div>
                    <div className="px-1 mb-1.5 flex items-center justify-between gap-2">
                      <h3 className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider">
                        {isDeleteMode
                          ? t('Stav mazání (klepnutím filtrujete)', 'Delete progress (tap to filter)')
                          : t('Stav výběru (klepnutím filtrujete)', 'Selection progress (tap to filter)')}
                      </h3>
                      {statusFilter !== 'all' && (
                        <button
                          type="button"
                          onClick={() => handleChangeStatusFilter('all')}
                          className="text-[10px] font-medium text-amber-300 hover:text-amber-200 underline underline-offset-2 cursor-pointer"
                        >
                          {t('Zobrazit vše', 'Show all')}
                        </button>
                      )}
                    </div>
                    {isDeleteMode ? (
                      <div className="grid grid-cols-3 gap-2 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            handleChangeStatusFilter(
                              statusFilter === 'unrated' ? 'all' : 'unrated'
                            )
                          }
                          aria-pressed={statusFilter === 'unrated'}
                          className={`rounded-xl bg-[#09090B] border p-2 transition-colors cursor-pointer ${
                            statusFilter === 'unrated'
                              ? 'border-zinc-300 ring-1 ring-zinc-300/60 bg-zinc-800/60'
                              : 'border-zinc-800/80 hover:border-zinc-600'
                          }`}
                        >
                          <p className="font-mono text-base font-semibold text-zinc-100 tabular-nums">
                            {formatNumber(statusFilterCounts.unrated)}
                          </p>
                          <p className="text-[11px] text-zinc-500">
                            {t('Nehodnoceno', 'Unrated')}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleChangeStatusFilter(
                              statusFilter === 'spared' ? 'all' : 'spared'
                            )
                          }
                          aria-pressed={statusFilter === 'spared'}
                          className={`rounded-xl bg-[#09090B] border p-2 transition-colors cursor-pointer ${
                            statusFilter === 'spared'
                              ? 'border-emerald-400 ring-1 ring-emerald-400/60 bg-emerald-500/12'
                              : 'border-zinc-700/80 hover:border-zinc-500'
                          }`}
                        >
                          <p className="font-mono text-base font-semibold text-zinc-200 tabular-nums">
                            {formatNumber(statusFilterCounts.spared)}
                          </p>
                          <p className="text-[11px] text-zinc-400">
                            {t('Nemazat', 'Keep')}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleChangeStatusFilter(
                              statusFilter === 'trash' ? 'all' : 'trash'
                            )
                          }
                          aria-pressed={statusFilter === 'trash'}
                          className={`rounded-xl bg-[#09090B] border p-2 transition-colors cursor-pointer ${
                            statusFilter === 'trash'
                              ? 'border-rose-400 ring-1 ring-rose-400/60 bg-rose-500/15'
                              : 'border-rose-500/40 hover:border-rose-400/70'
                          }`}
                        >
                          <p className="font-mono text-base font-semibold text-rose-400 tabular-nums">
                            {formatNumber(statusFilterCounts.trash)}
                          </p>
                          <p className="text-[11px] text-rose-200/80">
                            {t('Ke smazání', 'To delete')}
                          </p>
                        </button>
                      </div>
                    ) : (
                      <div className="grid grid-cols-3 gap-2 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            handleChangeStatusFilter(
                              statusFilter === 'unrated' ? 'all' : 'unrated'
                            )
                          }
                          aria-pressed={statusFilter === 'unrated'}
                          className={`rounded-xl bg-[#09090B] border p-2 transition-colors cursor-pointer ${
                            statusFilter === 'unrated'
                              ? 'border-zinc-300 ring-1 ring-zinc-300/60 bg-zinc-800/60'
                              : 'border-zinc-800/80 hover:border-zinc-600'
                          }`}
                        >
                          <p className="font-mono text-base font-semibold text-zinc-100 tabular-nums">
                            {formatNumber(statusFilterCounts.unrated)}
                          </p>
                          <p className="text-[11px] text-zinc-500">
                            {t('Nehodnoceno', 'Unrated')}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleChangeStatusFilter(
                              statusFilter === 'selected' ? 'all' : 'selected'
                            )
                          }
                          aria-pressed={statusFilter === 'selected'}
                          className={`rounded-xl bg-[#09090B] border p-2 transition-colors cursor-pointer ${
                            statusFilter === 'selected'
                              ? 'border-amber-400 ring-1 ring-amber-400/60 bg-amber-500/15'
                              : 'border-amber-500/30 hover:border-amber-400/70'
                          }`}
                        >
                          <p className="font-mono text-base font-semibold text-amber-400 tabular-nums">
                            {formatNumber(statusFilterCounts.selected)}
                          </p>
                          <p className="text-[11px] text-zinc-400">
                            {t('Vybráno ★', 'Picked ★')}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleChangeStatusFilter(
                              statusFilter === 'dimmed' ? 'all' : 'dimmed'
                            )
                          }
                          aria-pressed={statusFilter === 'dimmed'}
                          className={`rounded-xl bg-[#09090B] border p-2 transition-colors cursor-pointer ${
                            statusFilter === 'dimmed'
                              ? 'border-zinc-400 ring-1 ring-zinc-400/60 bg-zinc-800/70'
                              : 'border-zinc-800/80 hover:border-zinc-600'
                          }`}
                        >
                          <p className="font-mono text-base font-semibold text-zinc-400 tabular-nums">
                            {formatNumber(statusFilterCounts.dimmed)}
                          </p>
                          <p className="text-[11px] text-zinc-500">
                            {t('Přeskočené', 'Skipped')}
                          </p>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Group 1: Studio Settings (Collapsible Rows) */}
                  <SettingsGroup
                    compact
                    label={t('Nastavení studia', 'Studio settings')}
                  >
                    {/* 1. Series & Calibration */}
                    <CollapsibleSettingsRow
                      compact
                      icon={<Layers className="w-4 h-4" aria-hidden="true" />}
                      iconTone={autoSeriesEnabled ? 'amber' : 'zinc'}
                      title={t('Série & kalibrace', 'Series & Calibration')}
                      summary={seriesSummary}
                      isOpen={openDrawerSection === 'series'}
                      onToggle={() => toggleDrawerSection('series')}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          const next = !autoSeriesEnabled;
                          onToggleFilmstripSeriesEnabled(next);
                          if (!next) {
                            setActiveSeriesShotIds(new Set());
                            setIsSeriesOpen(false);
                            setIsEditingSeries(false);
                          }
                        }}
                        aria-pressed={autoSeriesEnabled}
                        className={`w-full min-h-[44px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-left text-xs transition-colors cursor-pointer ${
                          autoSeriesEnabled
                            ? 'border-amber-500/60 bg-amber-500/10 text-amber-200'
                            : 'border-zinc-800 bg-[#09090B] text-zinc-300 hover:border-zinc-700'
                        }`}
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <Layers className="w-4 h-4 shrink-0" />
                          <span>
                            {t(
                              'Automatické série v liště',
                              'Auto-series in filmstrip'
                            )}
                          </span>
                        </span>
                        <span className="font-mono text-[11px] shrink-0">
                          {autoSeriesEnabled
                            ? t('Zapnuto', 'On')
                            : t('Vypnuto', 'Off')}
                        </span>
                      </button>

                      {!autoSeriesEnabled && (
                        <p className="text-[11px] text-zinc-400 leading-relaxed px-1">
                          {t(
                            'Lišta je načtena rovně bez automatických sérií — ruční série můžete kdykoliv vytvořit v Galerii tlačítkem Vytvořit sérii a zůstanou vždy pohromadě.',
                            'Filmstrip shows flat frames without auto-series — you can still create manual series anytime in Gallery and they will stay grouped.'
                          )}
                        </p>
                      )}

                      {isAutoGroupingActive && (
                        <div className="space-y-2.5">
                          <button
                            type="button"
                            onClick={() =>
                              setVisualSimilarityEnabled((v) => !v)
                            }
                            aria-pressed={visualSimilarityEnabled}
                            className={`w-full min-h-[44px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-left text-xs transition-colors cursor-pointer ${
                              visualSimilarityEnabled
                                ? 'border-amber-500/60 bg-amber-500/10 text-amber-200'
                                : 'border-zinc-800 bg-[#09090B] text-zinc-300 hover:border-zinc-700'
                            }`}
                          >
                            <span className="flex items-center gap-2 font-medium">
                              <Eye className="w-4 h-4 shrink-0" />
                              <span>
                                {t(
                                  'Porovnávat podle vzhledu',
                                  'Group by visual similarity'
                                )}
                              </span>
                            </span>
                            <span className="font-mono text-[11px] tabular-nums shrink-0">
                              {visualSimilarityEnabled
                                ? allOrderedShots.length > 0
                                  ? `${analyzedVisualCount}/${allOrderedShots.length}`
                                  : t('Zapnuto', 'On')
                                : t('Vypnuto', 'Off')}
                            </span>
                          </button>

                          {visualSimilarityEnabled && (
                            <>
                              <p className="text-[11px] text-zinc-400 leading-relaxed px-1">
                                {t(
                                  'Časové okno: běžná shoda do 1 min · vysoká shoda do 3 min',
                                  'Time window: regular match up to 1 min · strong match up to 3 min'
                                )}
                              </p>

                              <div className="space-y-3 rounded-xl border border-zinc-800/90 bg-[#09090B]/70 p-3">
                                <div className="flex items-center justify-between gap-2">
                                  <p className="text-[11px] font-medium text-zinc-300">
                                    {t(
                                      'Kalibrace podobnosti sérií',
                                      'Series similarity calibration'
                                    )}
                                  </p>
                                  <span className="font-mono text-[11px] font-semibold text-amber-300 tabular-nums">
                                    {activeThresholdPct}%
                                  </span>
                                </div>

                                <div
                                  className="grid grid-cols-2 gap-1 p-1 bg-[#09090B] border border-zinc-800 rounded-lg"
                                  role="group"
                                  aria-label={t(
                                    'Režim kalibrace sérií',
                                    'Series calibration mode'
                                  )}
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateGlobalCalibration({
                                        calibrationMode: 'auto',
                                      })
                                    }
                                    aria-pressed={calibrationMode === 'auto'}
                                    className={`min-h-[38px] px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                      calibrationMode === 'auto'
                                        ? 'bg-amber-500 text-zinc-950 font-semibold'
                                        : 'text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    {t('Automaticky', 'Automatic')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateGlobalCalibration({
                                        calibrationMode: 'manual',
                                      })
                                    }
                                    aria-pressed={calibrationMode === 'manual'}
                                    className={`min-h-[38px] px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                      calibrationMode === 'manual'
                                        ? 'bg-amber-500 text-zinc-950 font-semibold'
                                        : 'text-zinc-400 hover:text-zinc-200'
                                    }`}
                                  >
                                    {t('Manuálně', 'Manual')}
                                  </button>
                                </div>

                                {calibrationMode === 'manual' ? (
                                  <div className="space-y-2.5 pt-0.5">
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onUpdateGlobalCalibration({
                                            manualThresholdPct: Math.max(
                                              45,
                                              manualThresholdPct - 1
                                            ),
                                          })
                                        }
                                        disabled={manualThresholdPct <= 45}
                                        aria-label={t(
                                          'Snížit práh',
                                          'Decrease threshold'
                                        )}
                                        className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-zinc-800 bg-[#141417] text-zinc-200 hover:border-zinc-600 disabled:opacity-35 cursor-pointer"
                                      >
                                        <Minus className="w-3.5 h-3.5" />
                                      </button>
                                      <input
                                        type="range"
                                        min={45}
                                        max={95}
                                        step={1}
                                        value={manualThresholdPct}
                                        onChange={(e) =>
                                          onUpdateGlobalCalibration({
                                            manualThresholdPct: Number(
                                              e.target.value
                                            ),
                                          })
                                        }
                                        aria-label={t(
                                          'Manuální práh podobnosti v procentech',
                                          'Manual similarity threshold percentage'
                                        )}
                                        className="flex-1 accent-amber-500 cursor-pointer h-2"
                                      />
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onUpdateGlobalCalibration({
                                            manualThresholdPct: Math.min(
                                              95,
                                              manualThresholdPct + 1
                                            ),
                                          })
                                        }
                                        disabled={manualThresholdPct >= 95}
                                        aria-label={t(
                                          'Zvýšit práh',
                                          'Increase threshold'
                                        )}
                                        className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg border border-zinc-800 bg-[#141417] text-zinc-200 hover:border-zinc-600 disabled:opacity-35 cursor-pointer"
                                      >
                                        <Plus className="w-3.5 h-3.5" />
                                      </button>
                                    </div>

                                    <div className="flex items-center justify-between text-[10px] text-zinc-500 px-0.5 tabular-nums">
                                      <span>
                                        {t('45 % (volnější)', '45% (looser)')}
                                      </span>
                                      <span>
                                        {t('Výchozí 65 %', 'Default 65%')}
                                      </span>
                                      <span>
                                        {t(
                                          '95 % (přísnější)',
                                          '95% (stricter)'
                                        )}
                                      </span>
                                    </div>

                                    <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/[0.07] px-2.5 py-2">
                                      <div className="min-w-0">
                                        <p className="text-[11px] font-medium text-amber-200 tabular-nums">
                                          {t(
                                            `Doporučení automatické kalibrace: ${autoRecommendedThresholdPct} %`,
                                            `Auto calibration recommendation: ${autoRecommendedThresholdPct}%`
                                          )}
                                        </p>
                                        <p className="text-[10px] text-zinc-400 tabular-nums">
                                          {customCalibration
                                            ? t(
                                                `Naučeno z ${customCalibration.sameCount}× stejná, ${customCalibration.differentCount}× jiná`,
                                                `Learned from ${customCalibration.sameCount}× same, ${customCalibration.differentCount}× different`
                                              )
                                            : t(
                                                'Výchozí doporučená hodnota (65 %)',
                                                'Default recommended value (65%)'
                                              )}
                                        </p>
                                      </div>
                                      {manualThresholdPct !==
                                        autoRecommendedThresholdPct && (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            onUpdateGlobalCalibration({
                                              manualThresholdPct:
                                                autoRecommendedThresholdPct,
                                            })
                                          }
                                          className="shrink-0 min-h-[32px] px-2.5 py-1 rounded-md bg-amber-500 text-zinc-950 text-[11px] font-semibold hover:bg-amber-400 transition-colors cursor-pointer"
                                        >
                                          {t('Použít', 'Apply')}
                                        </button>
                                      )}
                                    </div>

                                    {manualThresholdPct !==
                                      DEFAULT_SIMILARITY_THRESHOLD_PCT && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onUpdateGlobalCalibration({
                                            manualThresholdPct:
                                              DEFAULT_SIMILARITY_THRESHOLD_PCT,
                                          })
                                        }
                                        className="text-[11px] text-zinc-400 hover:text-amber-300 underline underline-offset-2 cursor-pointer"
                                      >
                                        {t(
                                          'Vrátit výchozích 65 %',
                                          'Reset to default 65%'
                                        )}
                                      </button>
                                    )}
                                  </div>
                                ) : (
                                  <div className="space-y-2">
                                    <p className="text-[11px] text-zinc-400 leading-relaxed tabular-nums">
                                      {customCalibration
                                        ? t(
                                            `Průběžná automatická kalibrace: ${customCalibration.sameCount}× stejná, ${customCalibration.differentCount}× jiná · práh ${autoRecommendedThresholdPct} %.`,
                                            `Adaptive auto calibration: ${customCalibration.sameCount}× same, ${customCalibration.differentCount}× different · threshold ${autoRecommendedThresholdPct}%.`
                                          )
                                        : t(
                                            'Výchozí práh 65 %. Automaticky se učí napříč složkami podle úprav sérií a kalibrace na ukázkách.',
                                            'Default threshold 65%. Learns continuously across folders from your series edits and sample calibration.'
                                          )}
                                    </p>
                                    {customCalibration && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onUpdateGlobalCalibration({
                                            baseSensitivity: 'balanced',
                                            calibration: null,
                                            examples: [],
                                          })
                                        }
                                        className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-amber-300 underline underline-offset-2 cursor-pointer"
                                      >
                                        <RotateCcw
                                          className="w-3 h-3"
                                          aria-hidden="true"
                                        />
                                        <span>
                                          {t(
                                            'Obnovit výchozí (65 %)',
                                            'Reset to default (65%)'
                                          )}
                                        </span>
                                      </button>
                                    )}
                                  </div>
                                )}

                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsDrawerOpen(false);
                                    setIsCalibrationOpen(true);
                                  }}
                                  disabled={allOrderedShots.length < 2}
                                  className="w-full min-h-[40px] flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-amber-500/45 bg-amber-500/10 text-left text-xs text-amber-200 hover:bg-amber-500/20 transition-colors cursor-pointer disabled:opacity-45"
                                >
                                  <span className="flex items-center gap-2 font-medium">
                                    <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
                                    <span>
                                      {t(
                                        'Kalibrovat na ukázkách',
                                        'Calibrate on samples'
                                      )}
                                    </span>
                                  </span>
                                  <span className="font-mono text-[11px] tabular-nums">
                                    {customCalibration
                                      ? t(
                                          `${customCalibration.accuracyPct} %`,
                                          `${customCalibration.accuracyPct}%`
                                        )
                                      : t('Spustit', 'Start')}
                                  </span>
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </CollapsibleSettingsRow>

                    {/* 2. On-Photo Info Overlay & Live Histogram */}
                    <CollapsibleSettingsRow
                      compact
                      icon={<Eye className="w-4 h-4" aria-hidden="true" />}
                      iconTone="amber"
                      title={t(
                        'Informace na fotce a histogram',
                        'On-photo info & histogram'
                      )}
                      summary={drawerOverlaySummary}
                      isOpen={openDrawerSection === 'overlay'}
                      onToggle={() => toggleDrawerSection('overlay')}
                    >
                      <PhotoOverlaySettingsPanel
                        compact
                        settings={photoOverlaySettings}
                        onChange={handleUpdatePhotoOverlaySettings}
                      />
                    </CollapsibleSettingsRow>

                    {/* 2b. Series Face Analysis (on-demand blink threshold & boxes) */}
                    <CollapsibleSettingsRow
                      compact
                      icon={<ScanFace className="w-4 h-4" aria-hidden="true" />}
                      iconTone={
                        evaluatedSeriesFaces.length > 0 || faceAnalysisSettings.showFaceBoxes
                          ? 'amber'
                          : 'zinc'
                      }
                      title={t('Analýza obličejů v sérii', 'Series face analysis')}
                      summary={
                        lang === 'en'
                          ? `Blink: ${faceAnalysisSettings.blinkThreshold.toFixed(2)}`
                          : `Práh: ${faceAnalysisSettings.blinkThreshold.toFixed(2).replace('.', ',')}`
                      }
                      isOpen={openDrawerSection === 'faces'}
                      onToggle={() => toggleDrawerSection('faces')}
                    >
                      <div className="space-y-3">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <label
                              htmlFor="drawer-blink-threshold"
                              className="font-medium text-zinc-200"
                            >
                              {t('Práh zavřených očí', 'Blink sensitivity threshold')}
                            </label>
                            <span className="font-mono font-semibold text-amber-300 tabular-nums">
                              {lang === 'en'
                                ? faceAnalysisSettings.blinkThreshold.toFixed(2)
                                : faceAnalysisSettings.blinkThreshold.toFixed(2).replace('.', ',')}
                            </span>
                          </div>
                          <input
                            id="drawer-blink-threshold"
                            type="range"
                            min={0.15}
                            max={0.75}
                            step={0.05}
                            value={faceAnalysisSettings.blinkThreshold}
                            onChange={(e) =>
                              handleUpdateFaceAnalysisSettings({
                                ...faceAnalysisSettings,
                                blinkThreshold: normalizeBlinkThreshold(e.target.value),
                              })
                            }
                            className="w-full accent-amber-500 cursor-pointer"
                          />
                          <div className="flex items-center justify-between text-[10px] text-zinc-400">
                            <span>{t('Přísnější (0,15)', 'Stricter (0.15)')}</span>
                            {faceAnalysisSettings.blinkThreshold !== DEFAULT_FACE_ANALYSIS_SETTINGS.blinkThreshold && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateFaceAnalysisSettings({
                                    ...faceAnalysisSettings,
                                    blinkThreshold: DEFAULT_FACE_ANALYSIS_SETTINGS.blinkThreshold,
                                  })
                                }
                                className="text-amber-300 hover:text-amber-200 font-medium cursor-pointer"
                              >
                                {t('Výchozí', 'Reset')}
                              </button>
                            )}
                            <span>{t('Volnější (0,75)', 'Looser (0.75)')}</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={handleToggleFaceBoxes}
                          aria-pressed={faceAnalysisSettings.showFaceBoxes}
                          className={`w-full min-h-[40px] flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs transition-colors cursor-pointer ${
                            faceAnalysisSettings.showFaceBoxes
                              ? 'border-amber-500/60 bg-amber-500/10 text-amber-200'
                              : 'border-zinc-800 bg-[#09090B] text-zinc-300 hover:border-zinc-700'
                          }`}
                        >
                          <span className="flex items-center gap-2 font-medium">
                            <ScanFace className="w-4 h-4 shrink-0" />
                            <span>{t('Zobrazit rámečky obličejů', 'Show face boxes')}</span>
                          </span>
                          <span className="font-mono text-[11px] shrink-0">
                            {faceAnalysisSettings.showFaceBoxes
                              ? t('Zapnuto', 'On')
                              : t('Vypnuto', 'Off')}
                          </span>
                        </button>
                      </div>
                    </CollapsibleSettingsRow>

                    {/* 3. Pairing JPG+RAW & Haptic Feedback */}
                    <CollapsibleSettingsRow
                      compact
                      icon={<Link2 className="w-4 h-4" aria-hidden="true" />}
                      iconTone={
                        pairSelectEnabled || hapticSettings.enabled
                          ? 'amber'
                          : 'zinc'
                      }
                      title={t('Párování JPG+RAW a vibrace', 'JPG+RAW pairing & haptics')}
                      summary={pairingHapticsSummary}
                      isOpen={openDrawerSection === 'pairing'}
                      onToggle={() => toggleDrawerSection('pairing')}
                    >
                      <button
                        type="button"
                        onClick={() => setPairSelectEnabled((v) => !v)}
                        aria-pressed={pairSelectEnabled}
                        className={`w-full min-h-[44px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-left text-xs transition-colors cursor-pointer tabular-nums ${
                          pairSelectEnabled
                            ? 'border-amber-500/60 bg-amber-500/10 text-amber-200'
                            : 'border-zinc-800 bg-[#09090B] text-zinc-300 hover:border-zinc-700'
                        }`}
                      >
                        <span className="flex items-center gap-2 font-medium">
                          <Link2 className="w-4 h-4 shrink-0" />
                          <span>
                            {t('Párově JPG+RAW', 'Pair JPG+RAW')} ({pairCount})
                          </span>
                        </span>
                        <span className="font-mono text-[11px] shrink-0">
                          {pairSelectEnabled
                            ? t('Zapnuto', 'On')
                            : t('Vypnuto', 'Off')}
                        </span>
                      </button>

                      <div className="space-y-2">
                        <button
                          type="button"
                          onClick={() =>
                            updateHapticSettings({
                              ...hapticSettings,
                              enabled: !hapticSettings.enabled,
                            })
                          }
                          aria-pressed={hapticSettings.enabled}
                          className={`w-full min-h-[44px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-left text-xs transition-colors cursor-pointer ${
                            hapticSettings.enabled
                              ? 'border-amber-500/60 bg-amber-500/10 text-amber-200'
                              : 'border-zinc-800 bg-[#09090B] text-zinc-300 hover:border-zinc-700'
                          }`}
                        >
                          <span className="flex items-center gap-2 font-medium">
                            <Vibrate className="w-4 h-4 shrink-0" />
                            <span>
                              {t('Haptická odezva', 'Haptic feedback')}
                            </span>
                          </span>
                          <span className="font-mono text-[11px] shrink-0">
                            {hapticSettings.enabled
                              ? t('Zapnuto', 'On')
                              : t('Vypnuto', 'Off')}
                          </span>
                        </button>

                        {hapticSettings.enabled && (
                          <div className="space-y-1.5">
                            <p className="text-[11px] text-zinc-400">
                              {t('Intenzita vibrací', 'Vibration intensity')}
                            </p>
                            <div
                              className="grid grid-cols-3 gap-1 p-1 bg-[#09090B] border border-zinc-800 rounded-lg"
                              role="group"
                              aria-label={t(
                                'Intenzita haptické odezvy',
                                'Haptic feedback intensity'
                              )}
                            >
                              {(
                                [
                                  { id: 'light', label: t('Jemná', 'Light') },
                                  {
                                    id: 'medium',
                                    label: t('Střední', 'Medium'),
                                  },
                                  { id: 'heavy', label: t('Silná', 'Strong') },
                                ] as { id: HapticIntensity; label: string }[]
                              ).map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() =>
                                    updateHapticSettings({
                                      ...hapticSettings,
                                      intensity: opt.id,
                                    })
                                  }
                                  className={`min-h-[40px] px-2 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                                    hapticSettings.intensity === opt.id
                                      ? 'bg-zinc-800 text-zinc-100'
                                      : 'text-zinc-400 hover:text-zinc-200'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {!hapticsSupported && (
                          <p className="text-[11px] text-zinc-500 leading-relaxed">
                            {t(
                              'Toto zařízení nepodporuje vibrace.',
                              'This device does not support haptics.'
                            )}
                          </p>
                        )}
                      </div>
                    </CollapsibleSettingsRow>

                    {/* 4. Format & Selection State Filters */}
                    <CollapsibleSettingsRow
                      compact
                      icon={
                        <ListFilter
                          className="w-4 h-4"
                          aria-hidden="true"
                        />
                      }
                      iconTone={
                        formatFilter !== 'all' || statusFilter !== 'all'
                          ? 'amber'
                          : 'zinc'
                      }
                      title={t(
                        'Filtry zobrazení (formát a stav)',
                        'Display filters (format & state)'
                      )}
                      summary={formatSummary}
                      isOpen={openDrawerSection === 'format'}
                      onToggle={() => toggleDrawerSection('format')}
                    >
                      <div className="space-y-3">
                        <div className="space-y-1.5">
                          <p className="text-[11px] font-medium text-zinc-400">
                            {t('Typ souboru', 'File type')}
                          </p>
                          <div
                            className="grid grid-cols-3 gap-1 p-1 bg-[#09090B] border border-zinc-800 rounded-lg"
                            role="group"
                            aria-label={t('Filtr formátů', 'Format filter')}
                          >
                            <button
                              type="button"
                              onClick={() => handleChangeFormatFilter('all')}
                              className={`min-h-[38px] px-2 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer tabular-nums ${
                                formatFilter === 'all'
                                  ? 'bg-zinc-800 text-zinc-100'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              {t('Vše', 'All')} ({formatNumber(filterCounts.all)})
                            </button>
                            <button
                              type="button"
                              onClick={() => handleChangeFormatFilter('raw')}
                              className={`min-h-[38px] px-2 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer tabular-nums ${
                                formatFilter === 'raw'
                                  ? 'bg-amber-500/20 text-amber-200 font-semibold'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              RAW ({formatNumber(filterCounts.raw)})
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleChangeFormatFilter('standard')
                              }
                              className={`min-h-[38px] px-2 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer tabular-nums ${
                                formatFilter === 'standard'
                                  ? 'bg-amber-500/20 text-amber-200 font-semibold'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              JPG ({formatNumber(filterCounts.standard)})
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <p className="text-[11px] font-medium text-zinc-400">
                            {isDeleteMode
                              ? t('Stav mazání', 'Delete state')
                              : t('Stav výběru', 'Selection state')}
                          </p>
                          <div
                            className="grid grid-cols-2 gap-1 p-1 bg-[#09090B] border border-zinc-800 rounded-lg"
                            role="group"
                            aria-label={
                              isDeleteMode
                                ? t('Filtr stavu mazání', 'Delete state filter')
                                : t(
                                    'Filtr stavu výběru',
                                    'Selection state filter'
                                  )
                            }
                          >
                            {(isDeleteMode
                              ? ([
                                  {
                                    id: 'all' as StatusFilter,
                                    label: t('Vše', 'All'),
                                    count: statusFilterCounts.all,
                                  },
                                  {
                                    id: 'unrated' as StatusFilter,
                                    label: t('Nehodnocené', 'Unrated'),
                                    count: statusFilterCounts.unrated,
                                  },
                                  {
                                    id: 'spared' as StatusFilter,
                                    label: t('Nemazat', 'Kept'),
                                    count: statusFilterCounts.spared,
                                  },
                                  {
                                    id: 'trash' as StatusFilter,
                                    label: t('Ke smazání', 'To delete'),
                                    count: statusFilterCounts.trash,
                                  },
                                ] as const)
                              : ([
                                  {
                                    id: 'all' as StatusFilter,
                                    label: t('Vše', 'All'),
                                    count: statusFilterCounts.all,
                                  },
                                  {
                                    id: 'unrated' as StatusFilter,
                                    label: t('Nehodnocené', 'Unrated'),
                                    count: statusFilterCounts.unrated,
                                  },
                                  {
                                    id: 'selected' as StatusFilter,
                                    label: t('Vybrané ★', 'Picked ★'),
                                    count: statusFilterCounts.selected,
                                  },
                                  {
                                    id: 'dimmed' as StatusFilter,
                                    label: t('Přeskočené', 'Skipped'),
                                    count: statusFilterCounts.dimmed,
                                  },
                                ] as const)
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => handleChangeStatusFilter(opt.id)}
                                aria-pressed={statusFilter === opt.id}
                                className={`min-h-[38px] px-2 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer tabular-nums ${
                                  statusFilter === opt.id
                                    ? 'bg-zinc-800 text-zinc-100 font-semibold'
                                    : 'text-zinc-400 hover:text-zinc-200'
                                }`}
                              >
                                {opt.label} ({formatNumber(opt.count)})
                              </button>
                            ))}
                          </div>
                        </div>

                        {(formatFilter !== 'all' || statusFilter !== 'all') && (
                          <button
                            type="button"
                            onClick={handleResetAllFilters}
                            className="w-full min-h-[36px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 text-xs font-medium text-zinc-200 hover:text-white hover:border-zinc-500 transition-colors cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{t('Zrušit všechny filtry', 'Clear all filters')}</span>
                          </button>
                        )}
                      </div>
                    </CollapsibleSettingsRow>
                  </SettingsGroup>

                  {/* Group 2: Queue & Folder Progress Reset */}
                  <SettingsGroup
                    compact
                    label={t('Složka a fronta', 'Folder & queue')}
                  >
                    {/* 5. Active Mode Queue List */}
                    <CollapsibleSettingsRow
                      compact
                      icon={
                        isDeleteMode ? (
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        ) : (
                          <Star className="w-4 h-4" aria-hidden="true" />
                        )
                      }
                      iconTone={isDeleteMode ? 'rose' : 'amber'}
                      title={
                        isDeleteMode
                          ? t('Fronta ke smazání a export', 'Delete queue & export')
                          : t(
                              `Vybrané do „${LIKED_SUBFOLDER_NAME}“`,
                              `Picked for “${LIKED_SUBFOLDER_NAME}”`
                            )
                      }
                      summary={queueSummary}
                      isOpen={openDrawerSection === 'queue'}
                      onToggle={() => toggleDrawerSection('queue')}
                    >
                      {isDeleteMode ? (
                        <div className="space-y-3">
                          {trashFiles.length === 0 ? (
                            <p className="text-xs text-zinc-500 leading-relaxed">
                              {t(
                                'Tažením doleva nebo tlačítkem „Smazat“ zařadíte nepovedené snímky do fronty. Na konci zvolíte přesun do koše nebo trvalé smazání.',
                                'Swipe left or tap “Delete” to queue unwanted shots. At the end, choose whether to move them to Trash or delete permanently.'
                              )}
                            </p>
                          ) : (
                            <div className="space-y-3">
                              <ul className="space-y-2 max-h-[240px] overflow-y-auto pr-1">
                                {trashFiles
                                  .slice(0, pickedVisibleLimit)
                                  .map((file) => {
                                    const thumb =
                                      thumbnailUrlLookup[file.id] ||
                                      getFastPreviewThumbnailUrl(
                                        file.thumbnailLink
                                      );
                                    return (
                                      <li
                                        key={file.id}
                                        className="flex items-center justify-between gap-2.5 rounded-lg bg-[#09090B] border border-rose-500/25 p-2"
                                      >
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const matchedShot =
                                              allOrderedShots.find((s) =>
                                                s.files.some(
                                                  (f) => f.id === file.id
                                                )
                                              );
                                            if (matchedShot) {
                                              if (
                                                statusFilter !== 'all' &&
                                                !filteredShotsById.has(
                                                  matchedShot.id
                                                )
                                              ) {
                                                setStatusFilter('all');
                                              }
                                              setActiveShotId(matchedShot.id);
                                              setIsDrawerOpen(false);
                                            }
                                          }}
                                          className="flex items-center gap-2.5 min-w-0 text-left flex-1 cursor-pointer"
                                        >
                                          <div className="h-9 w-11 shrink-0 overflow-hidden rounded bg-zinc-900 flex items-center justify-center">
                                            {thumb ? (
                                              <img
                                                src={thumb}
                                                alt={file.name}
                                                referrerPolicy="no-referrer"
                                                loading="lazy"
                                                className="h-full w-full object-cover"
                                              />
                                            ) : (
                                              <span className="font-mono text-[10px] text-zinc-500">
                                                {file.fileExtension.toUpperCase()}
                                              </span>
                                            )}
                                          </div>
                                          <div className="min-w-0">
                                            <p className="text-xs font-medium text-zinc-200 truncate">
                                              {file.name}
                                            </p>
                                            <p className="font-mono text-[11px] text-zinc-500 truncate tabular-nums">
                                              {file.fileExtension.toUpperCase()}{' '}
                                              · {formatBytes(file.sizeBytes)}
                                            </p>
                                          </div>
                                        </button>

                                        <button
                                          type="button"
                                          onClick={() => {
                                            const batchId = `${Date.now()}-untrash`;
                                            setRatingsMap((prev) => {
                                              const next = { ...prev };
                                              const targets = pairSelectEnabled
                                                ? activePhotos.filter(
                                                    (p) => p.stem === file.stem
                                                  )
                                                : [file];
                                              for (const p of targets) {
                                                const updated =
                                                  buildUpdatedEntry(
                                                    prev[p.id],
                                                    p,
                                                    { deleteState: 'unrated' },
                                                    batchId
                                                  );
                                                if (updated)
                                                  next[p.id] = updated;
                                                else delete next[p.id];
                                              }
                                              return next;
                                            });
                                          }}
                                          className="shrink-0 px-2 py-1 text-[11px] font-medium text-zinc-400 hover:text-rose-300 cursor-pointer"
                                          title={t(
                                            'Odebrat z fronty mazání',
                                            'Remove from delete queue'
                                          )}
                                        >
                                          {t('Odebrat', 'Remove')}
                                        </button>
                                      </li>
                                    );
                                  })}
                              </ul>

                              {trashFiles.length > pickedVisibleLimit && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPickedVisibleLimit((l) => l + 50)
                                  }
                                  className="w-full py-1.5 text-xs text-rose-400 hover:text-rose-300 cursor-pointer tabular-nums"
                                >
                                  {t(
                                    `Zobrazit dalších ${Math.min(50, trashFiles.length - pickedVisibleLimit)} (zbývá ${formatNumber(trashFiles.length - pickedVisibleLimit)})`,
                                    `Show ${Math.min(50, trashFiles.length - pickedVisibleLimit)} more (${formatNumber(trashFiles.length - pickedVisibleLimit)} left)`
                                  )}
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => {
                                  setIsDrawerOpen(false);
                                  onRequestFinishTrash(
                                    trashFiles,
                                    trashShotsList.length,
                                    thumbnailUrlLookup
                                  );
                                }}
                                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-rose-500 text-white text-sm font-semibold hover:bg-rose-400 transition-colors cursor-pointer tabular-nums"
                              >
                                {t('Smazat vybrané', 'Delete selected')} (
                                {formatNumber(trashShotsList.length)}{' '}
                                {plural(
                                  trashShotsList.length,
                                  ['snímek', 'snímky', 'snímků'],
                                  ['shot', 'shots']
                                )}{' '}
                                / {formatNumber(trashFiles.length)}{' '}
                                {plural(
                                  trashFiles.length,
                                  ['soubor', 'soubory', 'souborů'],
                                  ['file', 'files']
                                )}
                                )
                              </button>
                            </div>
                          )}

                          {/* Google Photos Export Card */}
                          <div className="rounded-xl border border-sky-500/35 bg-sky-500/[0.06] p-3.5 space-y-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-200">
                                <CloudUpload className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                                {t(
                                  'Export do Google Fotek',
                                  'Export to Google Photos'
                                )}
                              </span>
                              {reviewedKeptBytes > 0 && (
                                <span className="font-mono text-[11px] text-sky-300/80 tabular-nums">
                                  {formatBytes(reviewedKeptBytes)}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-zinc-400 leading-relaxed">
                              {reviewedTotalShotCount === 0
                                ? t(
                                    'Zatím nemáte projitou žádnou fotku. Exportuje pouze nesmazané snímky nalevo od poslední projité fotky.',
                                    'No photos reviewed yet. Exports only non-deleted shots to the left of your furthest reviewed photo.'
                                  )
                                : reviewedTotalShotCount <
                                    allOrderedShots.length
                                  ? t(
                                      `Exportuje jen projité nesmazané fotky nalevo (${formatNumber(reviewedKeptShotCount)} z ${formatNumber(reviewedTotalShotCount)} projitých) — zbývajících ${formatNumber(allOrderedShots.length - reviewedTotalShotCount)} neprojitých napravo zůstane nedotčeno.`,
                                      `Exports only reviewed kept photos to the left (${formatNumber(reviewedKeptShotCount)} of ${formatNumber(reviewedTotalShotCount)} reviewed) — ${formatNumber(allOrderedShots.length - reviewedTotalShotCount)} unreviewed shots to the right stay untouched.`
                                    )
                                  : t(
                                      `Celá složka je projitá — připraveno všech ${formatNumber(reviewedKeptShotCount)} nesmazaných snímků.`,
                                      `Full folder reviewed — all ${formatNumber(reviewedKeptShotCount)} kept shots ready.`
                                    )}
                            </p>
                            <button
                              type="button"
                              disabled={reviewedKeptFiles.length === 0}
                              onClick={() => {
                                setIsDrawerOpen(false);
                                onRequestFinishSelection(
                                  reviewedKeptFiles,
                                  reviewedKeptShotCount,
                                  thumbnailUrlLookup,
                                  {
                                    initialDestinationMode: 'google-photos',
                                    selectionKind: 'kept',
                                  }
                                );
                              }}
                              className="w-full min-h-[42px] inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-sky-500 text-zinc-950 text-xs font-semibold hover:bg-sky-400 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed tabular-nums"
                            >
                              <CloudUpload className="w-4 h-4 shrink-0" />
                              <span>
                                {t(
                                  `Vybrat album & nahrát (${formatNumber(reviewedKeptShotCount)})`,
                                  `Choose album & upload (${formatNumber(reviewedKeptShotCount)})`
                                )}
                              </span>
                            </button>
                          </div>
                        </div>
                      ) : pickedFiles.length === 0 ? (
                        <p className="text-xs text-zinc-500 leading-relaxed">
                          {t(
                            `Tažením doprava nebo tlačítkem „Vybrat ★“ označíte snímky do výběru (ostatní fotky v sérii jen zešednou, nesmažou se). Na konci je zkopírujete nebo přesunete do podsložky „${LIKED_SUBFOLDER_NAME}“.`,
                            `Swipe right or tap “Pick ★” to select photos (other shots in a series only dim without being deleted). At the end, copy or move them to the “${LIKED_SUBFOLDER_NAME}” subfolder.`
                          )}
                        </p>
                      ) : (
                        <div className="space-y-3">
                          <ul className="space-y-2 max-h-[240px] overflow-y-auto pr-1">
                            {visiblePickedFiles.map((file) => {
                              const thumb =
                                thumbnailUrlLookup[file.id] ||
                                getFastPreviewThumbnailUrl(file.thumbnailLink);
                              return (
                                <li
                                  key={file.id}
                                  className="flex items-center justify-between gap-2.5 rounded-lg bg-[#09090B] border border-zinc-800/80 p-2"
                                >
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const matchedShot = allOrderedShots.find(
                                        (s) =>
                                          s.files.some((f) => f.id === file.id)
                                      );
                                      if (matchedShot) {
                                        if (
                                          statusFilter !== 'all' &&
                                          !filteredShotsById.has(matchedShot.id)
                                        ) {
                                          setStatusFilter('all');
                                        }
                                        setActiveShotId(matchedShot.id);
                                        setIsDrawerOpen(false);
                                      }
                                    }}
                                    className="flex items-center gap-2.5 min-w-0 text-left flex-1 cursor-pointer"
                                  >
                                    <div className="h-9 w-11 shrink-0 overflow-hidden rounded bg-zinc-900 flex items-center justify-center">
                                      {thumb ? (
                                        <img
                                          src={thumb}
                                          alt={file.name}
                                          referrerPolicy="no-referrer"
                                          loading="lazy"
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <span className="font-mono text-[10px] text-zinc-500">
                                          {file.fileExtension.toUpperCase()}
                                        </span>
                                      )}
                                    </div>
                                    <div className="min-w-0">
                                      <p className="text-xs font-medium text-zinc-200 truncate">
                                        {file.name}
                                      </p>
                                      <p className="font-mono text-[11px] text-zinc-500 truncate tabular-nums">
                                        {file.fileExtension.toUpperCase()} ·{' '}
                                        {formatBytes(file.sizeBytes)}
                                      </p>
                                    </div>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      const batchId = `${Date.now()}-unpick`;
                                      setRatingsMap((prev) => {
                                        const next = { ...prev };
                                        const targets = pairSelectEnabled
                                          ? activePhotos.filter(
                                              (p) => p.stem === file.stem
                                            )
                                          : [file];
                                        for (const p of targets) {
                                          const updated = buildUpdatedEntry(
                                            prev[p.id],
                                            p,
                                            { selectState: 'unrated' },
                                            batchId
                                          );
                                          if (updated) next[p.id] = updated;
                                          else delete next[p.id];
                                        }
                                        return next;
                                      });
                                    }}
                                    className="shrink-0 px-2 py-1 text-[11px] font-medium text-zinc-400 hover:text-amber-300 cursor-pointer"
                                    title={t(
                                      'Odebrat z výběru',
                                      'Remove from picks'
                                    )}
                                  >
                                    {t('Odebrat', 'Remove')}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>

                          {hiddenPickedCount > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setPickedVisibleLimit((l) => l + 50)
                              }
                              className="w-full py-1.5 text-xs text-amber-400 hover:text-amber-300 cursor-pointer tabular-nums"
                            >
                              {t(
                                `Zobrazit dalších ${Math.min(50, hiddenPickedCount)} (zbývá ${formatNumber(hiddenPickedCount)})`,
                                `Show ${Math.min(50, hiddenPickedCount)} more (${formatNumber(hiddenPickedCount)} left)`
                              )}
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              setIsDrawerOpen(false);
                              onRequestFinishSelection(
                                pickedFiles,
                                pickedShotsList.length,
                                thumbnailUrlLookup
                              );
                            }}
                            className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 text-zinc-950 text-sm font-semibold hover:bg-amber-400 transition-colors cursor-pointer tabular-nums"
                          >
                            {t('Dokončit výběr', 'Finish selection')} (
                            {formatNumber(pickedShotsList.length)}{' '}
                            {plural(
                              pickedShotsList.length,
                              ['snímek', 'snímky', 'snímků'],
                              ['shot', 'shots']
                            )}{' '}
                            / {formatNumber(pickedFiles.length)}{' '}
                            {plural(
                              pickedFiles.length,
                              ['soubor', 'soubory', 'souborů'],
                              ['file', 'files']
                            )}
                            )
                          </button>
                        </div>
                      )}
                    </CollapsibleSettingsRow>

                    {/* 6. Progress Reset */}
                    <CollapsibleSettingsRow
                      compact
                      icon={
                        <RotateCcw className="w-4 h-4" aria-hidden="true" />
                      }
                      iconTone="zinc"
                      title={t(
                        'Reset postupu ve složce',
                        'Reset folder progress'
                      )}
                      summary={
                        totalMarkedCount > 0
                          ? plural(
                              totalMarkedCount,
                              ['značka', 'značky', 'značek'],
                              ['mark', 'marks']
                            )
                          : t('Čisté', 'Clean')
                      }
                      isOpen={openDrawerSection === 'reset'}
                      onToggle={() => toggleDrawerSection('reset')}
                    >
                      {resetScopeNotice && (
                        <p className="text-xs font-medium text-emerald-400">
                          {resetScopeNotice}
                        </p>
                      )}

                      <p className="text-[11px] text-zinc-400 leading-relaxed">
                        {t(
                          'Resetuje pouze vaše značky v aplikaci — žádné fotky z lokálního úložiště ani Google Disku se nesmažou.',
                          'Resets only your in-app marks — no photos are deleted from local storage or Google Drive.'
                        )}
                      </p>

                      {isDeleteMode ? (
                        <>
                          {deleteGroup}
                          {selectGroup}
                        </>
                      ) : (
                        <>
                          {selectGroup}
                          {deleteGroup}
                        </>
                      )}

                      <div className="space-y-1.5">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 px-0.5">
                          {t('Série', 'Series')}
                        </p>
                        {renderResetRow(
                          'manual-series',
                          t('Zrušit ruční série', 'Clear manual series'),
                          t(
                            'Rozpustí ručně spojené série. Označení fotek zůstane.',
                            'Ungroups manually created series. Photo ratings stay.'
                          ),
                          manualSeries.length,
                          'neutral'
                        )}
                      </div>

                      <div className="pt-2 border-t border-zinc-800/80 space-y-2">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-rose-400/90 px-0.5">
                          {t('Kompletní reset', 'Full reset')}
                        </p>
                        {!confirmResetAllArmed ? (
                          <button
                            type="button"
                            onClick={() => setConfirmResetAllArmed(true)}
                            className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20 hover:border-rose-500/65 text-xs font-semibold flex items-center justify-between gap-2 transition-colors cursor-pointer"
                          >
                            <span>
                              {t(
                                'Vynulovat úplně vše v této složce',
                                'Reset everything in this folder'
                              )}
                            </span>
                            <RotateCcw className="w-3.5 h-3.5 shrink-0 text-rose-300" />
                          </button>
                        ) : (
                          <div className="rounded-xl border border-rose-500/60 bg-rose-500/15 p-3 space-y-2.5">
                            <p className="text-[11px] text-rose-100 leading-relaxed">
                              {t(
                                'Opravdu vynulovat Výběr, Mazání, ruční série i pozici ve složce? (Soubory fotek zůstanou nedotčené.)',
                                'Reset Select, Delete, manual series, and folder position? (Photo files stay untouched.)'
                              )}
                            </p>
                            <div className="grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => setConfirmResetAllArmed(false)}
                                className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 text-xs font-medium text-zinc-200 hover:text-white cursor-pointer"
                              >
                                {t('Zrušit', 'Cancel')}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handlePartialResetScope('everything')
                                }
                                className="min-h-[36px] px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
                              >
                                {t('Ano, vynulovat', 'Yes, reset all')}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </CollapsibleSettingsRow>
                  </SettingsGroup>
                </div>
              </aside>
            </div>
          );
        })()}

      <SeriesCalibrationModal
        isOpen={isCalibrationOpen}
        shots={allOrderedShots}
        activeShotId={displayedShot?.id || activeShotId}
        accessToken={accessToken}
        fingerprintsMap={fingerprintsMap}
        onAddFingerprints={(updates) => {
          startTransition(() => {
            setFingerprintsMap((prev) => ({ ...prev, ...updates }));
          });
        }}
        sharpMediaMap={sharpMediaMap}
        tempPreviewMap={tempPreviewMap}
        baseSensitivity={similaritySensitivity}
        currentCalibration={customCalibration}
        savedExamples={calibrationExamples}
        onApplyCalibration={(cal, examples) => {
          onUpdateGlobalCalibration({
            calibration: cal,
            examples,
          });
        }}
        onResetCalibration={() => {
          onUpdateGlobalCalibration({
            calibration: null,
            examples: [],
          });
        }}
        onClose={() => setIsCalibrationOpen(false)}
      />

      {/* Share Format Chooser (JPG + RAW pair, or RAW-only in PWA mode) */}
      {shareChooserShot && (() => {
        const jpgFile = shareChooserShot.files.find((f) => !f.isRaw) || null;
        const rawFile = shareChooserShot.files.find((f) => f.isRaw) || null;
        const isRawOnlyChooser = !jpgFile && Boolean(rawFile);
        return (
          <div
            className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm px-3 sm:px-4 modal-safe"
            onClick={() => setShareChooserShot(null)}
          >
            <div
              className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-950 p-4 shadow-2xl space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Share2 className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>{t('Vybrat formát ke sdílení', 'Choose format to share')}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShareChooserShot(null)}
                  aria-label={t('Zavřít', 'Close')}
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-900"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-zinc-400 leading-relaxed">
                {isRawOnlyChooser
                  ? t(
                      'Tento snímek je pouze v RAW. Můžete poslat rychlý JPG náhled nebo originální RAW (např. pro úpravy v editoru).',
                      'This photo is RAW-only. You can share a quick JPG preview or the original RAW file (e.g. for editing).'
                    )
                  : hasNativePhotoEditor
                    ? t(
                        'Tento snímek má k dispozici oba formáty. Který chcete sdílet?',
                        'Both formats are available for this photo. Which one would you like to share?'
                      )
                    : t(
                        'Vyberte, zda chcete sdílet JPG nebo originální RAW (např. pro otevření v editoru).',
                        'Choose whether to share JPG or the original RAW (e.g. to open in an editor).'
                      )}
              </p>
              <div className="space-y-2">
                {jpgFile ? (
                  <button
                    type="button"
                    onClick={() => {
                      setShareChooserShot(null);
                      void executeShareFile(jpgFile, false);
                    }}
                    className="w-full min-h-[48px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-amber-500/45 bg-amber-500/12 text-left hover:bg-amber-500/20 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-amber-200">
                        {t('Sdílet JPG', 'Share JPG')}
                      </div>
                      <div className="text-[11px] text-zinc-400 truncate">
                        {jpgFile.name} · {formatBytes(jpgFile.sizeBytes)}
                      </div>
                    </div>
                    <span className="font-mono text-xs font-semibold text-amber-300 shrink-0">
                      {jpgFile.fileExtension.toUpperCase()}
                    </span>
                  </button>
                ) : rawFile ? (
                  <button
                    type="button"
                    onClick={() => {
                      setShareChooserShot(null);
                      void executeShareFile(rawFile, true);
                    }}
                    className="w-full min-h-[48px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-amber-500/45 bg-amber-500/12 text-left hover:bg-amber-500/20 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-amber-200">
                        {t('Sdílet JPG náhled', 'Share JPG preview')}
                      </div>
                      <div className="text-[11px] text-zinc-400 truncate">
                        {getFileStem(rawFile.name)}.jpg ·{' '}
                        {t('vložený náhled z RAW', 'embedded RAW preview')}
                      </div>
                    </div>
                    <span className="font-mono text-xs font-semibold text-amber-300 shrink-0">
                      JPG
                    </span>
                  </button>
                ) : null}

                {rawFile && (
                  <button
                    type="button"
                    onClick={() => {
                      setShareChooserShot(null);
                      void executeShareFile(rawFile, false);
                    }}
                    className="w-full min-h-[48px] flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-zinc-800 bg-zinc-900/70 text-left hover:border-zinc-600 hover:bg-zinc-900 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-zinc-100">
                        {isRawOnlyChooser
                          ? t('Sdílet originální RAW', 'Share original RAW')
                          : t('Sdílet RAW', 'Share RAW')}
                      </div>
                      <div className="text-[11px] text-zinc-400 truncate">
                        {rawFile.name} · {formatBytes(rawFile.sizeBytes)}
                      </div>
                    </div>
                    <span className="font-mono text-xs font-semibold text-zinc-300 shrink-0">
                      {rawFile.fileExtension.toUpperCase()}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* PWA Ready-to-Share Confirmation Modal (iOS Safari gesture fallback & Save fallback) */}
      {pendingWebShare && (() => {
        const ext = (
          pendingWebShare.file.name.split('.').pop() ||
          (pendingWebShare.isRawOriginal ? 'RAW' : 'JPG')
        ).toUpperCase();
        const isDriveSource =
          !pendingWebShare.sourcePhoto.sourceKind ||
          pendingWebShare.sourcePhoto.sourceKind === 'drive';
        const canShareLink =
          isDriveSource &&
          typeof navigator !== 'undefined' &&
          typeof navigator.share === 'function';
        return (
          <div
            className="fixed inset-0 z-[112] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm px-3 sm:px-4 modal-safe"
            onClick={() => {
              if (!isTriggeringPendingShare) setPendingWebShare(null);
            }}
          >
            <div
              className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-950 p-4 shadow-2xl space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  {pendingWebShare.canShareFiles ? (
                    <Share2 className="w-4 h-4 text-amber-400 shrink-0" />
                  ) : (
                    <Download className="w-4 h-4 text-amber-400 shrink-0" />
                  )}
                  <span>
                    {pendingWebShare.canShareFiles
                      ? t('Soubor je připraven ke sdílení', 'File ready to share')
                      : pendingWebShare.isRawOriginal
                        ? t('Sdílení RAW v prohlížeči', 'Sharing RAW in browser')
                        : t('Uložit fotografii do zařízení', 'Save photo to device')}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={isTriggeringPendingShare}
                  onClick={() => setPendingWebShare(null)}
                  aria-label={t('Zavřít', 'Close')}
                  className="w-8 h-8 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-900 disabled:opacity-40"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800/90 bg-zinc-900/60 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-zinc-100 truncate">
                    {pendingWebShare.file.name}
                  </div>
                  <div className="text-[11px] text-zinc-400 tabular-nums">
                    {formatBytes(pendingWebShare.file.size)}
                  </div>
                </div>
                <span className="font-mono text-xs font-semibold text-amber-300 shrink-0">
                  {ext}
                </span>
              </div>

              <p className="text-xs text-zinc-400 leading-relaxed">
                {pendingWebShare.canShareFiles
                  ? t(
                      'Stahování dokončeno. Klepnutím níže otevřete systémovou nabídku sdílení (AirDrop, Lightroom, Fotky, Soubory…).',
                      'Download complete. Tap below to open the system share sheet (AirDrop, Lightroom, Photos, Files…).'
                    )
                  : pendingWebShare.isRawOriginal
                    ? t(
                        'Tento prohlížeč z bezpečnostních důvodů blokuje přímé sdílení přípony RAW. Můžete uložit originální RAW do zařízení, nebo nasdílet plný JPG náhled.',
                        'This browser blocks direct sharing of RAW file extensions for security reasons. You can save the original RAW to your device or share the full JPG preview.'
                      )
                    : t(
                        'Tento prohlížeč nepodporuje přímé sdílení tohoto formátu. Uložte soubor do zařízení a otevřete jej v editoru.',
                        'This browser does not support direct sharing for this format. Save the file to your device and open it in your editor.'
                      )}
              </p>

              <div className="space-y-2">
                {pendingWebShare.canShareFiles && (
                  <button
                    type="button"
                    disabled={isTriggeringPendingShare}
                    onClick={async () => {
                      const current = pendingWebShare;
                      if (!current || isTriggeringPendingShare) return;
                      // Call navigator.share synchronously before React state updates so iOS/Safari user activation is preserved
                      const sharePromise = tryWebShareFile(current.file, {
                        fromDirectUserGesture: true,
                        precomputedCandidates: current.candidates,
                      });
                      setIsTriggeringPendingShare(true);
                      try {
                        const res = await sharePromise;
                        if (res.status === 'shared' || res.status === 'cancelled') {
                          setPendingWebShare(null);
                        } else if (res.status === 'unsupported') {
                          setPendingWebShare({
                            ...current,
                            canShareFiles: false,
                          });
                        }
                      } finally {
                        setIsTriggeringPendingShare(false);
                      }
                    }}
                    className="w-full min-h-[48px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 text-zinc-950 font-semibold text-sm hover:bg-amber-400 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isTriggeringPendingShare ? (
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    ) : (
                      <Share2 className="w-4 h-4 shrink-0" />
                    )}
                    <span>{t('Otevřít sdílení', 'Open Share Sheet')}</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={isTriggeringPendingShare}
                  onClick={() => {
                    const fileToSave = pendingWebShare.file;
                    downloadWebPhotoFile(fileToSave);
                    setPendingWebShare(null);
                  }}
                  className={
                    pendingWebShare.canShareFiles
                      ? 'w-full min-h-[44px] flex items-center justify-center gap-2 px-4 py-2 rounded-xl border border-zinc-800 bg-zinc-900/70 text-zinc-200 font-medium text-xs hover:bg-zinc-900 hover:border-zinc-700 transition-colors cursor-pointer disabled:opacity-50'
                      : 'w-full min-h-[48px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 text-zinc-950 font-semibold text-sm hover:bg-amber-400 transition-colors cursor-pointer disabled:opacity-50'
                  }
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>
                    {pendingWebShare.isRawOriginal
                      ? t('Uložit originální RAW do zařízení', 'Save original RAW to device')
                      : t('Uložit soubor do zařízení', 'Save file to device')}
                  </span>
                </button>

                {!pendingWebShare.canShareFiles && pendingWebShare.isRawOriginal && (
                  <button
                    type="button"
                    disabled={isTriggeringPendingShare}
                    onClick={() => {
                      const rawPhoto = pendingWebShare.sourcePhoto;
                      setPendingWebShare(null);
                      void executeShareFile(rawPhoto, true);
                    }}
                    className="w-full min-h-[44px] flex items-center justify-center gap-2 px-4 py-2 rounded-xl border border-zinc-800 bg-zinc-900/70 text-zinc-200 font-medium text-xs hover:bg-zinc-900 hover:border-zinc-700 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Share2 className="w-4 h-4 shrink-0 text-amber-400" />
                    <span>{t('Sdílet JPG náhled', 'Share JPG preview')}</span>
                  </button>
                )}

                {!pendingWebShare.canShareFiles &&
                  pendingWebShare.isRawOriginal &&
                  canShareLink && (
                    <button
                      type="button"
                      disabled={isTriggeringPendingShare}
                      onClick={async () => {
                        const rawPhoto = pendingWebShare.sourcePhoto;
                        const linkPromise = tryWebShareDriveLink(rawPhoto);
                        setIsTriggeringPendingShare(true);
                        try {
                          const res = await linkPromise;
                          if (res === 'shared' || res === 'cancelled') {
                            setPendingWebShare(null);
                          }
                        } finally {
                          setIsTriggeringPendingShare(false);
                        }
                      }}
                      className="w-full min-h-[44px] flex items-center justify-center gap-2 px-4 py-2 rounded-xl border border-zinc-800 bg-zinc-900/70 text-zinc-300 font-medium text-xs hover:bg-zinc-900 hover:border-zinc-700 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Share2 className="w-4 h-4 shrink-0" />
                      <span>
                        {t('Sdílet odkaz na Google Disk', 'Share Google Drive link')}
                      </span>
                    </button>
                  )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Default Photo Editor Picker Modal (Android APK only) */}
      {hasNativePhotoEditor && (
        <PhotoEditorPickerModal
          isOpen={isEditorPickerOpen}
          currentEditor={preferredEditor}
          subtitle={
            pendingEditFile
              ? t(
                  `Vyberte výchozí editor (např. Lightroom). Snímek ${pendingEditFile.name} se v něm hned otevře.`,
                  `Choose your default editor (e.g. Lightroom). ${pendingEditFile.name} will open in it right away.`
                )
              : undefined
          }
          onSelect={(editor) => {
            writePreferredPhotoEditor(editor);
            setPreferredEditor(editor);
            const fileToOpen = pendingEditFile;
            setIsEditorPickerOpen(false);
            setPendingEditFile(null);
            if (fileToOpen) {
              void launchFileInEditor(fileToOpen, editor);
            }
          }}
          onClear={() => {
            writePreferredPhotoEditor(null);
            setPreferredEditor(null);
            setIsEditorPickerOpen(false);
            setPendingEditFile(null);
          }}
          onClose={() => {
            setIsEditorPickerOpen(false);
            setPendingEditFile(null);
          }}
        />
      )}

      {/* Unified Delete-mode Finish Quick Action Menu */}
      {isDeleteMode && isDeleteFinishMenuOpen && (
        <div
          className="fixed inset-0 z-[114] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t('Dokončit akci', 'Finish action')}
          onClick={() => setIsDeleteFinishMenuOpen(false)}
        >
          <div
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl border border-zinc-800 bg-[#141417] shadow-2xl overflow-hidden pb-[calc(var(--selectra-safe-bottom)+0.75rem)] sm:pb-0"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sm:hidden flex justify-center pt-2.5 pb-1">
              <div className="w-10 h-1 rounded-full bg-zinc-700" />
            </div>

            <div className="flex items-center justify-between px-5 pt-3 pb-3 border-b border-zinc-800/80">
              <div>
                <h3 className="text-base font-semibold text-white">
                  {t('Co chcete provést?', 'What would you like to do?')}
                </h3>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {t(
                    'Úloha poběží spolehlivě na pozadí — průběh najdete v Menu → Procesy.',
                    'Tasks run reliably in the background — track progress in Menu → Processes.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsDeleteFinishMenuOpen(false)}
                aria-label={t('Zavřít', 'Close')}
                className="min-h-[44px] min-w-[44px] -mr-2 inline-flex items-center justify-center rounded-xl text-zinc-400 hover:text-white hover:bg-zinc-800/80 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 space-y-2">
              <button
                type="button"
                disabled={trashFiles.length === 0}
                onClick={() => {
                  setIsDeleteFinishMenuOpen(false);
                  onRequestFinishTrash(
                    trashFiles,
                    trashShotsList.length,
                    thumbnailUrlLookup
                  );
                }}
                className="w-full min-h-[68px] flex items-center gap-3.5 px-4 py-3.5 rounded-2xl border border-zinc-800/90 bg-zinc-900/75 hover:bg-rose-500/10 hover:border-rose-500/40 active:scale-[0.99] transition-all text-left cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <div className="w-11 h-11 rounded-xl bg-rose-500/15 text-rose-400 flex items-center justify-center shrink-0">
                  <Trash2 className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">
                      {t('Smazat označené', 'Delete marked')}
                    </span>
                    <span className="text-xs font-semibold text-rose-300 tabular-nums shrink-0">
                      {formatNumber(trashShotsList.length)}{' '}
                      {plural(
                        trashShotsList.length,
                        ['snímek', 'snímky', 'snímků'],
                        ['shot', 'shots']
                      )}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-0.5 leading-snug">
                    {trashFiles.length > 0
                      ? t(
                          `Vybrat RAW / JPG a koš nebo trvalé smazání (${formatNumber(trashFiles.length)} ${plural(trashFiles.length, ['soubor', 'soubory', 'souborů'], ['file', 'files'])})`,
                          `Choose RAW / JPG and Trash or permanent delete (${formatNumber(trashFiles.length)} ${plural(trashFiles.length, ['soubor', 'soubory', 'souborů'], ['file', 'files'])})`
                        )
                      : t(
                          'Zatím nemáte žádné fotky označené ke smazání.',
                          'No photos marked for deletion yet.'
                        )}
                  </p>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" aria-hidden="true" />
              </button>

              <button
                type="button"
                disabled={reviewedKeptFiles.length === 0}
                onClick={() => {
                  setIsDeleteFinishMenuOpen(false);
                  onRequestFinishSelection(
                    reviewedKeptFiles,
                    reviewedKeptShotCount,
                    thumbnailUrlLookup,
                    {
                      initialDestinationMode: 'google-photos',
                      selectionKind: 'kept',
                    }
                  );
                }}
                className="w-full min-h-[68px] flex items-center gap-3.5 px-4 py-3.5 rounded-2xl border border-zinc-800/90 bg-zinc-900/75 hover:bg-sky-500/10 hover:border-sky-500/40 active:scale-[0.99] transition-all text-left cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <div className="w-11 h-11 rounded-xl bg-sky-500/15 text-sky-400 flex items-center justify-center shrink-0">
                  <CloudUpload className="w-5 h-5" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">
                      {t('Nahrát na Google Fotky', 'Upload to Google Photos')}
                    </span>
                    <span className="text-xs font-semibold text-sky-300 tabular-nums shrink-0">
                      {formatNumber(reviewedKeptShotCount)}{' '}
                      {plural(
                        reviewedKeptShotCount,
                        ['snímek', 'snímky', 'snímků'],
                        ['shot', 'shots']
                      )}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-0.5 leading-snug">
                    {reviewedKeptFiles.length > 0
                      ? t(
                          `Jen projité nesmazané snímky nalevo (${formatNumber(reviewedKeptFiles.length)} ${plural(reviewedKeptFiles.length, ['soubor', 'soubory', 'souborů'], ['file', 'files'])}) · vybrat album`,
                          `Only reviewed kept shots to the left (${formatNumber(reviewedKeptFiles.length)} ${plural(reviewedKeptFiles.length, ['soubor', 'soubory', 'souborů'], ['file', 'files'])}) · choose album`
                        )
                      : t(
                          'Projděte nejprve alespoň 1 fotku — neprojité napravo se nenahrávají.',
                          'Review at least 1 photo first — unreviewed shots on the right are excluded.'
                        )}
                  </p>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-500 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking Share / Edit status toast */}
      {photoActionNotice && (
        <div
          role="status"
          className={`fixed bottom-20 left-1/2 -translate-x-1/2 z-[115] max-w-[90vw] px-3.5 py-2 rounded-xl border text-xs font-medium shadow-xl backdrop-blur-md flex items-center gap-2 ${
            photoActionNotice.tone === 'error'
              ? 'border-rose-500/50 bg-rose-950/90 text-rose-100'
              : 'border-zinc-700 bg-zinc-900/95 text-zinc-100'
          }`}
        >
          {photoActionNotice.tone !== 'error' && photoActionBusy && (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
          )}
          <span className="truncate">{photoActionNotice.text}</span>
        </div>
      )}
    </section>
  );
};
