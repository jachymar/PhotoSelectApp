import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Cloud,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  Globe,
  HardDrive,
  LogOut,
  Pencil,
  RefreshCw,
  RotateCcw,
  ScanFace,
  Trash2,
  UserCheck,
  Vibrate,
} from 'lucide-react';
import { formatBytes, resolveDriveFolderPath } from '../lib/driveApi';
import {
  PartialResetScope,
  PersistedFolderSummary,
  getPartialResetOptions,
  resetDriveFolderByScope,
} from '../lib/cullPersistence';
import {
  loadAllLocalFolderSummaries,
  resetLocalFolderByScope,
} from '../lib/localPersistence';
import { NativePersistedFolderInfo } from '../lib/localMedia';
import { resolveMeaningfulFolderPath } from '../lib/folderPath';
import { clearMediaCache } from '../lib/rawParser';
import {
  CacheStorageStats,
  clearAllMediaAndSeriesCache,
  getCacheStorageStats,
  purgeCulledDetailPreviewsNow,
} from '../lib/previewCacheDb';
import {
  clearFaceAnalysisCache,
  getFaceCacheStats,
} from '../lib/faceAnalysisCacheDb';
import {
  HapticIntensity,
  HapticSettings,
  isHapticsSupported,
  loadHapticSettings,
  saveHapticSettings,
  triggerHaptic,
} from '../lib/haptics';
import {
  UpdateCheckResult,
  checkForAppUpdate,
  completePendingApkInstall,
  formatApkSizeMb,
  formatCzechReleaseDate,
  getInstalledVersionInfo,
  openReleaseUrlExternally,
  startUpdateDownloadAndInstall,
} from '../lib/appUpdater';
import { APP_VERSION } from '../lib/version';
import { isCapacitorNativeApp } from '../lib/androidNativeBridge';
import { AppLanguage, useI18n } from '../lib/i18n';
import {
  DEFAULT_FACE_ANALYSIS_SETTINGS,
  FaceAnalysisSettings,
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
import { GoogleSignInButton } from './GoogleSignInButton';
import { PhotoEditorPickerModal } from './PhotoEditorPickerModal';
import { PhotoOverlaySettingsPanel } from './PhotoOverlaySettingsPanel';
import { BackgroundProcessesSection } from './BackgroundProcessesSection';
import {
  CollapsibleSettingsRow,
  SettingsGroup,
} from './CollapsibleSettingsRow';
import type { BackgroundTaskItem } from '../lib/backgroundTasks';

interface AppMenuViewProps {
  isAuthenticated: boolean;
  hasDriveToken: boolean;
  accessToken?: string | null;
  userEmail?: string | null;
  rememberedEmail?: string | null;
  isSigningIn: boolean;
  authError: string | null;
  onSignIn: () => void;
  onSwitchGoogleAccount: () => void;
  onSignOut: () => void;
  onNavigateDrive: () => void;
  userId?: string | null;
  driveFolderSummaries?: PersistedFolderSummary[];
  cachedFolderPaths?: Record<string, string>;
  onFolderPathResolved?: (folderId: string, folderPath: string) => void;
  onFolderSummaryUpdated?: (
    folderId: string,
    summary: PersistedFolderSummary | null,
    isDrive: boolean,
    scope: PartialResetScope
  ) => void;
  initialUpdateCheck?: UpdateCheckResult | null;
  onUpdateCheckChange?: (result: UpdateCheckResult) => void;
  backgroundTasks?: BackgroundTaskItem[];
  onCancelBackgroundTask?: (taskId: string) => void;
  onRetryBackgroundTask?: (taskId: string) => void;
  onClearCompletedBackgroundTasks?: () => void;
}

export const AppMenuView: React.FC<AppMenuViewProps> = ({
  isAuthenticated,
  hasDriveToken,
  accessToken = null,
  userEmail,
  rememberedEmail,
  isSigningIn,
  authError,
  onSignIn,
  onSwitchGoogleAccount,
  onSignOut,
  onNavigateDrive,
  userId = null,
  driveFolderSummaries = [],
  cachedFolderPaths = {},
  onFolderPathResolved,
  onFolderSummaryUpdated,
  initialUpdateCheck = null,
  onUpdateCheckChange,
  backgroundTasks = [],
  onCancelBackgroundTask,
  onRetryBackgroundTask,
  onClearCompletedBackgroundTasks,
}) => {
  const { lang, isEn, setLang, t, formatNumber, plural } = useI18n();
  const partialResetOptions = getPartialResetOptions(lang);
  const [confirmMenuResetAll, setConfirmMenuResetAll] = useState(false);

  type MenuSectionId =
    | 'overlay'
    | 'faces'
    | 'haptics'
    | 'editor'
    | 'language'
    | 'account'
    | 'updates'
    | 'reset'
    | 'cache'
    | 'processes';
  const [openSection, setOpenSection] = useState<MenuSectionId | null>(() =>
    authError ? 'account' : null
  );
  const toggleSection = (id: MenuSectionId) => {
    setOpenSection((prev) => (prev === id ? null : id));
  };

  const [haptics, setHaptics] = useState<HapticSettings>(() =>
    loadHapticSettings()
  );
  const hapticsAvailable = isHapticsSupported();
  const [photoOverlay, setPhotoOverlay] = useState<PhotoOverlaySettings>(() =>
    readPhotoOverlaySettings()
  );
  const [faceAnalysis, setFaceAnalysis] = useState<FaceAnalysisSettings>(() =>
    readFaceAnalysisSettings()
  );
  const [faceCacheStats, setFaceCacheStats] = useState<{
    photoCount: number;
    modelCached: boolean;
    modelBytes: number;
  } | null>(null);
  const [isClearingFaceCache, setIsClearingFaceCache] = useState(false);
  const [preferredEditor, setPreferredEditor] =
    useState<PreferredPhotoEditor | null>(() => readPreferredPhotoEditor());
  const [isEditorPickerOpen, setIsEditorPickerOpen] = useState(false);
  const displayEmail = userEmail || rememberedEmail;

  useEffect(() => {
    return subscribePhotoOverlaySettings((next) => {
      setPhotoOverlay(next);
    });
  }, []);

  useEffect(() => {
    return subscribeFaceAnalysisSettings((next) => {
      setFaceAnalysis(next);
    });
  }, []);

  useEffect(() => {
    if (openSection !== 'faces') return;
    let cancelled = false;
    void getFaceCacheStats().then((stats) => {
      if (!cancelled) setFaceCacheStats(stats);
    });
    return () => {
      cancelled = true;
    };
  }, [openSection]);

  const handleUpdatePhotoOverlay = (next: PhotoOverlaySettings) => {
    const saved = writePhotoOverlaySettings(next);
    setPhotoOverlay(saved);
  };

  const handleUpdateFaceAnalysis = (next: FaceAnalysisSettings) => {
    const saved = writeFaceAnalysisSettings(next);
    setFaceAnalysis(saved);
  };

  const handleClearFaceCache = async () => {
    setIsClearingFaceCache(true);
    try {
      await clearFaceAnalysisCache({ includeModel: false });
      const stats = await getFaceCacheStats();
      setFaceCacheStats(stats);
    } finally {
      setIsClearingFaceCache(false);
    }
  };

  const [installedLabel, setInstalledLabel] = useState<string>(APP_VERSION);
  const [installedCode, setInstalledCode] = useState<number | null>(null);
  const [isNativeAndroid, setIsNativeAndroid] = useState<boolean>(() =>
    isCapacitorNativeApp() ||
    Boolean(
      typeof window !== 'undefined' && window.FrameCullNative?.isAvailable?.()
    )
  );
  const [apkSha1, setApkSha1] = useState<string | null>(null);
  const [copiedSha1, setCopiedSha1] = useState<boolean>(false);

  const [updateCheck, setUpdateCheck] = useState<UpdateCheckResult | null>(
    initialUpdateCheck
  );
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [isDownloadingApk, setIsDownloadingApk] = useState(false);
  const [downloadPercent, setDownloadPercent] = useState<number>(0);
  const [needsInstallPermission, setNeedsInstallPermission] = useState(false);
  const [installNotice, setInstallNotice] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  const [cacheStats, setCacheStats] = useState<CacheStorageStats | null>(null);
  const [isLoadingCacheStats, setIsLoadingCacheStats] = useState(true);
  const [isPurgingCulled, setIsPurgingCulled] = useState(false);
  const [isClearingAllCache, setIsClearingAllCache] = useState(false);
  const [confirmClearAllCache, setConfirmClearAllCache] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);
  const [cacheError, setCacheError] = useState<string | null>(null);

  const [localSummaries, setLocalSummaries] = useState<
    PersistedFolderSummary[]
  >([]);
  const [nativeFolders, setNativeFolders] = useState<
    Record<string, NativePersistedFolderInfo>
  >({});
  const [resolvedDrivePaths, setResolvedDrivePaths] = useState<
    Record<string, string>
  >({});
  const attemptedDrivePathIdsRef = useRef<Set<string>>(new Set());
  const [selectedResetFolderKey, setSelectedResetFolderKey] =
    useState<string>('');
  const [isResettingFolderScope, setIsResettingFolderScope] = useState(false);
  const [armedResetScope, setArmedResetScope] =
    useState<PartialResetScope | null>(null);
  const [resetFolderNotice, setResetFolderNotice] = useState<string | null>(
    null
  );
  const [resetFolderNoticeTone, setResetFolderNoticeTone] = useState<
    'success' | 'error'
  >('success');

  useEffect(() => {
    let active = true;
    void loadAllLocalFolderSummaries()
      .then((map) => {
        if (!active) return;
        setLocalSummaries(Object.values(map));
      })
      .catch(() => {
        // Ignore read failure
      });
    if (window.FrameCullNative?.listPersistedFolders) {
      void window.FrameCullNative.listPersistedFolders()
        .then((list) => {
          if (!active) return;
          const map: Record<string, NativePersistedFolderInfo> = {};
          for (const item of list) {
            if (item?.folderId) {
              map[item.folderId] = item;
            }
          }
          setNativeFolders(map);
        })
        .catch(() => {
          // Ignore native read failure
        });
    }
    return () => {
      active = false;
    };
  }, []);

  const combinedResettableFolders = React.useMemo(() => {
    const items: Array<{
      key: string;
      folderId: string;
      folderName: string;
      folderPath?: string;
      isDrive: boolean;
      keepCount: number;
      trashCount: number;
      updatedAtMs: number;
    }> = [];
    const seen = new Set<string>();
    for (const s of localSummaries) {
      const key = `local:${s.folderId}`;
      seen.add(key);
      const nativeRec = nativeFolders[s.folderId];
      items.push({
        key,
        folderId: s.folderId,
        folderName: s.folderName,
        folderPath: resolveMeaningfulFolderPath({
          folderName: s.folderName,
          explicitPath: s.folderPath,
          nativePath: nativeRec?.folderPath,
          nativeDocId: nativeRec?.docId,
          nativeTreeUri: nativeRec?.treeUri,
          cachedPath: cachedFolderPaths[s.folderId],
          lang,
        }),
        isDrive: false,
        keepCount: s.keepCount,
        trashCount: s.trashCount,
        updatedAtMs: s.updatedAtMs,
      });
    }
    for (const s of driveFolderSummaries) {
      if (s.folderId.startsWith('local-') || s.folderId.startsWith('saf-')) {
        continue;
      }
      const key = `drive:${s.folderId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        key,
        folderId: s.folderId,
        folderName: s.folderName,
        folderPath: resolveMeaningfulFolderPath({
          folderName: s.folderName,
          explicitPath: s.folderPath || resolvedDrivePaths[s.folderId],
          cachedPath: cachedFolderPaths[s.folderId],
          lang,
        }),
        isDrive: true,
        keepCount: s.keepCount,
        trashCount: s.trashCount,
        updatedAtMs: s.updatedAtMs,
      });
    }
    return items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }, [
    localSummaries,
    driveFolderSummaries,
    nativeFolders,
    cachedFolderPaths,
    resolvedDrivePaths,
    lang,
  ]);

  useEffect(() => {
    if (!accessToken) return;
    const missingDriveFolders = combinedResettableFolders.filter(
      (f) =>
        f.isDrive &&
        !f.folderPath &&
        !attemptedDrivePathIdsRef.current.has(f.folderId)
    );
    if (missingDriveFolders.length === 0) return;

    const controller = new AbortController();
    let cancelled = false;
    for (const f of missingDriveFolders) {
      attemptedDrivePathIdsRef.current.add(f.folderId);
    }

    void (async () => {
      for (const f of missingDriveFolders) {
        if (cancelled || controller.signal.aborted) break;
        const resolved = await resolveDriveFolderPath(
          accessToken,
          f.folderId,
          controller.signal
        );
        if (cancelled || controller.signal.aborted || !resolved) continue;
        setResolvedDrivePaths((prev) =>
          prev[f.folderId] === resolved
            ? prev
            : { ...prev, [f.folderId]: resolved }
        );
        onFolderPathResolved?.(f.folderId, resolved);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [accessToken, combinedResettableFolders, onFolderPathResolved]);

  const selectedResetFolder = React.useMemo(
    () =>
      combinedResettableFolders.find((f) => f.key === selectedResetFolderKey) ||
      null,
    [combinedResettableFolders, selectedResetFolderKey]
  );

  const folderPathById = React.useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of combinedResettableFolders) {
      if (item.folderPath) {
        map[item.folderId] = item.folderPath;
      }
    }
    return map;
  }, [combinedResettableFolders]);

  useEffect(() => {
    if (
      combinedResettableFolders.length > 0 &&
      !combinedResettableFolders.some((f) => f.key === selectedResetFolderKey)
    ) {
      setSelectedResetFolderKey(combinedResettableFolders[0].key);
    }
  }, [combinedResettableFolders, selectedResetFolderKey]);

  const handleMenuFolderResetScope = async (scope: PartialResetScope) => {
    const target = combinedResettableFolders.find(
      (f) => f.key === selectedResetFolderKey
    );
    if (!target || isResettingFolderScope) return;
    setIsResettingFolderScope(true);
    setResetFolderNotice(null);
    try {
      let updatedSummary: PersistedFolderSummary | null = null;
      if (target.isDrive && userId) {
        updatedSummary = await resetDriveFolderByScope({
          userId,
          folderId: target.folderId,
          folderName: target.folderName,
          scope,
        });
      } else {
        updatedSummary = await resetLocalFolderByScope({
          folderId: target.folderId,
          folderName: target.folderName,
          scope,
        });
        const refreshed = await loadAllLocalFolderSummaries();
        setLocalSummaries(Object.values(refreshed));
      }
      onFolderSummaryUpdated?.(
        target.folderId,
        updatedSummary,
        target.isDrive,
        scope
      );
      const opt = partialResetOptions.find((o) => o.scope === scope);
      setArmedResetScope(null);
      setResetFolderNoticeTone('success');
      setResetFolderNotice(
        `${t('Hotovo', 'Done')} (${target.folderName}): ${opt?.label || scope}`
      );
    } catch (err: unknown) {
      setResetFolderNoticeTone('error');
      setResetFolderNotice(
        err instanceof Error
          ? err.message
          : t(
              'Nepodařilo se vyresetovat vybranou část postupu.',
              'Failed to reset the selected progress scope.'
            )
      );
    } finally {
      setIsResettingFolderScope(false);
    }
  };

  const refreshCacheStats = async () => {
    setIsLoadingCacheStats(true);
    setCacheError(null);
    try {
      const stats = await getCacheStorageStats();
      setCacheStats(stats);
    } catch (err: unknown) {
      setCacheError(
        err instanceof Error
          ? err.message
          : t(
              'Nepodařilo se načíst statistiky mezipaměti.',
              'Failed to load cache statistics.'
            )
      );
    } finally {
      setIsLoadingCacheStats(false);
    }
  };

  useEffect(() => {
    void refreshCacheStats();
  }, []);

  useEffect(() => {
    let active = true;
    void getInstalledVersionInfo().then((info) => {
      if (!active) return;
      setInstalledLabel(info.versionTag);
      setInstalledCode(info.versionCode);
      setIsNativeAndroid(info.isNativeAndroid);
      setApkSha1(info.sha1Fingerprint);
      if (info.hasPendingApk) {
        setNeedsInstallPermission(true);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleCopySha1 = async () => {
    if (!apkSha1) return;
    try {
      await navigator.clipboard.writeText(apkSha1);
      setCopiedSha1(true);
      window.setTimeout(() => setCopiedSha1(false), 2000);
    } catch {
      // Ignore clipboard restrictions
    }
  };

  useEffect(() => {
    if (initialUpdateCheck) {
      setUpdateCheck(initialUpdateCheck);
    }
  }, [initialUpdateCheck]);

  useEffect(() => {
    if (!isNativeAndroid) return;
    if (initialUpdateCheck !== null) return;
    let active = true;
    setIsCheckingUpdate(true);
    void checkForAppUpdate()
      .then((res) => {
        if (!active) return;
        setUpdateCheck(res);
        onUpdateCheckChange?.(res);
      })
      .finally(() => {
        if (active) {
          setIsCheckingUpdate(false);
        }
      });
    return () => {
      active = false;
    };
  }, [initialUpdateCheck, isNativeAndroid, onUpdateCheckChange]);

  const handleCheckUpdates = async () => {
    setIsCheckingUpdate(true);
    setInstallError(null);
    setInstallNotice(null);
    try {
      const res = await checkForAppUpdate();
      setUpdateCheck(res);
      onUpdateCheckChange?.(res);
    } catch (err: unknown) {
      setInstallError(
        err instanceof Error
          ? err.message
          : t(
              'Kontrola aktualizací se nezdařila. Zkuste to znovu.',
              'Update check failed. Please try again.'
            )
      );
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  const handleDownloadAndInstall = async () => {
    if (updateCheck?.status !== 'update_available') return;
    setIsDownloadingApk(true);
    setDownloadPercent(0);
    setInstallError(null);
    setInstallNotice(null);
    try {
      const res = await startUpdateDownloadAndInstall(
        updateCheck.release,
        (prog) => {
          setDownloadPercent(prog.percent);
        }
      );
      if (res.status === 'needs_install_permission') {
        setNeedsInstallPermission(true);
        setInstallNotice(
          t(
            'Povolte v otevřeném nastavení přepínač „Povolit z tohoto zdroje“, vraťte se zpět a klepněte na Dokončit instalaci.',
            'Enable "Allow from this source" in the opened settings, return here, and tap Finish installation.'
          )
        );
      } else if (res.status === 'installer_launched') {
        setNeedsInstallPermission(false);
        setInstallNotice(
          t(
            'Bylo otevřeno systémové okno aktualizace Androidu. Potvrďte tlačítko Aktualizovat.',
            'Android system installer opened. Tap Update to confirm.'
          )
        );
      } else {
        setInstallNotice(
          t(
            'Stahování instalačního souboru Selectra.apk bylo otevřeno v prohlížeči.',
            'Selectra.apk download opened in your browser.'
          )
        );
      }
    } catch (err: unknown) {
      setInstallError(
        err instanceof Error
          ? err.message
          : t(
              'Stažení aktualizace se nezdařilo. Zkuste stažení v prohlížeči.',
              'Update download failed. Try downloading in your browser.'
            )
      );
    } finally {
      setIsDownloadingApk(false);
    }
  };

  const handleCompletePendingInstall = async () => {
    setInstallError(null);
    try {
      const res = await completePendingApkInstall();
      if (!res) return;
      if (res.status === 'needs_install_permission') {
        setInstallNotice(
          t(
            'Nejprve v nastavení Androidu zapněte přepínač „Povolit z tohoto zdroje“ pro aplikaci Selectra.',
            'First enable "Allow from this source" for Selectra in Android settings.'
          )
        );
      } else {
        setNeedsInstallPermission(false);
        setInstallNotice(
          t(
            'Potvrďte aktualizaci v systémovém okně Androidu.',
            'Confirm the update in the Android system dialog.'
          )
        );
      }
    } catch (err: unknown) {
      setInstallError(
        err instanceof Error
          ? err.message
          : t(
              'Nepodařilo se otevřít instalátor staženého balíčku.',
              'Could not open the downloaded package installer.'
            )
      );
    }
  };

  const handleToggleHaptics = () => {
    const next: HapticSettings = {
      ...haptics,
      enabled: !haptics.enabled,
    };
    setHaptics(next);
    saveHapticSettings(next);
    if (next.enabled) {
      triggerHaptic('selection', next);
    }
  };

  const handleSelectIntensity = (intensity: HapticIntensity) => {
    const next: HapticSettings = {
      enabled: true,
      intensity,
    };
    setHaptics(next);
    saveHapticSettings(next);
    triggerHaptic('keep', next);
  };

  const handleSelectLanguage = (nextLang: AppLanguage) => {
    if (nextLang === lang) return;
    setLang(nextLang);
    triggerHaptic('selection', haptics);
  };

  const handlePurgeCulledDetails = async () => {
    setIsPurgingCulled(true);
    setCacheNotice(null);
    setCacheError(null);
    try {
      const deletedCount = await purgeCulledDetailPreviewsNow();
      await refreshCacheStats();
      setCacheNotice(
        deletedCount > 0
          ? isEn
            ? `Freed ${formatNumber(deletedCount)} culled detail ${plural(deletedCount, ['náhled', 'náhledy', 'náhledů'], ['preview', 'previews'])}. Active series and 7-day gallery thumbnails were kept.`
            : `Uvolněno ${formatNumber(deletedCount)} protříděných detailních náhledů. Rozpracované série a 7denní galerie zůstaly zachovány.`
          : t(
              'Žádné protříděné detailní náhledy teď nezabírají místo.',
              'No culled detail previews are currently using storage.'
            )
      );
    } catch (err: unknown) {
      setCacheError(
        err instanceof Error
          ? err.message
          : t(
              'Nepodařilo se uvolnit protříděné detailní náhledy.',
              'Failed to purge culled detail previews.'
            )
      );
    } finally {
      setIsPurgingCulled(false);
    }
  };

  const handleConfirmClearAllCache = async () => {
    setIsClearingAllCache(true);
    setCacheNotice(null);
    setCacheError(null);
    try {
      await clearAllMediaAndSeriesCache();
      clearMediaCache();
      setConfirmClearAllCache(false);
      await refreshCacheStats();
      setCacheNotice(
        t(
          'Celá mezipaměť náhledů a zapamatovaných sérií byla vymazána. Vaše označené výběry a koše zůstaly nedotčené.',
          'All cached previews and remembered series were cleared. Your picks and trash selections remain untouched.'
        )
      );
    } catch (err: unknown) {
      setCacheError(
        err instanceof Error
          ? err.message
          : t(
              'Nepodařilo se vymazat mezipaměť náhledů.',
              'Failed to clear preview cache.'
            )
      );
    } finally {
      setIsClearingAllCache(false);
    }
  };

  useEffect(() => {
    if (authError) {
      setOpenSection('account');
    }
  }, [authError]);

  useEffect(() => {
    if (isDownloadingApk) {
      setOpenSection('updates');
    }
  }, [isDownloadingApk]);

  const overlayFieldCount = [
    photoOverlay.showFileName,
    photoOverlay.showExposure,
    photoOverlay.showFocalLength,
    photoOverlay.showCamera,
    photoOverlay.showLens,
    photoOverlay.showDateTaken,
    photoOverlay.showFileDetails,
  ].filter(Boolean).length;

  const overlaySummary = (() => {
    const histLabel =
      photoOverlay.histogramMode === 'rgb' ? 'RGB' : t('Jas', 'Luma');
    if (overlayFieldCount === 0 && !photoOverlay.showHistogram) {
      return t('Vše skryto', 'All hidden');
    }
    if (overlayFieldCount > 0 && photoOverlay.showHistogram) {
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

  const hapticsSummary = haptics.enabled
    ? `${t('Zapnuto', 'On')} · ${
        haptics.intensity === 'light'
          ? t('Jemná', 'Light')
          : haptics.intensity === 'heavy'
            ? t('Výrazná', 'Strong')
            : t('Střední', 'Medium')
      }`
    : t('Vypnuto', 'Off');

  const accountSummary = authError ? (
    <span className="text-rose-400">
      {t('Vyžaduje pozornost', 'Attention needed')}
    </span>
  ) : isAuthenticated && hasDriveToken ? (
    <span className="text-emerald-400/90">
      {displayEmail
        ? `${displayEmail} · ${t('Připojeno', 'Connected')}`
        : t('Připojeno', 'Connected')}
    </span>
  ) : displayEmail ? (
    `${displayEmail} · ${t('Zapamatován', 'Remembered')}`
  ) : (
    t('Nepřihlášeno', 'Not signed in')
  );

  const updatesSummary = isDownloadingApk ? (
    <span className="text-amber-300 tabular-nums">
      {t('Stahuji aktualizaci…', 'Downloading update…')}{' '}
      {isEn ? `${downloadPercent}%` : `${downloadPercent} %`}
    </span>
  ) : updateCheck?.status === 'update_available' ? (
    <span className="text-amber-300 font-medium">
      {t('Nová verze', 'New version')} {updateCheck.release.tagName}
    </span>
  ) : updateCheck?.status === 'up_to_date' ? (
    <span className="tabular-nums">
      {installedLabel} · {t('aktuální', 'up to date')}
    </span>
  ) : (
    <span className="tabular-nums">
      {installedLabel}
      {installedCode !== null ? ` · Build ${installedCode}` : ''}
    </span>
  );

  const resetSummary =
    combinedResettableFolders.length > 0
      ? plural(
          combinedResettableFolders.length,
          [
            'rozpracovaná složka',
            'rozpracované složky',
            'rozpracovaných složek',
          ],
          ['in-progress folder', 'in-progress folders']
        )
      : t('Žádné rozpracované složky', 'No in-progress folders');

  const cacheSummary =
    isLoadingCacheStats && !cacheStats ? (
      t('Načítám…', 'Loading…')
    ) : (
      <span className="tabular-nums">
        {formatBytes(cacheStats?.totalBytes || 0)}
        {cacheStats && cacheStats.folders.length > 0
          ? ` · ${plural(
              cacheStats.folders.length,
              ['složka', 'složky', 'složek'],
              ['folder', 'folders']
            )}`
          : ''}
      </span>
    );

  return (
    <main className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8 pt-3 sm:pt-5 pb-20 md:pb-12 space-y-4 sm:space-y-5">
      <div className="pb-2.5 sm:pb-4 border-b border-zinc-800/80">
        <h1 className="font-display text-lg sm:text-3xl font-bold tracking-tight text-zinc-50">
          {t('Menu a nastavení', 'Menu & Settings')}
        </h1>
        <p className="hidden sm:block mt-1 text-xs sm:text-sm text-zinc-400">
          {t(
            'Klepněte na libovolnou položku pro rozbalení jejích možností.',
            'Tap any row to expand its options.'
          )}
        </p>
      </div>

      {/* Active / Recent Background Processes shown directly at top when non-empty */}
      {backgroundTasks.length > 0 && (
        <BackgroundProcessesSection
          tasks={backgroundTasks}
          onCancelTask={(id) => onCancelBackgroundTask?.(id)}
          onRetryTask={(id) => onRetryBackgroundTask?.(id)}
          onClearCompleted={() => onClearCompletedBackgroundTasks?.()}
        />
      )}

      {/* Group 1: Display & Controls */}
      <SettingsGroup label={t('Zobrazení a ovládání', 'Display & Controls')}>
        {/* Photo Info Overlay & Histogram */}
        <CollapsibleSettingsRow
          icon={<Eye className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />}
          iconTone="amber"
          title={t(
            'Informace na fotografii a histogram',
            'On-photo info & histogram'
          )}
          summary={overlaySummary}
          isOpen={openSection === 'overlay'}
          onToggle={() => toggleSection('overlay')}
        >
          <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
            {t(
              'Vyberte, jaké údaje a případně živý histogram chcete mít zobrazené přímo na fotce při prohlížení ve Swipe Studiu i na celé obrazovce.',
              'Choose which metadata fields and optional live histogram appear directly on the photo while browsing in Swipe Studio and fullscreen.'
            )}
          </p>
          <PhotoOverlaySettingsPanel
            settings={photoOverlay}
            onChange={handleUpdatePhotoOverlay}
          />
        </CollapsibleSettingsRow>

        {/* Group Photo Face Analysis */}
        <CollapsibleSettingsRow
          icon={<ScanFace className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />}
          iconTone={faceAnalysis.showFaceBoxes ? 'amber' : 'zinc'}
          title={t('Analýza skupinových fotek', 'Group photo face analysis')}
          summary={
            lang === 'en'
              ? `Blink threshold: ${faceAnalysis.blinkThreshold.toFixed(2)}`
              : `Práh mrknutí: ${faceAnalysis.blinkThreshold.toFixed(2).replace('.', ',')}`
          }
          isOpen={openSection === 'faces'}
          onToggle={() => toggleSection('faces')}
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="menu-blink-threshold"
                  className="text-xs sm:text-sm font-medium text-zinc-200"
                >
                  {t('Práh citlivosti pro zavřené oči', 'Closed-eye blink threshold')}
                </label>
                <span className="px-2 py-0.5 rounded-md border border-amber-500/40 bg-amber-500/15 font-mono text-xs font-semibold text-amber-200 tabular-nums">
                  {lang === 'en'
                    ? faceAnalysis.blinkThreshold.toFixed(2)
                    : faceAnalysis.blinkThreshold.toFixed(2).replace('.', ',')}
                </span>
              </div>
              <input
                id="menu-blink-threshold"
                type="range"
                min={0.15}
                max={0.75}
                step={0.05}
                value={faceAnalysis.blinkThreshold}
                onChange={(e) =>
                  handleUpdateFaceAnalysis({
                    ...faceAnalysis,
                    blinkThreshold: normalizeBlinkThreshold(e.target.value),
                  })
                }
                className="w-full accent-amber-500 cursor-pointer"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                <span>
                  {t(
                    'Nižší = přísnější detekce přivřených očí · Vyšší = jen zcela zavřené oči',
                    'Lower = stricter detection · Higher = only fully closed eyes'
                  )}
                </span>
                {faceAnalysis.blinkThreshold !== DEFAULT_FACE_ANALYSIS_SETTINGS.blinkThreshold && (
                  <button
                    type="button"
                    onClick={() =>
                      handleUpdateFaceAnalysis({
                        ...faceAnalysis,
                        blinkThreshold: DEFAULT_FACE_ANALYSIS_SETTINGS.blinkThreshold,
                      })
                    }
                    className="px-2.5 py-1 rounded-lg border border-zinc-700 bg-[#09090B] text-zinc-200 hover:border-amber-400/60 hover:text-amber-200 font-medium cursor-pointer"
                  >
                    {t('Výchozí (0,45)', 'Default (0.45)')}
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-zinc-800/80">
              <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
                {t(
                  'Zobrazit barevné rámečky přes obličeje (zelený = OK, červený = zavřené oči, žlutý = mimo / rozmazaný).',
                  'Show color-coded face boxes (green = OK, red = blink, yellow = away / blurry).'
                )}
              </p>
              <button
                type="button"
                aria-pressed={faceAnalysis.showFaceBoxes}
                onClick={() =>
                  handleUpdateFaceAnalysis({
                    ...faceAnalysis,
                    showFaceBoxes: !faceAnalysis.showFaceBoxes,
                  })
                }
                className={`min-h-[42px] w-full sm:w-auto px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  faceAnalysis.showFaceBoxes
                    ? 'bg-amber-500 text-zinc-950'
                    : 'border border-zinc-700 bg-[#09090B] text-zinc-300'
                }`}
              >
                <ScanFace className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  {faceAnalysis.showFaceBoxes ? t('Zapnuto', 'On') : t('Vypnuto', 'Off')}
                </span>
              </button>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-zinc-800/80 text-xs text-zinc-400">
              <div className="space-y-0.5 tabular-nums">
                <p>
                  {t('Uložené výsledky:', 'Cached analyses:')}{' '}
                  <span className="text-zinc-200 font-medium">
                    {faceCacheStats ? formatNumber(faceCacheStats.photoCount) : '…'}
                  </span>
                </p>
                <p>
                  {t('Lokální model MediaPipe:', 'Local MediaPipe model:')}{' '}
                  <span className="text-zinc-200 font-medium">
                    {!faceCacheStats
                      ? '…'
                      : faceCacheStats.modelCached
                        ? `${t('stažen', 'cached')} (${formatBytes(faceCacheStats.modelBytes)})`
                        : t('stáhne se až při prvním spuštění', 'downloads on first run')}
                  </span>
                </p>
              </div>
              <button
                type="button"
                disabled={isClearingFaceCache || !faceCacheStats || faceCacheStats.photoCount === 0}
                onClick={() => void handleClearFaceCache()}
                className="min-h-[38px] px-3 py-1.5 rounded-xl border border-zinc-700 bg-[#09090B] text-xs font-medium text-zinc-200 hover:border-rose-500/60 hover:text-rose-200 transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
              >
                {isClearingFaceCache
                  ? t('Mažu…', 'Clearing…')
                  : t('Vymazat cache výsledků', 'Clear analysis cache')}
              </button>
            </div>
          </div>
        </CollapsibleSettingsRow>

        {/* Swipe Haptics */}
        <CollapsibleSettingsRow
          icon={<Vibrate className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />}
          iconTone={haptics.enabled ? 'amber' : 'zinc'}
          title={t('Vibrace při swipování', 'Swipe haptics')}
          summary={hapticsSummary}
          isOpen={openSection === 'haptics'}
          onToggle={() => toggleSection('haptics')}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
            <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
              {hapticsAvailable
                ? t(
                    'Jemná haptická odezva zařízení při označení fotky, návratu zpět a přepnutí záložky.',
                    'Subtle tactile feedback when rating a photo, undoing, or switching tabs.'
                  )
                : t(
                    'Nastavení se použije na zařízeních Android s podporou vibrací.',
                    'Applies on Android devices with vibration support.'
                  )}
            </p>
            <button
              type="button"
              onClick={handleToggleHaptics}
              aria-pressed={haptics.enabled}
              className={`min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                haptics.enabled
                  ? 'bg-amber-500 text-zinc-950'
                  : 'border border-zinc-700 bg-[#09090B] text-zinc-300'
              }`}
            >
              <Vibrate className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {haptics.enabled ? t('Zapnuto', 'On') : t('Vypnuto', 'Off')}
              </span>
            </button>
          </div>

          {haptics.enabled && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-zinc-300">
                {t('Intenzita vibrací', 'Vibration intensity')}
              </p>
              <div
                className="grid grid-cols-3 sm:flex items-center gap-1 p-1 rounded-xl border border-zinc-800 bg-[#09090B] w-full sm:w-fit"
                role="group"
                aria-label={t('Intenzita vibrací', 'Vibration intensity')}
              >
                {(
                  [
                    { id: 'light', label: t('Jemná', 'Light') },
                    { id: 'medium', label: t('Střední', 'Medium') },
                    { id: 'heavy', label: t('Výrazná', 'Strong') },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectIntensity(opt.id)}
                    className={`min-h-[38px] px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer text-center ${
                      haptics.intensity === opt.id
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
        </CollapsibleSettingsRow>

        {/* Default Photo Editor (Android APK only) */}
        {isNativeAndroid && (
          <CollapsibleSettingsRow
            icon={<Pencil className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />}
            iconTone={preferredEditor ? 'amber' : 'zinc'}
            title={t('Výchozí editor fotek', 'Default photo editor')}
            summary={
              preferredEditor
                ? preferredEditor.label
                : t('Nenastaveno', 'Not set')
            }
            isOpen={openSection === 'editor'}
            onToggle={() => toggleSection('editor')}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
              <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed min-w-0">
                {preferredEditor
                  ? t(
                      `Tlačítko tužky u otevřené fotky odešle RAW (nebo JPG, pokud RAW není) přímo do aplikace ${preferredEditor.label}.`,
                      `The pencil button on an open photo sends RAW (or JPG if no RAW exists) directly to ${preferredEditor.label}.`
                    )
                  : t(
                      'Vyberte aplikaci (např. Lightroom), která se má otevírat po klepnutí na ikonu tužky u fotografie.',
                      'Choose an app (e.g. Lightroom) to open when tapping the pencil button on a photo.'
                    )}
              </p>
              <button
                type="button"
                onClick={() => setIsEditorPickerOpen(true)}
                className={`min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-normal sm:whitespace-nowrap text-center shrink-0 cursor-pointer ${
                  preferredEditor
                    ? 'border border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                    : 'bg-amber-500 text-zinc-950 hover:bg-amber-400'
                }`}
              >
                <Pencil className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>
                  {preferredEditor
                    ? t(`Změnit (${preferredEditor.label})`, `Change (${preferredEditor.label})`)
                    : t('Vybrat editor', 'Choose editor')}
                </span>
              </button>
            </div>
          </CollapsibleSettingsRow>
        )}

        {/* Language */}
        <CollapsibleSettingsRow
          icon={<Globe className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />}
          iconTone="zinc"
          title={t('Jazyk aplikace', 'Language')}
          summary={lang === 'cs' ? 'Čeština' : 'English'}
          isOpen={openSection === 'language'}
          onToggle={() => toggleSection('language')}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs sm:text-sm text-zinc-400">
              {t(
                'Přepnutí jazyka se projeví okamžitě v celé aplikaci.',
                'Switch the interface language immediately across the app.'
              )}
            </p>
            <div
              className="grid grid-cols-2 gap-1 p-1 rounded-xl border border-zinc-800 bg-[#09090B] w-full sm:w-auto shrink-0"
              role="group"
              aria-label={t('Výběr jazyka', 'Choose language')}
            >
              <button
                type="button"
                onClick={() => handleSelectLanguage('cs')}
                aria-pressed={lang === 'cs'}
                className={`min-h-[40px] px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  lang === 'cs'
                    ? 'bg-amber-500 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                Čeština
              </button>
              <button
                type="button"
                onClick={() => handleSelectLanguage('en')}
                aria-pressed={lang === 'en'}
                className={`min-h-[40px] px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  lang === 'en'
                    ? 'bg-amber-500 text-zinc-950'
                    : 'text-zinc-400 hover:text-zinc-100'
                }`}
              >
                English
              </button>
            </div>
          </div>
        </CollapsibleSettingsRow>
      </SettingsGroup>

      {/* Group 2: Account & App Updates */}
      <SettingsGroup label={t('Účet a aktualizace', 'Account & Updates')}>
        {/* Google Account & Google Drive */}
        <CollapsibleSettingsRow
          icon={
            isAuthenticated || displayEmail ? (
              <UserCheck className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
            ) : (
              <Cloud className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
            )
          }
          iconTone={
            authError
              ? 'rose'
              : isAuthenticated && hasDriveToken
                ? 'emerald'
                : 'zinc'
          }
          statusDot={authError ? 'rose' : null}
          title={t('Google účet a Google Drive', 'Google Account & Google Drive')}
          summary={accountSummary}
          isOpen={openSection === 'account'}
          onToggle={() => toggleSection('account')}
        >
          <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
            {isAuthenticated && hasDriveToken
              ? t(
                  'Přihlášení je aktivní a zapamatované. Můžete otevírat složky na Google Drive, ukládat výběr do složky Liked i synchronizovat postup mezi zařízeními.',
                  'Signed in and remembered. Open Google Drive folders, save picks to your Liked folder, and sync progress across devices.'
                )
              : displayEmail
                ? t(
                    'Váš Google účet je v aplikaci zapamatován. Jedním klepnutím obnovíte přístup ke složkám Google Drive.',
                    'Your Google account is remembered. Tap once to reconnect access to your Google Drive folders.'
                  )
                : t(
                    'Přihlaste se ke svému Google účtu. Aplikace si přihlášení zapamatuje, abyste měli své složky a rozpracovaný výběr vždy po ruce.',
                    'Sign in with Google to keep your Drive folders and culling progress synced across devices.'
                  )}
          </p>

          {displayEmail && (
            <div className="py-2.5 border-y border-zinc-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-3 text-xs sm:text-sm">
              <span className="text-zinc-400 shrink-0">
                {t('Zapamatovaný účet', 'Remembered account')}
              </span>
              <span className="font-medium text-zinc-100 break-all sm:truncate">
                {displayEmail}
              </span>
            </div>
          )}

          {authError && (
            <p role="alert" className="text-xs text-rose-400 leading-relaxed">
              {authError}
            </p>
          )}

          {apkSha1 && (!hasDriveToken || Boolean(authError)) && (
            <div className="rounded-xl border border-zinc-800 bg-[#09090B] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
              <div className="min-w-0 space-y-0.5">
                <p className="text-[11px] text-zinc-400">
                  {t(
                    'Otisk podpisu této nainstalované APK (SHA-1)',
                    'Installed APK signing fingerprint (SHA-1)'
                  )}
                </p>
                <p className="font-mono text-xs text-zinc-100 break-all select-all">
                  {apkSha1}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopySha1()}
                className="min-h-[40px] sm:min-h-[38px] w-full sm:w-auto px-3 py-1.5 rounded-lg border border-zinc-700 bg-[#141417] text-xs font-medium text-zinc-200 hover:border-zinc-500 hover:text-white inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
              >
                {copiedSha1 ? (
                  <>
                    <Check
                      className="w-3.5 h-3.5 text-emerald-400"
                      aria-hidden="true"
                    />
                    <span>{t('Zkopírováno', 'Copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{t('Kopírovat', 'Copy')}</span>
                  </>
                )}
              </button>
            </div>
          )}

          {isAuthenticated && hasDriveToken ? (
            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 sm:gap-2.5">
              <button
                type="button"
                onClick={onNavigateDrive}
                className="min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl bg-zinc-100 text-zinc-950 text-sm font-semibold hover:bg-white transition-colors text-center whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer"
              >
                {t('Otevřít Google Drive', 'Open Google Drive')}
              </button>
              <button
                type="button"
                onClick={onSwitchGoogleAccount}
                disabled={isSigningIn}
                className="min-h-[44px] w-full sm:w-auto px-3.5 py-2 rounded-xl border border-zinc-700 bg-[#09090B] text-zinc-200 text-sm font-medium hover:border-zinc-500 hover:text-white transition-colors inline-flex items-center justify-center gap-2 whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{t('Přepnout účet', 'Switch account')}</span>
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="min-h-[44px] w-full sm:w-auto px-3.5 py-2 rounded-xl border border-zinc-800 text-zinc-400 text-sm font-medium hover:text-rose-300 hover:border-rose-500/40 transition-colors inline-flex items-center justify-center gap-2 whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{t('Odhlásit se', 'Sign out')}</span>
              </button>
            </div>
          ) : displayEmail ? (
            <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 sm:gap-2.5">
              <button
                type="button"
                onClick={onSignIn}
                disabled={isSigningIn}
                className="min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl bg-zinc-100 text-zinc-950 text-sm font-semibold hover:bg-white transition-colors text-center whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                {isSigningIn
                  ? t('Připojuji Drive…', 'Connecting Drive…')
                  : t('Pokračovat s tímto účtem', 'Continue with this account')}
              </button>
              <button
                type="button"
                onClick={onSwitchGoogleAccount}
                disabled={isSigningIn}
                className="min-h-[44px] w-full sm:w-auto px-3.5 py-2 rounded-xl border border-zinc-700 bg-[#09090B] text-zinc-200 text-sm font-medium hover:border-zinc-500 transition-colors text-center whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                {t('Jiný účet', 'Other account')}
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="min-h-[44px] w-full sm:w-auto px-3.5 py-2 rounded-xl border border-zinc-800 text-zinc-400 text-sm font-medium hover:text-rose-300 transition-colors text-center whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer"
              >
                {t('Zapomenout účet', 'Forget account')}
              </button>
            </div>
          ) : (
            <div className="pt-1">
              <GoogleSignInButton
                onClick={onSignIn}
                loading={isSigningIn}
                label={t('Přihlásit se přes Google', 'Sign in with Google')}
              />
            </div>
          )}
        </CollapsibleSettingsRow>

        {/* In-App APK Updates (Android APK) / Version Info */}
        <CollapsibleSettingsRow
          icon={
            <Download className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
          }
          iconTone={
            updateCheck?.status === 'update_available' ? 'amber' : 'zinc'
          }
          statusDot={
            updateCheck?.status === 'update_available' ? 'amber' : null
          }
          title={
            isNativeAndroid
              ? t('Aktualizace aplikace', 'App updates')
              : t('Verze aplikace', 'App version')
          }
          summary={updatesSummary}
          isOpen={openSection === 'updates'}
          onToggle={() => toggleSection('updates')}
        >
          {isNativeAndroid ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-400 tabular-nums">
                <span>
                  {t('Nainstalováno', 'Installed')} {installedLabel}
                </span>
                {installedCode !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Build {installedCode}</span>
                  </>
                )}
              </div>

              {updateCheck?.status === 'update_available' && (
                <div className="py-3 border-y border-zinc-800/80 space-y-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm font-semibold text-amber-300">
                      {t('Je dostupná nová verze', 'New version available')}{' '}
                      {updateCheck.release.tagName}
                    </p>
                    <div className="flex items-center gap-1.5 text-xs text-zinc-400 tabular-nums">
                      {updateCheck.release.apkSizeBytes > 0 && (
                        <span>
                          {formatApkSizeMb(
                            updateCheck.release.apkSizeBytes,
                            lang
                          )}
                        </span>
                      )}
                      {updateCheck.release.publishedAt && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {formatCzechReleaseDate(
                              updateCheck.release.publishedAt,
                              lang
                            )}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  {updateCheck.release.releaseNotes && (
                    <p className="text-xs text-zinc-400 leading-relaxed line-clamp-3">
                      {updateCheck.release.releaseNotes}
                    </p>
                  )}
                </div>
              )}

              {updateCheck?.status === 'up_to_date' && (
                <p className="text-sm text-emerald-400">
                  {isEn
                    ? `You are on the latest available version (${updateCheck.latestTag}).`
                    : `Používáte nejnovější dostupnou verzi (${updateCheck.latestTag}).`}
                </p>
              )}

              {updateCheck?.status === 'no_release' && (
                <p className="text-xs text-zinc-400 leading-relaxed">
                  {t(
                    'Zatím není k dispozici žádné publikované vydání aktualizace.',
                    'No published update is available yet.'
                  )}
                </p>
              )}

              {updateCheck?.status === 'error' && (
                <p role="alert" className="text-xs text-rose-400">
                  {updateCheck.message}
                </p>
              )}

              {installError && (
                <p role="alert" className="text-xs text-rose-400">
                  {installError}
                </p>
              )}

              {installNotice && (
                <p className="text-xs text-zinc-300 leading-relaxed">
                  {installNotice}
                </p>
              )}

              {isDownloadingApk && (
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-xs text-zinc-300 tabular-nums">
                    <span>
                      {t(
                        'Stahuji aktualizaci Selectra.apk…',
                        'Downloading Selectra.apk update…'
                      )}
                    </span>
                    <span>
                      {isEn ? `${downloadPercent}%` : `${downloadPercent} %`}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full w-full bg-amber-400 origin-left transition-transform duration-150"
                      style={{
                        transform: `scaleX(${Math.max(0.03, Math.min(1, downloadPercent / 100))})`,
                      }}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 sm:gap-2.5">
                {updateCheck?.status === 'update_available' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleDownloadAndInstall()}
                      disabled={isDownloadingApk}
                      className="min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl bg-amber-500 text-zinc-950 text-sm font-semibold hover:bg-amber-400 transition-colors inline-flex items-center justify-center gap-2 text-center whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>
                        {isDownloadingApk
                          ? t('Stahuji balíček…', 'Downloading package…')
                          : `${t('Stáhnout a aktualizovat', 'Download & update')} (${updateCheck.release.tagName})`}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        void openReleaseUrlExternally(
                          updateCheck.release.browserDownloadUrl ||
                            updateCheck.release.htmlUrl
                        )
                      }
                      className="min-h-[44px] w-full sm:w-auto px-3.5 py-2 rounded-xl border border-zinc-700 bg-[#09090B] text-zinc-200 text-sm font-medium hover:border-zinc-500 transition-colors inline-flex items-center justify-center gap-2 text-center whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <ExternalLink
                        className="w-4 h-4 shrink-0"
                        aria-hidden="true"
                      />
                      <span>
                        {t('Stáhnout v prohlížeči', 'Download in browser')}
                      </span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleCheckUpdates()}
                    disabled={isCheckingUpdate || isDownloadingApk}
                    className="min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl bg-zinc-100 text-zinc-950 text-sm font-semibold hover:bg-white transition-colors inline-flex items-center justify-center gap-2 text-center whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-4 h-4 shrink-0 ${isCheckingUpdate ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>
                      {isCheckingUpdate
                        ? t('Kontroluji aktualizace…', 'Checking for updates…')
                        : t('Zkontrolovat aktualizace', 'Check for updates')}
                    </span>
                  </button>
                )}

                {updateCheck?.status === 'update_available' &&
                  !isDownloadingApk && (
                    <button
                      type="button"
                      onClick={() => void handleCheckUpdates()}
                      disabled={isCheckingUpdate}
                      className="min-h-[44px] w-full sm:w-auto px-3.5 py-2 rounded-xl border border-zinc-800 text-zinc-400 text-sm font-medium hover:text-zinc-200 transition-colors text-center whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {t('Zkontrolovat znovu', 'Check again')}
                    </button>
                  )}

                {needsInstallPermission && !isDownloadingApk && (
                  <button
                    type="button"
                    onClick={() => void handleCompletePendingInstall()}
                    className="min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl border border-amber-500/60 bg-amber-500/10 text-amber-200 text-sm font-semibold hover:bg-amber-500/20 transition-colors text-center whitespace-normal sm:whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {t(
                      'Dokončit instalaci stažené verze',
                      'Finish installing downloaded update'
                    )}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-4 text-xs sm:text-sm">
              <span className="text-zinc-400">
                {t('Aktuální verze', 'Current version')}
              </span>
              <span className="font-mono font-semibold text-zinc-100 tabular-nums">
                {installedLabel}
              </span>
            </div>
          )}
        </CollapsibleSettingsRow>
      </SettingsGroup>

      {/* Group 3: Data, Storage & Processes */}
      <SettingsGroup label={t('Správa dat a údržba', 'Data & Maintenance')}>
        {/* Granular Progress Reset for In-Progress Folders */}
        <CollapsibleSettingsRow
          icon={<RotateCcw className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />}
          iconTone="zinc"
          title={t('Reset postupu ve složkách', 'Reset folder progress')}
          summary={resetSummary}
          isOpen={openSection === 'reset'}
          onToggle={() => toggleSection('reset')}
        >
          <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
            {t(
              'Vyberte rozpracovanou složku z lokálního úložiště nebo Google Drive a vynulujte jen konkrétní část hodnocení (přeskočené, vybrané ★, smazané, ruční série nebo úplně vše).',
              'Choose an in-progress folder from local storage or Google Drive and reset only a specific part (skipped, picked ★, trash, manual series, or everything).'
            )}
          </p>

          {combinedResettableFolders.length === 0 ? (
            <p className="text-xs text-zinc-500">
              {t(
                'Zatím nemáte žádnou rozpracovanou složku s uloženým postupem.',
                'You have no in-progress folders with saved progress yet.'
              )}
            </p>
          ) : (
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="selectra-reset-folder-select"
                  className="block text-xs font-medium text-zinc-300"
                >
                  {t('Rozpracovaná složka', 'In-progress folder')}
                </label>
                <select
                  id="selectra-reset-folder-select"
                  value={selectedResetFolderKey}
                  onChange={(e) => {
                    setSelectedResetFolderKey(e.target.value);
                    setResetFolderNotice(null);
                    setConfirmMenuResetAll(false);
                    setArmedResetScope(null);
                  }}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-zinc-700 bg-[#09090B] text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
                >
                  {combinedResettableFolders.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.folderName}
                      {f.folderPath ? ` — ${f.folderPath}` : ''} (
                      {f.isDrive
                        ? 'Google Drive'
                        : t('Lokální úložiště', 'Local storage')}{' '}
                      · ★ {f.keepCount} · {t('Smazat', 'Delete')} {f.trashCount})
                    </option>
                  ))}
                </select>
                {selectedResetFolder?.folderPath && (
                  <p
                    title={selectedResetFolder.folderPath}
                    className="text-xs text-zinc-400 leading-snug break-words pt-0.5"
                  >
                    {selectedResetFolder.folderPath}
                  </p>
                )}
              </div>

              {resetFolderNotice && (
                <p
                  role={resetFolderNoticeTone === 'error' ? 'alert' : undefined}
                  className={`text-xs font-medium ${
                    resetFolderNoticeTone === 'error'
                      ? 'text-rose-400'
                      : 'text-emerald-400'
                  }`}
                >
                  {resetFolderNotice}
                </p>
              )}

              <p className="text-xs text-zinc-400 leading-relaxed">
                {t(
                  'Resetuje jen značky v aplikaci — fotky v lokálním úložišti ani na Google Disku se nesmažou.',
                  'Resets only your in-app marks — no photos are deleted from local storage or Google Drive.'
                )}
              </p>

              {/* Grouped reset options */}
              <div className="space-y-4">
                {(
                  [
                    {
                      heading: t('Režim Výběr ★', 'Select ★ mode'),
                      headingClass: 'text-amber-300/85',
                      scopes: [
                        'skipped',
                        'selected',
                        'all-select',
                      ] as PartialResetScope[],
                    },
                    {
                      heading: t('Režim Mazání', 'Delete mode'),
                      headingClass: 'text-rose-300/85',
                      scopes: [
                        'trashed',
                        'all-delete',
                      ] as PartialResetScope[],
                    },
                    {
                      heading: t('Série', 'Series'),
                      headingClass: 'text-zinc-400',
                      scopes: ['manual-series'] as PartialResetScope[],
                    },
                  ] as const
                ).map((group) => (
                  <div key={group.heading} className="space-y-2">
                    <p
                      className={`text-[11px] font-semibold uppercase tracking-wider ${group.headingClass}`}
                    >
                      {group.heading}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {group.scopes.map((scope) => {
                        const opt = partialResetOptions.find(
                          (o) => o.scope === scope
                        );
                        if (!opt) return null;
                        const isModeWide =
                          scope === 'all-select' || scope === 'all-delete';
                        const requiresConfirm =
                          scope === 'selected' ||
                          scope === 'all-select' ||
                          scope === 'trashed' ||
                          scope === 'all-delete' ||
                          scope === 'manual-series';
                        const isArmed =
                          requiresConfirm && armedResetScope === opt.scope;
                        if (isArmed) {
                          return (
                            <div
                              key={opt.scope}
                              className="min-h-[44px] px-3.5 py-2.5 rounded-xl border border-rose-500/60 bg-rose-500/12 space-y-2"
                            >
                              <p className="text-xs font-semibold text-rose-100">
                                {t('Potvrdit reset?', 'Confirm reset?')}{' '}
                                <span className="font-normal text-rose-200/90">
                                  ({opt.label})
                                </span>
                              </p>
                              <div className="grid grid-cols-2 gap-2">
                                <button
                                  type="button"
                                  disabled={isResettingFolderScope}
                                  onClick={() => setArmedResetScope(null)}
                                  className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 text-xs font-medium text-zinc-200 hover:text-white cursor-pointer disabled:opacity-50"
                                >
                                  {t('Zrušit', 'Cancel')}
                                </button>
                                <button
                                  type="button"
                                  disabled={isResettingFolderScope}
                                  onClick={() => {
                                    setArmedResetScope(null);
                                    void handleMenuFolderResetScope(opt.scope);
                                  }}
                                  className="min-h-[38px] px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                                >
                                  {t('Resetovat', 'Reset')}
                                </button>
                              </div>
                            </div>
                          );
                        }
                        return (
                          <button
                            key={opt.scope}
                            type="button"
                            disabled={isResettingFolderScope}
                            onClick={() => {
                              setConfirmMenuResetAll(false);
                              if (requiresConfirm) {
                                setArmedResetScope(opt.scope);
                                return;
                              }
                              setArmedResetScope(null);
                              void handleMenuFolderResetScope(opt.scope);
                            }}
                            className={`min-h-[44px] px-3.5 py-2.5 rounded-xl border text-left transition-colors cursor-pointer flex items-start justify-between gap-2.5 disabled:opacity-50 ${
                              isModeWide
                                ? 'border-amber-500/30 bg-amber-500/[0.06] text-zinc-100 hover:border-amber-500/55 hover:bg-amber-500/12'
                                : 'border-zinc-800 bg-[#09090B] text-zinc-200 hover:border-zinc-600 hover:text-white'
                            }`}
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold">
                                {opt.label}
                              </p>
                              <p className="mt-0.5 text-[11px] text-zinc-400 leading-snug">
                                {opt.description}
                              </p>
                            </div>
                            <RotateCcw
                              className="w-4 h-4 mt-0.5 shrink-0 text-zinc-400"
                              aria-hidden="true"
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}

                {/* Full folder reset with 2-step confirmation */}
                <div className="pt-3 border-t border-zinc-800/80 space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-rose-400/90">
                    {t('Kompletní reset složky', 'Full folder reset')}
                  </p>
                  {!confirmMenuResetAll ? (
                    <button
                      type="button"
                      disabled={isResettingFolderScope}
                      onClick={() => setConfirmMenuResetAll(true)}
                      className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20 hover:border-rose-500/65 text-xs font-semibold flex items-center justify-between gap-2.5 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <span>
                        {t(
                          'Vynulovat úplně vše v této složce',
                          'Reset everything in this folder'
                        )}
                      </span>
                      <RotateCcw className="w-4 h-4 shrink-0 text-rose-300" />
                    </button>
                  ) : (
                    <div className="rounded-xl border border-rose-500/60 bg-rose-500/15 p-3.5 space-y-2.5">
                      <p className="text-xs text-rose-100 leading-relaxed">
                        {t(
                          'Opravdu vynulovat Výběr, Mazání, ruční série i pozici pro vybranou složku?',
                          'Reset Select, Delete, manual series, and resume position for the selected folder?'
                        )}
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={isResettingFolderScope}
                          onClick={() => setConfirmMenuResetAll(false)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-zinc-700 bg-zinc-900 text-xs font-medium text-zinc-200 hover:text-white cursor-pointer"
                        >
                          {t('Zrušit', 'Cancel')}
                        </button>
                        <button
                          type="button"
                          disabled={isResettingFolderScope}
                          onClick={() => {
                            setConfirmMenuResetAll(false);
                            void handleMenuFolderResetScope('everything');
                          }}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer"
                        >
                          {t('Ano, vynulovat', 'Yes, reset all')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </CollapsibleSettingsRow>

        {/* Cache Storage, Retention Rules & Remembered Series */}
        <CollapsibleSettingsRow
          icon={<Database className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />}
          iconTone="zinc"
          title={t('Úložiště a paměť sérií', 'Cache & series memory')}
          summary={cacheSummary}
          isOpen={openSection === 'cache'}
          onToggle={() => toggleSection('cache')}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed min-w-0">
              {t(
                'Přehled uložených náhledů v zařízení a automatických lhůt pro plynulé třídění bez zbytečného zpomalování.',
                'Overview of cached previews on this device and automatic retention for fast, smooth culling.'
              )}
            </p>
            <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
              <span className="font-mono text-base font-semibold text-amber-300 tabular-nums">
                {isLoadingCacheStats && !cacheStats
                  ? '…'
                  : formatBytes(cacheStats?.totalBytes || 0)}
              </span>
              <button
                type="button"
                onClick={() => void refreshCacheStats()}
                disabled={isLoadingCacheStats}
                aria-label={t('Přepočítat využité místo', 'Recalculate storage')}
                className="min-h-[44px] min-w-[44px] rounded-xl border border-zinc-800 bg-[#09090B] text-zinc-400 hover:text-zinc-100 hover:border-zinc-700 inline-flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-4 h-4 ${isLoadingCacheStats ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-zinc-800/90 bg-[#09090B] p-3.5 space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-zinc-400">
                {t('Detailní náhledy', 'Detail previews')}
              </p>
              <p className="font-mono text-base font-semibold text-zinc-100 tabular-nums">
                {formatBytes(cacheStats?.detailBytes || 0)}
              </p>
              <p className="text-xs text-zinc-400 tabular-nums">
                {cacheStats
                  ? isEn
                    ? `${cacheStats.detailUnculledCount} active · ${cacheStats.detailCulledPendingCount} expiring (24h)`
                    : `${cacheStats.detailUnculledCount} aktivních · ${cacheStats.detailCulledPendingCount} čeká na smazání (24 h)`
                  : t('Načítám…', 'Loading…')}
              </p>
            </div>

            <div className="rounded-xl border border-zinc-800/90 bg-[#09090B] p-3.5 space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-zinc-400">
                {t('Nízkokvalitní galerie', 'Gallery thumbnails')}
              </p>
              <p className="font-mono text-base font-semibold text-zinc-100 tabular-nums">
                {formatBytes(cacheStats?.microThumbBytes || 0)}
              </p>
              <p className="text-xs text-zinc-400 tabular-nums">
                {cacheStats
                  ? isEn
                    ? `${formatNumber(cacheStats.microThumbCount)} micro thumbs · kept 7d`
                    : `${formatNumber(cacheStats.microThumbCount)} mikro-náhledů · 7 dní po dotřídění`
                  : t('Načítám…', 'Loading…')}
              </p>
            </div>

            <div className="rounded-xl border border-zinc-800/90 bg-[#09090B] p-3.5 space-y-1">
              <p className="text-[11px] uppercase tracking-wider text-zinc-400">
                {t('Zapamatované série', 'Remembered series')}
              </p>
              <p className="font-mono text-base font-semibold text-zinc-100 tabular-nums">
                {formatBytes(cacheStats?.seriesMemoryBytes || 0)}
              </p>
              <p className="text-xs text-zinc-400 tabular-nums">
                {cacheStats
                  ? isEn
                    ? `${cacheStats.seriesFolderCount} ${plural(cacheStats.seriesFolderCount, ['složka', 'složky', 'složek'], ['folder', 'folders'])} · ${cacheStats.rememberedSeriesTotalCount} series`
                    : `${cacheStats.seriesFolderCount} složek · ${cacheStats.rememberedSeriesTotalCount} sérií`
                  : t('Načítám…', 'Loading…')}
              </p>
            </div>
          </div>

          {cacheStats?.browserQuotaBytes !== null &&
            cacheStats?.browserQuotaBytes !== undefined && (
              <p className="text-xs text-zinc-400 tabular-nums">
                {t('Celková kvóta úložiště aplikace:', 'Total app storage quota:')}{' '}
                <span className="text-zinc-200 font-medium">
                  {formatBytes(cacheStats.browserUsageBytes || 0)}
                </span>{' '}
                {t('z', 'of')}{' '}
                <span className="text-zinc-200 font-medium">
                  {formatBytes(cacheStats.browserQuotaBytes)}
                </span>
                .
              </p>
            )}

          <div className="rounded-xl border border-zinc-800/90 bg-[#09090B] p-3.5 sm:p-4 space-y-2 text-xs text-zinc-300 leading-relaxed">
            <div className="flex items-center gap-2 text-zinc-100 font-medium">
              <Database
                className="w-4 h-4 text-amber-400 shrink-0"
                aria-hidden="true"
              />
              <span>
                {t(
                  'Jak Selectra spravuje mezipaměť a kolik zabírá místa',
                  'How Selectra manages cache and storage'
                )}
              </span>
            </div>
            {isEn ? (
              <>
                <p className="text-zinc-400">
                  ·{' '}
                  <strong className="text-zinc-200 font-medium">
                    Active series (~180–450 KB / shot):
                  </strong>{' '}
                  loaded detail previews in unculled series stay cached and
                  preload ahead smoothly. Once a shot is rated (pick or trash),
                  its detail preview is cleared automatically after{' '}
                  <strong className="text-zinc-200 font-medium">24 hours</strong>.
                </p>
                <p className="text-zinc-400">
                  ·{' '}
                  <strong className="text-zinc-200 font-medium">
                    Gallery micro-thumbnails (~2.5–4 KB / shot):
                  </strong>{' '}
                  1,000 photos take only around{' '}
                  <strong className="text-zinc-200 font-medium">2.5–4 MB</strong>{' '}
                  and stay cached for{' '}
                  <strong className="text-zinc-200 font-medium">
                    7 days after culling
                  </strong>{' '}
                  for instant grid and filmstrip browsing.
                </p>
                <p className="text-zinc-400">
                  ·{' '}
                  <strong className="text-zinc-200 font-medium">
                    Series & fingerprint memory (~0.2–0.6 MB per 1,000 shots):
                  </strong>{' '}
                  detected series layouts stay cached for{' '}
                  <strong className="text-zinc-200 font-medium">
                    7 days after culling
                  </strong>{' '}
                  so folders open without re-scanning.
                </p>
              </>
            ) : (
              <>
                <p className="text-zinc-400">
                  ·{' '}
                  <strong className="text-zinc-200 font-medium">
                    Rozpracované série (~180–450 KB / snímek):
                  </strong>{' '}
                  načtené detailní náhledy v neprotříděných sériích zůstávají v
                  paměti a přednačítají se plynule dopředu. Po označení fotky
                  (výběr nebo koš) se detailní náhled automaticky uvolní za{' '}
                  <strong className="text-zinc-200 font-medium">24 hodin</strong>.
                </p>
                <p className="text-zinc-400">
                  ·{' '}
                  <strong className="text-zinc-200 font-medium">
                    Nízkokvalitní náhledy galerie (~2,5–4 KB / snímek):
                  </strong>{' '}
                  tisíc fotografií zabere jen přibližně{' '}
                  <strong className="text-zinc-200 font-medium">2,5–4 MB</strong>{' '}
                  a zůstávají uložené{' '}
                  <strong className="text-zinc-200 font-medium">
                    7 dní po dotřídění
                  </strong>{' '}
                  složky pro okamžité prohlížení mřížky a spodní lišty.
                </p>
                <p className="text-zinc-400">
                  ·{' '}
                  <strong className="text-zinc-200 font-medium">
                    Paměť sérií a otisků (~0,2–0,6 MB na 1 000 snímků):
                  </strong>{' '}
                  rozložení sérií se ukládá na{' '}
                  <strong className="text-zinc-200 font-medium">
                    7 dní po dotřídění
                  </strong>
                  , aby se série při návratu nemusely znovu hledat.
                </p>
              </>
            )}
          </div>

          {cacheStats && cacheStats.folders.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-zinc-300">
                {t('Uložené složky v mezipaměti', 'Cached folders')} (
                {cacheStats.folders.length})
              </p>
              <div className="divide-y divide-zinc-800/80 rounded-xl border border-zinc-800/90 bg-[#09090B] overflow-hidden">
                {cacheStats.folders.slice(0, 6).map((f) => {
                  const folderTotal =
                    f.detailBytes + f.microThumbBytes + f.seriesMemoryBytes;
                  const nativeRec = nativeFolders[f.folderId];
                  const folderPath =
                    folderPathById[f.folderId] ||
                    resolveMeaningfulFolderPath({
                      folderName: f.folderName,
                      explicitPath: resolvedDrivePaths[f.folderId],
                      nativePath: nativeRec?.folderPath,
                      nativeDocId: nativeRec?.docId,
                      nativeTreeUri: nativeRec?.treeUri,
                      cachedPath: cachedFolderPaths[f.folderId],
                      lang,
                    });
                  return (
                    <div
                      key={f.folderId}
                      className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-zinc-200 break-words sm:truncate">
                          {f.folderName}
                        </p>
                        {folderPath && (
                          <p
                            title={folderPath}
                            className="text-[11px] text-zinc-400 leading-snug break-words mt-0.5"
                          >
                            {folderPath}
                          </p>
                        )}
                        <p
                          className={`text-[11px] tabular-nums ${
                            folderPath ? 'text-zinc-500 mt-0.5' : 'text-zinc-400'
                          }`}
                        >
                          {f.isFolderCulled
                            ? t('Dotříděno (7d paměť)', 'Culled (7d cache)')
                            : t('Rozpracovaná', 'In progress')}
                          {f.seriesCount > 0
                            ? ` · ${f.seriesCount} ${t('sérií', 'series')}`
                            : ''}
                          {f.microThumbCount > 0
                            ? ` · ${f.microThumbCount} ${t('náhledů', 'thumbs')}`
                            : ''}
                        </p>
                      </div>
                      <span className="font-mono text-xs text-zinc-300 tabular-nums shrink-0">
                        {formatBytes(folderTotal)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {cacheError && (
            <p role="alert" className="text-xs font-medium text-rose-400 leading-relaxed">
              {cacheError}
            </p>
          )}

          {cacheNotice && (
            <p className="text-xs text-amber-300 leading-relaxed">
              {cacheNotice}
            </p>
          )}

          <div className="pt-1 flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 sm:gap-2.5">
            <button
              type="button"
              onClick={() => void handlePurgeCulledDetails()}
              disabled={
                isPurgingCulled ||
                (cacheStats?.detailCulledPendingCount || 0) === 0
              }
              className="min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl border border-zinc-700 bg-[#09090B] text-zinc-200 text-xs font-semibold hover:border-zinc-500 transition-colors inline-flex items-center justify-center gap-2 text-center whitespace-normal sm:whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Trash2
                className="w-4 h-4 text-zinc-400 shrink-0"
                aria-hidden="true"
              />
              <span>
                {isPurgingCulled
                  ? t('Uvolňuji…', 'Clearing…')
                  : t('Uvolnit protříděné náhledy', 'Free culled previews')}
              </span>
            </button>

            {!confirmClearAllCache ? (
              <button
                type="button"
                onClick={() => setConfirmClearAllCache(true)}
                disabled={
                  isClearingAllCache || (cacheStats?.totalBytes || 0) === 0
                }
                className="min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl border border-zinc-800 text-zinc-400 text-xs font-medium hover:text-rose-300 hover:border-rose-500/40 transition-colors text-center whitespace-normal sm:whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {t('Vymazat celou mezipaměť', 'Clear all cache')}
              </button>
            ) : (
              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => void handleConfirmClearAllCache()}
                  disabled={isClearingAllCache}
                  className="min-h-[44px] w-full sm:w-auto px-4 py-2 rounded-xl bg-rose-500 text-white text-xs font-semibold hover:bg-rose-400 transition-colors text-center whitespace-normal sm:whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  {isClearingAllCache
                    ? t('Mažu…', 'Clearing…')
                    : t('Potvrdit smazání mezipaměti', 'Confirm clear cache')}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAllCache(false)}
                  className="min-h-[44px] w-full sm:w-auto px-3 py-2 rounded-xl border border-zinc-700 text-zinc-300 text-xs font-medium hover:text-white cursor-pointer"
                >
                  {t('Zrušit', 'Cancel')}
                </button>
              </div>
            )}
          </div>
        </CollapsibleSettingsRow>

        {/* Idle Background Processes row (when no active/completed tasks exist) */}
        {backgroundTasks.length === 0 && (
          <CollapsibleSettingsRow
            id="menu-processes-section"
            icon={
              <Activity className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
            }
            iconTone="zinc"
            title={t('Procesy na pozadí', 'Background processes')}
            summary={t('Žádné aktivní procesy', 'No active processes')}
            isOpen={openSection === 'processes'}
            onToggle={() => toggleSection('processes')}
          >
            <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
              {t(
                'Nahrávání na Google Fotky, mazání i přenosy souborů poběží automaticky na pozadí a jejich průběh uvidíte přímo tady.',
                'Google Photos uploads, deletions, and file transfers run automatically in the background and will appear here.'
              )}
            </p>
          </CollapsibleSettingsRow>
        )}
      </SettingsGroup>

      {/* Compact About Footer */}
      <section
        aria-label={t('O aplikaci', 'About')}
        className="rounded-2xl border border-zinc-800/75 bg-[#141417]/75 px-3.5 py-3 sm:px-5 sm:py-3.5 flex items-center gap-3"
      >
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-800/80 text-zinc-300">
          <HardDrive className="w-4 h-4" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-semibold text-zinc-200 break-words">
            {t(
              'Selectra · Lokální a cloudové třídění',
              'Selectra · Local & Cloud Culling'
            )}
          </p>
          <p className="text-[11px] sm:text-xs text-zinc-400 tabular-nums break-words">
            {t('Verze', 'Version')} {installedLabel} ·{' '}
            {t(
              'Offline čtení RAW (CR3, CR2, NEF, ARW, DNG)',
              'Offline RAW preview (CR3, CR2, NEF, ARW, DNG)'
            )}
          </p>
        </div>
      </section>

      {isNativeAndroid && (
        <PhotoEditorPickerModal
          isOpen={isEditorPickerOpen}
          currentEditor={preferredEditor}
          onSelect={(editor) => {
            writePreferredPhotoEditor(editor);
            setPreferredEditor(editor);
            setIsEditorPickerOpen(false);
          }}
          onClear={() => {
            writePreferredPhotoEditor(null);
            setPreferredEditor(null);
            setIsEditorPickerOpen(false);
          }}
          onClose={() => setIsEditorPickerOpen(false)}
        />
      )}
    </main>
  );
};
