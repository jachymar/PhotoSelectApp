import {
  CustomVisualCalibration,
  DEFAULT_SIMILARITY_THRESHOLD_PCT,
  SimilaritySensitivity,
  VisualCalibrationExample,
  VisualSimilarityMetrics,
  fitVisualCalibration,
} from './visualSimilarity';

const FILMSTRIP_SERIES_ENABLED_KEY = 'selectra_filmstrip_series_enabled_v1';
const GLOBAL_CALIBRATION_STATE_KEY = 'selectra_global_series_calibration_v1';
const LEGACY_CUSTOM_CALIBRATION_KEY = 'selectra_custom_visual_calibration_v1';
const PREFERRED_PHOTO_EDITOR_KEY = 'selectra_preferred_photo_editor_v1';

const MAX_TOTAL_EXAMPLES = 60;
const MAX_SAME_EXAMPLES = 35;
const MAX_DIFF_EXAMPLES = 25;

export type CalibrationMode = 'auto' | 'manual';

export interface PreferredPhotoEditor {
  packageName: string;
  label: string;
}

export interface GlobalCalibrationState {
  baseSensitivity: SimilaritySensitivity;
  calibrationMode: CalibrationMode;
  manualThresholdPct: number;
  calibration: CustomVisualCalibration | null;
  examples: VisualCalibrationExample[];
  updatedAtMs: number;
}

export function readFilmstripSeriesEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(FILMSTRIP_SERIES_ENABLED_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function writeFilmstripSeriesEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(
      FILMSTRIP_SERIES_ENABLED_KEY,
      enabled ? '1' : '0'
    );
  } catch {
    // Ignore storage quota errors
  }
}

function sanitizeMetrics(raw: unknown): VisualSimilarityMetrics | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<VisualSimilarityMetrics>;
  if (
    typeof r.score !== 'number' ||
    typeof r.structSim !== 'number' ||
    typeof r.centerSim !== 'number' ||
    typeof r.edgeSim !== 'number' ||
    typeof r.spatialColorSim !== 'number' ||
    typeof r.centerColorSim !== 'number' ||
    typeof r.meanLumaDiff !== 'number'
  ) {
    return null;
  }
  return {
    score: r.score,
    structSim: r.structSim,
    centerSim: r.centerSim,
    edgeSim: r.edgeSim,
    spatialColorSim: r.spatialColorSim,
    centerColorSim: r.centerColorSim,
    histSim: typeof r.histSim === 'number' ? r.histSim : 0,
    meanLumaDiff: r.meanLumaDiff,
    incompatible: Boolean(r.incompatible),
  };
}

export function sanitizeCalibrationExamples(
  raw: unknown
): VisualCalibrationExample[] {
  if (!Array.isArray(raw)) return [];
  const deduped = new Map<string, VisualCalibrationExample>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const ex = item as Partial<VisualCalibrationExample>;
    if (
      typeof ex.pairKey !== 'string' ||
      !ex.pairKey ||
      typeof ex.idA !== 'string' ||
      typeof ex.idB !== 'string' ||
      (ex.label !== 'same' && ex.label !== 'different')
    ) {
      continue;
    }
    const metrics = sanitizeMetrics(ex.metrics);
    if (!metrics || metrics.incompatible) continue;
    deduped.delete(ex.pairKey);
    deduped.set(ex.pairKey, {
      pairKey: ex.pairKey.slice(0, 256),
      idA: ex.idA.slice(0, 200),
      idB: ex.idB.slice(0, 200),
      label: ex.label,
      metrics,
    });
  }
  return capBalancedExamples(Array.from(deduped.values()));
}

function capBalancedExamples(
  list: VisualCalibrationExample[]
): VisualCalibrationExample[] {
  const sames = list.filter((e) => e.label === 'same').slice(-MAX_SAME_EXAMPLES);
  const diffs = list
    .filter((e) => e.label === 'different')
    .slice(-MAX_DIFF_EXAMPLES);
  const merged = [...sames, ...diffs];
  return merged.slice(-MAX_TOTAL_EXAMPLES);
}

export function sanitizeCustomCalibration(
  raw: unknown
): CustomVisualCalibration | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Partial<CustomVisualCalibration>;
  if (
    typeof c.minScore !== 'number' ||
    typeof c.minStruct !== 'number' ||
    typeof c.minCenter !== 'number' ||
    typeof c.minEdge !== 'number' ||
    typeof c.minSpatialColor !== 'number' ||
    typeof c.minCenterColor !== 'number' ||
    typeof c.maxMeanLumaDiff !== 'number'
  ) {
    return null;
  }
  return {
    minScore: c.minScore,
    minStruct: c.minStruct,
    minCenter: c.minCenter,
    minEdge: c.minEdge,
    minSpatialColor: c.minSpatialColor,
    minCenterColor: c.minCenterColor,
    maxMeanLumaDiff: c.maxMeanLumaDiff,
    sameCount: Math.max(0, Math.round(Number(c.sameCount) || 0)),
    differentCount: Math.max(0, Math.round(Number(c.differentCount) || 0)),
    accuracyPct: Math.max(0, Math.min(100, Math.round(Number(c.accuracyPct) || 0))),
    updatedAt: Number(c.updatedAt) || Date.now(),
  };
}

export function normalizeBaseSensitivity(
  raw: unknown
): SimilaritySensitivity {
  if (raw === 'strict' || raw === 'balanced' || raw === 'loose') return raw;
  return 'balanced';
}

export function normalizeCalibrationMode(raw: unknown): CalibrationMode {
  return raw === 'manual' ? 'manual' : 'auto';
}

export function normalizeManualThresholdPct(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_SIMILARITY_THRESHOLD_PCT;
  return Math.max(45, Math.min(95, Math.round(num)));
}

export function readPreferredPhotoEditor(): PreferredPhotoEditor | null {
  try {
    const raw = window.localStorage.getItem(PREFERRED_PHOTO_EDITOR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PreferredPhotoEditor>;
    if (
      typeof parsed.packageName === 'string' &&
      parsed.packageName.trim() &&
      typeof parsed.label === 'string' &&
      parsed.label.trim()
    ) {
      return {
        packageName: parsed.packageName.trim(),
        label: parsed.label.trim(),
      };
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export function writePreferredPhotoEditor(
  editor: PreferredPhotoEditor | null
): void {
  try {
    if (!editor || !editor.packageName.trim()) {
      window.localStorage.removeItem(PREFERRED_PHOTO_EDITOR_KEY);
      return;
    }
    window.localStorage.setItem(
      PREFERRED_PHOTO_EDITOR_KEY,
      JSON.stringify({
        packageName: editor.packageName.trim(),
        label: editor.label.trim() || editor.packageName.trim(),
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function readGlobalCalibrationState(): GlobalCalibrationState {
  try {
    const raw = window.localStorage.getItem(GLOBAL_CALIBRATION_STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<GlobalCalibrationState>;
      const baseSensitivity = normalizeBaseSensitivity(parsed.baseSensitivity);
      const calibrationMode = normalizeCalibrationMode(parsed.calibrationMode);
      const manualThresholdPct = normalizeManualThresholdPct(
        parsed.manualThresholdPct
      );
      const examples = sanitizeCalibrationExamples(parsed.examples);
      const calibration = sanitizeCustomCalibration(parsed.calibration);
      return {
        baseSensitivity,
        calibrationMode,
        manualThresholdPct,
        calibration,
        examples,
        updatedAtMs: Number(parsed.updatedAtMs) || 0,
      };
    }

    // One-time migration from legacy v1 custom calibration storage key
    const legacyRaw = window.localStorage.getItem(LEGACY_CUSTOM_CALIBRATION_KEY);
    if (legacyRaw) {
      const legacyCal = sanitizeCustomCalibration(JSON.parse(legacyRaw));
      if (legacyCal) {
        const migrated: GlobalCalibrationState = {
          baseSensitivity: 'balanced',
          calibrationMode: 'auto',
          manualThresholdPct: DEFAULT_SIMILARITY_THRESHOLD_PCT,
          calibration: legacyCal,
          examples: [],
          updatedAtMs: legacyCal.updatedAt || Date.now(),
        };
        writeGlobalCalibrationState(migrated);
        return migrated;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return {
    baseSensitivity: 'balanced',
    calibrationMode: 'auto',
    manualThresholdPct: DEFAULT_SIMILARITY_THRESHOLD_PCT,
    calibration: null,
    examples: [],
    updatedAtMs: 0,
  };
}

export function writeGlobalCalibrationState(state: GlobalCalibrationState): void {
  try {
    const clean: GlobalCalibrationState = {
      baseSensitivity: normalizeBaseSensitivity(state.baseSensitivity),
      calibrationMode: normalizeCalibrationMode(state.calibrationMode),
      manualThresholdPct: normalizeManualThresholdPct(state.manualThresholdPct),
      calibration: sanitizeCustomCalibration(state.calibration),
      examples: sanitizeCalibrationExamples(state.examples),
      updatedAtMs: Number(state.updatedAtMs) || Date.now(),
    };
    window.localStorage.setItem(
      GLOBAL_CALIBRATION_STATE_KEY,
      JSON.stringify(clean)
    );
    if (clean.calibration) {
      window.localStorage.setItem(
        LEGACY_CUSTOM_CALIBRATION_KEY,
        JSON.stringify(clean.calibration)
      );
    } else {
      window.localStorage.removeItem(LEGACY_CUSTOM_CALIBRATION_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function appendContinuousCalibrationFeedback(params: {
  currentState: GlobalCalibrationState;
  newExamples: VisualCalibrationExample[];
  baseSensitivityOverride?: SimilaritySensitivity;
}): GlobalCalibrationState {
  const { currentState, newExamples, baseSensitivityOverride } = params;
  const baseSensitivity = normalizeBaseSensitivity(
    baseSensitivityOverride ?? currentState.baseSensitivity
  );
  const combined = new Map<string, VisualCalibrationExample>();
  for (const ex of currentState.examples) {
    combined.set(ex.pairKey, ex);
  }
  for (const ex of newExamples) {
    if (ex.metrics.incompatible) continue;
    combined.delete(ex.pairKey);
    combined.set(ex.pairKey, ex);
  }
  const mergedExamples = capBalancedExamples(Array.from(combined.values()));
  const fitted =
    mergedExamples.length > 0
      ? fitVisualCalibration(mergedExamples, baseSensitivity)
      : currentState.calibration;

  const nextState: GlobalCalibrationState = {
    baseSensitivity,
    calibrationMode: normalizeCalibrationMode(currentState.calibrationMode),
    manualThresholdPct: normalizeManualThresholdPct(
      currentState.manualThresholdPct
    ),
    calibration: fitted || currentState.calibration,
    examples: mergedExamples,
    updatedAtMs: Date.now(),
  };
  writeGlobalCalibrationState(nextState);
  return nextState;
}

const PHOTO_OVERLAY_SETTINGS_KEY = 'selectra_photo_overlay_settings_v1';
const PHOTO_OVERLAY_SETTINGS_EVENT = 'selectra:photo-overlay-settings-changed';

export type HistogramDisplayMode = 'rgb' | 'luma';
export type HistogramSize = 'compact' | 'normal';
export type ExposureFormatStyle = 'full' | 'compact';
export type FocalLengthFormat = 'full' | 'compact';
export type CameraNameFormat = 'full' | 'short';
export type LensNameFormat = 'full' | 'short';
export type ResolutionFormat = 'pixels' | 'megapixels';

export interface PhotoOverlaySettings {
  showFileName: boolean;
  fileShowIndex: boolean;
  fileShowName: boolean;
  fileShowExtension: boolean;
  fileShowPairBadge: boolean;

  showExposure: boolean;
  exposureShowAperture: boolean;
  exposureShowShutter: boolean;
  exposureShowIso: boolean;
  exposureStyle: ExposureFormatStyle;

  showFocalLength: boolean;
  focalLengthFormat: FocalLengthFormat;

  showCamera: boolean;
  cameraFormat: CameraNameFormat;

  showLens: boolean;
  lensFormat: LensNameFormat;

  showDateTaken: boolean;
  dateShowDate: boolean;
  dateShowYear: boolean;
  dateShowTime: boolean;
  dateShowSeconds: boolean;

  showFileDetails: boolean;
  detailsShowFormat: boolean;
  detailsShowSize: boolean;
  detailsShowResolution: boolean;
  detailsResolutionFormat: ResolutionFormat;

  showHistogram: boolean;
  histogramMode: HistogramDisplayMode;
  histogramSize: HistogramSize;
  histogramShowClipping: boolean;
}

export const DEFAULT_PHOTO_OVERLAY_SETTINGS: PhotoOverlaySettings = {
  showFileName: true,
  fileShowIndex: true,
  fileShowName: true,
  fileShowExtension: true,
  fileShowPairBadge: true,

  showExposure: true,
  exposureShowAperture: true,
  exposureShowShutter: true,
  exposureShowIso: true,
  exposureStyle: 'full',

  showFocalLength: true,
  focalLengthFormat: 'full',

  showCamera: false,
  cameraFormat: 'full',

  showLens: false,
  lensFormat: 'full',

  showDateTaken: false,
  dateShowDate: true,
  dateShowYear: true,
  dateShowTime: true,
  dateShowSeconds: false,

  showFileDetails: false,
  detailsShowFormat: true,
  detailsShowSize: true,
  detailsShowResolution: true,
  detailsResolutionFormat: 'pixels',

  showHistogram: false,
  histogramMode: 'rgb',
  histogramSize: 'normal',
  histogramShowClipping: true,
};

function sanitizeBool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback;
}

function sanitizePhotoOverlaySettings(
  raw: unknown
): PhotoOverlaySettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PHOTO_OVERLAY_SETTINGS };
  }
  const r = raw as Partial<PhotoOverlaySettings>;
  const d = DEFAULT_PHOTO_OVERLAY_SETTINGS;

  return {
    showFileName: sanitizeBool(r.showFileName, d.showFileName),
    fileShowIndex: sanitizeBool(r.fileShowIndex, d.fileShowIndex),
    fileShowName: sanitizeBool(r.fileShowName, d.fileShowName),
    fileShowExtension: sanitizeBool(r.fileShowExtension, d.fileShowExtension),
    fileShowPairBadge: sanitizeBool(r.fileShowPairBadge, d.fileShowPairBadge),

    showExposure: sanitizeBool(r.showExposure, d.showExposure),
    exposureShowAperture: sanitizeBool(
      r.exposureShowAperture,
      d.exposureShowAperture
    ),
    exposureShowShutter: sanitizeBool(
      r.exposureShowShutter,
      d.exposureShowShutter
    ),
    exposureShowIso: sanitizeBool(r.exposureShowIso, d.exposureShowIso),
    exposureStyle: r.exposureStyle === 'compact' ? 'compact' : 'full',

    showFocalLength: sanitizeBool(r.showFocalLength, d.showFocalLength),
    focalLengthFormat:
      r.focalLengthFormat === 'compact' ? 'compact' : 'full',

    showCamera: sanitizeBool(r.showCamera, d.showCamera),
    cameraFormat: r.cameraFormat === 'short' ? 'short' : 'full',

    showLens: sanitizeBool(r.showLens, d.showLens),
    lensFormat: r.lensFormat === 'short' ? 'short' : 'full',

    showDateTaken: sanitizeBool(r.showDateTaken, d.showDateTaken),
    dateShowDate: sanitizeBool(r.dateShowDate, d.dateShowDate),
    dateShowYear: sanitizeBool(r.dateShowYear, d.dateShowYear),
    dateShowTime: sanitizeBool(r.dateShowTime, d.dateShowTime),
    dateShowSeconds: sanitizeBool(r.dateShowSeconds, d.dateShowSeconds),

    showFileDetails: sanitizeBool(r.showFileDetails, d.showFileDetails),
    detailsShowFormat: sanitizeBool(
      r.detailsShowFormat,
      d.detailsShowFormat
    ),
    detailsShowSize: sanitizeBool(r.detailsShowSize, d.detailsShowSize),
    detailsShowResolution: sanitizeBool(
      r.detailsShowResolution,
      d.detailsShowResolution
    ),
    detailsResolutionFormat:
      r.detailsResolutionFormat === 'megapixels' ? 'megapixels' : 'pixels',

    showHistogram: sanitizeBool(r.showHistogram, d.showHistogram),
    histogramMode: r.histogramMode === 'luma' ? 'luma' : 'rgb',
    histogramSize: r.histogramSize === 'compact' ? 'compact' : 'normal',
    histogramShowClipping: sanitizeBool(
      r.histogramShowClipping,
      d.histogramShowClipping
    ),
  };
}

export function readPhotoOverlaySettings(): PhotoOverlaySettings {
  try {
    const raw = window.localStorage.getItem(PHOTO_OVERLAY_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_PHOTO_OVERLAY_SETTINGS };
    return sanitizePhotoOverlaySettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PHOTO_OVERLAY_SETTINGS };
  }
}

export function writePhotoOverlaySettings(
  settings: PhotoOverlaySettings
): PhotoOverlaySettings {
  const clean = sanitizePhotoOverlaySettings(settings);
  try {
    window.localStorage.setItem(
      PHOTO_OVERLAY_SETTINGS_KEY,
      JSON.stringify(clean)
    );
  } catch {
    // Ignore storage quota errors
  }
  try {
    window.dispatchEvent(
      new CustomEvent<PhotoOverlaySettings>(PHOTO_OVERLAY_SETTINGS_EVENT, {
        detail: clean,
      })
    );
  } catch {
    // Ignore CustomEvent issues
  }
  return clean;
}

export function subscribePhotoOverlaySettings(
  listener: (settings: PhotoOverlaySettings) => void
): () => void {
  const handleCustom = (e: Event) => {
    const custom = e as CustomEvent<PhotoOverlaySettings>;
    listener(sanitizePhotoOverlaySettings(custom.detail));
  };
  const handleStorage = (e: StorageEvent) => {
    if (e.key === PHOTO_OVERLAY_SETTINGS_KEY) {
      listener(readPhotoOverlaySettings());
    }
  };
  window.addEventListener(PHOTO_OVERLAY_SETTINGS_EVENT, handleCustom);
  window.addEventListener('storage', handleStorage);
  return () => {
    window.removeEventListener(PHOTO_OVERLAY_SETTINGS_EVENT, handleCustom);
    window.removeEventListener('storage', handleStorage);
  };
}

const FACE_ANALYSIS_SETTINGS_KEY = 'selectra_face_analysis_settings_v1';
const FACE_ANALYSIS_SETTINGS_EVENT = 'selectra:face-analysis-settings-changed';

export interface FaceAnalysisSettings {
  blinkThreshold: number;
  showFaceBoxes: boolean;
}

export const DEFAULT_FACE_ANALYSIS_SETTINGS: FaceAnalysisSettings = {
  blinkThreshold: 0.45,
  showFaceBoxes: true,
};

export function normalizeBlinkThreshold(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_FACE_ANALYSIS_SETTINGS.blinkThreshold;
  const clamped = Math.max(0.15, Math.min(0.75, num));
  return Math.round(clamped * 100) / 100;
}

function sanitizeFaceAnalysisSettings(raw: unknown): FaceAnalysisSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_FACE_ANALYSIS_SETTINGS };
  }
  const r = raw as Partial<FaceAnalysisSettings>;
  return {
    blinkThreshold: normalizeBlinkThreshold(r.blinkThreshold),
    showFaceBoxes: sanitizeBool(
      r.showFaceBoxes,
      DEFAULT_FACE_ANALYSIS_SETTINGS.showFaceBoxes
    ),
  };
}

export function readFaceAnalysisSettings(): FaceAnalysisSettings {
  try {
    const raw = window.localStorage.getItem(FACE_ANALYSIS_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_FACE_ANALYSIS_SETTINGS };
    return sanitizeFaceAnalysisSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_FACE_ANALYSIS_SETTINGS };
  }
}

export function writeFaceAnalysisSettings(
  settings: FaceAnalysisSettings
): FaceAnalysisSettings {
  const clean = sanitizeFaceAnalysisSettings(settings);
  try {
    window.localStorage.setItem(
      FACE_ANALYSIS_SETTINGS_KEY,
      JSON.stringify(clean)
    );
  } catch {
    // Ignore storage quota errors
  }
  try {
    window.dispatchEvent(
      new CustomEvent<FaceAnalysisSettings>(FACE_ANALYSIS_SETTINGS_EVENT, {
        detail: clean,
      })
    );
  } catch {
    // Ignore CustomEvent issues
  }
  return clean;
}

export function subscribeFaceAnalysisSettings(
  listener: (settings: FaceAnalysisSettings) => void
): () => void {
  const handleCustom = (e: Event) => {
    const custom = e as CustomEvent<FaceAnalysisSettings>;
    listener(sanitizeFaceAnalysisSettings(custom.detail));
  };
  const handleStorage = (e: StorageEvent) => {
    if (e.key === FACE_ANALYSIS_SETTINGS_KEY) {
      listener(readFaceAnalysisSettings());
    }
  };
  window.addEventListener(FACE_ANALYSIS_SETTINGS_EVENT, handleCustom);
  window.addEventListener('storage', handleStorage);
  return () => {
    window.removeEventListener(FACE_ANALYSIS_SETTINGS_EVENT, handleCustom);
    window.removeEventListener('storage', handleStorage);
  };
}
