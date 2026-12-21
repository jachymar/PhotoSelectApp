export type GalleryLang = 'cs' | 'en';

export interface GalleryDayGroup<T> {
  dayKey: string;
  label: string;
  items: T[];
}

const MONTH_NAMES_CS_SHORT = [
  'Led',
  'Úno',
  'Bře',
  'Dub',
  'Kvě',
  'Čvn',
  'Čvc',
  'Srp',
  'Zář',
  'Říj',
  'Lis',
  'Pro',
];

const MONTH_NAMES_EN_SHORT = [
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

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function toLocalDayKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function getLocalizedAlbumName(
  name: string,
  relativePath: string | undefined,
  lang: GalleryLang
): string {
  const rel = (relativePath || '').trim().toLowerCase().replace(/\\/g, '/');
  const lower = (name || '').trim().toLowerCase();

  if (rel === 'dcim/camera' || lower === 'camera') {
    return lang === 'en' ? 'Camera' : 'Fotoaparát';
  }
  if (lower === 'screenshots' || rel.endsWith('/screenshots')) {
    return lang === 'en' ? 'Screenshots' : 'Snímky obrazovky';
  }
  if (
    lower === 'download' ||
    lower === 'downloads' ||
    rel === 'download' ||
    rel === 'downloads'
  ) {
    return lang === 'en' ? 'Downloads' : 'Stažené';
  }
  return name;
}

export function formatMonthChipLabel(
  year: number,
  month: number,
  currentYear: number,
  lang: GalleryLang
): string {
  const idx = Math.max(0, Math.min(11, month - 1));
  const shortName =
    lang === 'en' ? MONTH_NAMES_EN_SHORT[idx] : MONTH_NAMES_CS_SHORT[idx];
  return year !== currentYear ? `${shortName} ${year}` : shortName;
}

export function groupGalleryPhotosByDay<T extends { lastModifiedMs?: number }>(
  photos: T[],
  nowMs: number,
  lang: GalleryLang
): GalleryDayGroup<T>[] {
  if (photos.length === 0) return [];

  const now = new Date(nowMs);
  const todayKey = toLocalDayKey(now);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = toLocalDayKey(yesterday);
  const locale = lang === 'en' ? 'en-US' : 'cs-CZ';

  const dateFormatterSameYear = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
  });
  const dateFormatterOtherYear = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  const groups: GalleryDayGroup<T>[] = [];
  let current: GalleryDayGroup<T> | null = null;

  for (const photo of photos) {
    const ts = photo.lastModifiedMs;
    let dayKey: string;
    let label: string;

    if (!ts || !Number.isFinite(ts) || ts <= 0) {
      dayKey = 'unknown';
      label = lang === 'en' ? 'Unknown date' : 'Bez data';
    } else {
      const d = new Date(ts);
      dayKey = toLocalDayKey(d);
      if (dayKey === todayKey) {
        label = lang === 'en' ? 'Today' : 'Dnes';
      } else if (dayKey === yesterdayKey) {
        label = lang === 'en' ? 'Yesterday' : 'Včera';
      } else if (d.getFullYear() === now.getFullYear()) {
        label = dateFormatterSameYear.format(d);
      } else {
        label = dateFormatterOtherYear.format(d);
      }
    }

    if (!current || current.dayKey !== dayKey) {
      current = { dayKey, label, items: [photo] };
      groups.push(current);
    } else {
      current.items.push(photo);
    }
  }

  return groups;
}
