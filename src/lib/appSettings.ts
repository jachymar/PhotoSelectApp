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

export interface PhotoOverlaySettings {
  showFileName: boolean;
  showExposure: boolean;
  showFocalLength: boolean;
  showCamera: boolean;
  showLens: boolean;
  showDateTaken: boolean;
  showFileDetails: boolean;
  showHistogram: boolean;
  histogramMode: HistogramDisplayMode;
}

export const DEFAULT_PHOTO_OVERLAY_SETTINGS: PhotoOverlaySettings = {
  showFileName: true,
  showExposure: true,
  showFocalLength: true,
  showCamera: false,
  showLens: false,
  showDateTaken: false,
  showFileDetails: false,
  showHistogram: false,
  histogramMode: 'rgb',
};

function sanitizePhotoOverlaySettings(
  raw: unknown
): PhotoOverlaySettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PHOTO_OVERLAY_SETTINGS };
  }
  const r = raw as Partial<PhotoOverlaySettings>;
  return {
    showFileName:
      typeof r.showFileName === 'boolean'
        ? r.showFileName
        : DEFAULT_PHOTO_OVERLAY_SETTINGS.showFileName,
    showExposure:
      typeof r.showExposure === 'boolean'
        ? r.showExposure
        : DEFAULT_PHOTO_OVERLAY_SETTINGS.showExposure,
    showFocalLength:
      typeof r.showFocalLength === 'boolean'
        ? r.showFocalLength
        : DEFAULT_PHOTO_OVERLAY_SETTINGS.showFocalLength,
    showCamera:
      typeof r.showCamera === 'boolean'
        ? r.showCamera
        : DEFAULT_PHOTO_OVERLAY_SETTINGS.showCamera,
    showLens:
      typeof r.showLens === 'boolean'
        ? r.showLens
        : DEFAULT_PHOTO_OVERLAY_SETTINGS.showLens,
    showDateTaken:
      typeof r.showDateTaken === 'boolean'
        ? r.showDateTaken
        : DEFAULT_PHOTO_OVERLAY_SETTINGS.showDateTaken,
    showFileDetails:
      typeof r.showFileDetails === 'boolean'
        ? r.showFileDetails
        : DEFAULT_PHOTO_OVERLAY_SETTINGS.showFileDetails,
    showHistogram:
      typeof r.showHistogram === 'boolean'
        ? r.showHistogram
        : DEFAULT_PHOTO_OVERLAY_SETTINGS.showHistogram,
    histogramMode: r.histogramMode === 'luma' ? 'luma' : 'rgb',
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

