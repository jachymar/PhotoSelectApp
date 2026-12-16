import type { PhotoOverlaySettings } from './appSettings';
import { formatBytes } from './driveApi';

export type OverlayLang = 'cs' | 'en';

export interface OverlayDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour?: number;
  minute?: number;
  second?: number;
}

const CAMERA_BRAND_PREFIX_RE =
  /^(?:canon|nikon\s+corporation|nikon|sony|fujifilm|olympus\s+corporation|olympus\s+imaging\s+corp\.?|olympus|om\s+digital\s+solutions|panasonic|leica\s+camera\s+ag|leica|pentax|ricoh\s+imaging\s+company,?\s*ltd\.?|ricoh|hasselblad|phase\s+one|sigma|apple|samsung|google|xiaomi|oneplus|huawei|dji)\s+/i;

const LENS_NOISE_TOKENS_RE =
  /\b(?:canon|nikon|nikkor|sony|fujinon|fujifilm|olympus|zuiko|m\.zuiko|om\s+system|lumix|panasonic|leica|sigma|tamron|samyang|rokinon|tokina|zeiss|viltrox|laowa|voigtlander|rf-s|rf|ef-s|ef-m|ef|fe|e|z|dx|fx|xf|xc|gf|g|gm|za|oss|is|usm|stm|vr|vc|ois|wr|lm|apd|pz|dg|dn|dc|hsm|di|ii|iii|iv|vxd|rxd|usd|os|art|contemporary|sports|macro|if|ed|asph\.?|apo|ld|xr|sp|ssm|sam|af-s|af-p|af|mf|swm|pro|digital|vario-elmarit|summilux|summicron)\b/gi;

export function stripFileExtension(fileName: string): string {
  const trimmed = fileName.trim();
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0) return trimmed;
  return trimmed.slice(0, dot);
}

export function formatOverlayShutter(
  exposureTime: number | undefined,
  compact: boolean
): string | null {
  if (
    typeof exposureTime !== 'number' ||
    !Number.isFinite(exposureTime) ||
    exposureTime <= 0
  ) {
    return null;
  }
  if (exposureTime >= 1) {
    const rounded = Number(exposureTime.toFixed(1));
    return compact ? `${rounded}s` : `${rounded} s`;
  }
  const denom = Math.round(1 / exposureTime);
  if (denom <= 0) return null;
  return compact ? `1/${denom}` : `1/${denom} s`;
}

export function formatOverlayExposure(
  data: {
    aperture?: number;
    exposureTime?: number;
    iso?: number;
  },
  settings: PhotoOverlaySettings
): string | null {
  const compact = settings.exposureStyle === 'compact';
  const pieces: string[] = [];

  if (
    settings.exposureShowAperture &&
    typeof data.aperture === 'number' &&
    Number.isFinite(data.aperture) &&
    data.aperture > 0
  ) {
    pieces.push(`f/${Number(data.aperture.toFixed(1))}`);
  }

  if (settings.exposureShowShutter) {
    const shutter = formatOverlayShutter(data.exposureTime, compact);
    if (shutter) pieces.push(shutter);
  }

  if (
    settings.exposureShowIso &&
    typeof data.iso === 'number' &&
    Number.isFinite(data.iso) &&
    data.iso > 0
  ) {
    pieces.push(compact ? `ISO${Math.round(data.iso)}` : `ISO ${Math.round(data.iso)}`);
  }

  if (pieces.length === 0) return null;
  return pieces.join(compact ? ' ' : ' · ');
}

export function formatOverlayFocalLength(
  focalLength: number | undefined,
  settings: PhotoOverlaySettings
): string | null {
  if (
    typeof focalLength !== 'number' ||
    !Number.isFinite(focalLength) ||
    focalLength <= 0
  ) {
    return null;
  }
  const rounded = Math.round(focalLength);
  return settings.focalLengthFormat === 'compact'
    ? `${rounded}mm`
    : `${rounded} mm`;
}

export function formatOverlayCamera(
  cameraModel: string | undefined,
  settings: PhotoOverlaySettings
): string | null {
  const raw = cameraModel?.trim();
  if (!raw) return null;
  if (settings.cameraFormat === 'full') return raw;
  const shortened = raw.replace(CAMERA_BRAND_PREFIX_RE, '').trim();
  return shortened.length > 0 ? shortened : raw;
}

export function formatOverlayLens(
  lensModel: string | undefined,
  settings: PhotoOverlaySettings
): string | null {
  const raw = lensModel?.trim();
  if (!raw) return null;
  if (settings.lensFormat === 'full') return raw;

  // Try to extract focal range + max aperture cleanly (e.g., "RF 70-200mm F2.8L IS USM" -> "70-200mm f/2.8")
  const focalMatch = raw.match(/(\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?)\s*mm/i);
  const apertureMatch = raw.match(
    /(?:f\/?|1:)(\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?)/i
  );

  if (focalMatch) {
    const focalClean = `${focalMatch[1].replace(/\s+/g, '')}mm`;
    if (apertureMatch) {
      const apClean = `f/${apertureMatch[1].replace(/\s+/g, '')}`;
      return `${focalClean} ${apClean}`;
    }
    return focalClean;
  }

  const stripped = raw
    .replace(/[|]/g, ' ')
    .replace(LENS_NOISE_TOKENS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const candidate = stripped.length >= 3 ? stripped : raw;
  return candidate.length > 22 ? `${candidate.slice(0, 21).trimEnd()}…` : candidate;
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

export function parseDatePartsFromMs(ms: number): OverlayDateParts | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    hour: d.getHours(),
    minute: d.getMinutes(),
    second: d.getSeconds(),
  };
}

export function parseDatePartsFromString(raw: string): OverlayDateParts | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // EXIF format: "2025:05:14 18:24:09" or ISO "2025-05-14T18:24:09"
  const isoLike = trimmed.match(
    /^(\d{4})[:-](\d{1,2})[:-](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (isoLike) {
    return {
      year: Number(isoLike[1]),
      month: Number(isoLike[2]),
      day: Number(isoLike[3]),
      hour: isoLike[4] !== undefined ? Number(isoLike[4]) : undefined,
      minute: isoLike[5] !== undefined ? Number(isoLike[5]) : undefined,
      second: isoLike[6] !== undefined ? Number(isoLike[6]) : undefined,
    };
  }

  // Czech / European format: "14. 5. 2025 18:24:09" or "14.5.2025, 18:24"
  const czLike = trimmed.match(
    /^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
  );
  if (czLike) {
    return {
      year: Number(czLike[3]),
      month: Number(czLike[2]),
      day: Number(czLike[1]),
      hour: czLike[4] !== undefined ? Number(czLike[4]) : undefined,
      minute: czLike[5] !== undefined ? Number(czLike[5]) : undefined,
      second: czLike[6] !== undefined ? Number(czLike[6]) : undefined,
    };
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs) && parsedMs > 0) {
    return parseDatePartsFromMs(parsedMs);
  }

  return null;
}

const EN_SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function formatOverlayDateTaken(
  input: {
    ms?: number | null;
    rawLabel?: string | null;
  },
  settings: PhotoOverlaySettings,
  lang: OverlayLang
): string | null {
  if (!settings.dateShowDate && !settings.dateShowTime) {
    return null;
  }

  const parts =
    typeof input.ms === 'number' && Number.isFinite(input.ms) && input.ms > 0
      ? parseDatePartsFromMs(input.ms)
      : input.rawLabel
        ? parseDatePartsFromString(input.rawLabel)
        : null;

  if (!parts) {
    const fallback = input.rawLabel?.trim();
    return fallback || null;
  }

  const segments: string[] = [];

  if (settings.dateShowDate) {
    if (lang === 'en') {
      const monthName =
        EN_SHORT_MONTHS[Math.max(0, Math.min(11, parts.month - 1))] ||
        String(parts.month);
      segments.push(
        settings.dateShowYear
          ? `${monthName} ${parts.day}, ${parts.year}`
          : `${monthName} ${parts.day}`
      );
    } else {
      segments.push(
        settings.dateShowYear
          ? `${parts.day}. ${parts.month}. ${parts.year}`
          : `${parts.day}. ${parts.month}.`
      );
    }
  }

  if (
    settings.dateShowTime &&
    typeof parts.hour === 'number' &&
    typeof parts.minute === 'number'
  ) {
    const timeStr =
      settings.dateShowSeconds && typeof parts.second === 'number'
        ? `${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`
        : `${pad2(parts.hour)}:${pad2(parts.minute)}`;
    segments.push(timeStr);
  }

  return segments.length > 0 ? segments.join(' ') : null;
}

export function formatOverlayFileDetails(
  data: {
    fileExtension?: string;
    sizeBytes?: number;
    width?: number;
    height?: number;
  },
  settings: PhotoOverlaySettings,
  lang: OverlayLang
): string | null {
  const pieces: string[] = [];

  if (settings.detailsShowFormat && data.fileExtension?.trim()) {
    pieces.push(data.fileExtension.trim().toUpperCase());
  }

  if (
    settings.detailsShowSize &&
    typeof data.sizeBytes === 'number' &&
    Number.isFinite(data.sizeBytes) &&
    data.sizeBytes > 0
  ) {
    const formatted = formatBytes(data.sizeBytes);
    pieces.push(lang === 'cs' ? formatted.replace('.', ',') : formatted);
  }

  if (
    settings.detailsShowResolution &&
    typeof data.width === 'number' &&
    typeof data.height === 'number' &&
    data.width > 0 &&
    data.height > 0
  ) {
    if (settings.detailsResolutionFormat === 'megapixels') {
      const mp = (data.width * data.height) / 1_000_000;
      const mpText =
        mp >= 10
          ? String(Math.round(mp))
          : mp.toFixed(1).replace('.', lang === 'cs' ? ',' : '.');
      pieces.push(`${mpText} Mpx`);
    } else {
      pieces.push(`${data.width}×${data.height}`);
    }
  }

  return pieces.length > 0 ? pieces.join(' · ') : null;
}

export function formatOverlayPrimaryTitle(
  data: {
    indexLabel?: string | null;
    fileName: string;
  },
  settings: PhotoOverlaySettings
): string | null {
  const parts: string[] = [];

  if (settings.fileShowIndex && data.indexLabel?.trim()) {
    parts.push(data.indexLabel.trim());
  }

  if (settings.fileShowName && data.fileName.trim()) {
    parts.push(
      settings.fileShowExtension
        ? data.fileName.trim()
        : stripFileExtension(data.fileName)
    );
  }

  return parts.length > 0 ? parts.join(' · ') : null;
}
