import React, { useState } from 'react';
import { Check, ChevronDown, SlidersHorizontal } from 'lucide-react';
import {
  CameraNameFormat,
  DEFAULT_PHOTO_OVERLAY_SETTINGS,
  ExposureFormatStyle,
  FocalLengthFormat,
  HistogramDisplayMode,
  HistogramSize,
  LensNameFormat,
  PhotoOverlaySettings,
  ResolutionFormat,
} from '../lib/appSettings';
import {
  formatOverlayCamera,
  formatOverlayDateTaken,
  formatOverlayExposure,
  formatOverlayFileDetails,
  formatOverlayFocalLength,
  formatOverlayLens,
  formatOverlayPrimaryTitle,
} from '../lib/photoOverlayFormat';
import { triggerHaptic } from '../lib/haptics';
import { useI18n } from '../lib/i18n';

interface PhotoOverlaySettingsPanelProps {
  settings: PhotoOverlaySettings;
  onChange: (next: PhotoOverlaySettings) => void;
  compact?: boolean;
}

type CategoryKey =
  | 'showFileName'
  | 'showExposure'
  | 'showFocalLength'
  | 'showDateTaken'
  | 'showCamera'
  | 'showLens'
  | 'showFileDetails'
  | 'showHistogram';

const SAMPLE_DATE_MS = new Date(2025, 4, 14, 18, 24, 9).getTime();
const SAMPLE_CAMERA = 'Canon EOS R6';
const SAMPLE_LENS = 'RF 70-200mm F2.8L IS USM';

interface ChipToggleProps {
  label: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}

const ChipToggle: React.FC<ChipToggleProps> = ({
  label,
  active,
  disabled = false,
  onClick,
}) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={active && !disabled}
    disabled={disabled}
    onClick={onClick}
    className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
      disabled
        ? 'border-zinc-800/70 bg-zinc-950/60 text-zinc-600 cursor-not-allowed'
        : active
          ? 'border-amber-500/60 bg-amber-500/15 text-amber-200 cursor-pointer'
          : 'border-zinc-800 bg-[#111114] text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 cursor-pointer'
    }`}
  >
    <span
      aria-hidden="true"
      className={`h-3.5 w-3.5 rounded-[4px] border inline-flex items-center justify-center shrink-0 transition-colors ${
        disabled
          ? 'border-zinc-800 bg-zinc-900 text-transparent'
          : active
            ? 'border-amber-400 bg-amber-500 text-zinc-950'
            : 'border-zinc-700 bg-zinc-900 text-transparent'
      }`}
    >
      <Check className="w-2.5 h-2.5 stroke-[3]" />
    </span>
    <span>{label}</span>
  </button>
);

interface SegmentedOption<T extends string> {
  id: T;
  label: string;
}

function SegmentedControl<T extends string>({
  value,
  options,
  ariaLabel,
  onChange,
}: {
  value: T;
  options: SegmentedOption<T>[];
  ariaLabel: string;
  onChange: (next: T) => void;
}) {
  return (
    <div
      className="grid grid-cols-2 gap-1 p-0.5 rounded-lg border border-zinc-800 bg-[#141417] w-full"
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((opt) => (
        <button
          key={opt.id}
          type="button"
          onClick={() => onChange(opt.id)}
          className={`min-h-[32px] px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer text-center leading-tight ${
            value === opt.id
              ? 'bg-zinc-800 text-zinc-100 shadow-xs'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export const PhotoOverlaySettingsPanel: React.FC<
  PhotoOverlaySettingsPanelProps
> = ({ settings, onChange, compact = false }) => {
  const { t, lang } = useI18n();
  const [expandedKey, setExpandedKey] = useState<CategoryKey | null>(null);

  const update = (patch: Partial<PhotoOverlaySettings>) => {
    triggerHaptic('selection');
    onChange({
      ...settings,
      ...patch,
    });
  };

  const toggleCategory = (key: CategoryKey) => {
    const nextEnabled = !settings[key];
    const patch: Partial<PhotoOverlaySettings> = { [key]: nextEnabled };

    // Ensure at least one sub-part is enabled when turning a multi-part group back on
    if (nextEnabled) {
      if (
        key === 'showFileName' &&
        !settings.fileShowIndex &&
        !settings.fileShowName &&
        !settings.fileShowPairBadge
      ) {
        patch.fileShowIndex = true;
        patch.fileShowName = true;
      } else if (
        key === 'showExposure' &&
        !settings.exposureShowAperture &&
        !settings.exposureShowShutter &&
        !settings.exposureShowIso
      ) {
        patch.exposureShowAperture = true;
        patch.exposureShowShutter = true;
        patch.exposureShowIso = true;
      } else if (
        key === 'showDateTaken' &&
        !settings.dateShowDate &&
        !settings.dateShowTime
      ) {
        patch.dateShowDate = true;
        patch.dateShowTime = true;
      } else if (
        key === 'showFileDetails' &&
        !settings.detailsShowFormat &&
        !settings.detailsShowSize &&
        !settings.detailsShowResolution
      ) {
        patch.detailsShowFormat = true;
        patch.detailsShowSize = true;
        patch.detailsShowResolution = true;
      }
    } else if (expandedKey === key) {
      setExpandedKey(null);
    }

    update(patch);
  };

  const toggleExpand = (key: CategoryKey) => {
    triggerHaptic('selection');
    setExpandedKey((prev) => (prev === key ? null : key));
  };

  // Helper to toggle a sub-part inside a multi-part category:
  // turning a sub-part ON ensures parent is ON; turning the last sub-part OFF turns parent OFF cleanly.
  const toggleMultiPart = (
    parentKey: CategoryKey,
    patch: Partial<PhotoOverlaySettings>,
    willHaveAnyActivePart: boolean
  ) => {
    if (!willHaveAnyActivePart) {
      update({
        ...patch,
        [parentKey]: false,
      });
      return;
    }
    update({
      ...patch,
      [parentKey]: true,
    });
  };

  // Sample formatted strings using the exact same helpers as SwipeStudio
  const sampleTitle = formatOverlayPrimaryTitle(
    { indexLabel: '#12/145', fileName: 'IMG_4821.CR3' },
    settings
  );
  const sampleExposure = formatOverlayExposure(
    { aperture: 2.8, exposureTime: 1 / 1000, iso: 400 },
    settings
  );
  const sampleFocal = formatOverlayFocalLength(85, settings);
  const sampleDate = formatOverlayDateTaken(
    { ms: SAMPLE_DATE_MS },
    settings,
    lang
  );
  const sampleCamera = formatOverlayCamera(SAMPLE_CAMERA, settings);
  const sampleLens = formatOverlayLens(SAMPLE_LENS, settings);
  const sampleDetails = formatOverlayFileDetails(
    {
      fileExtension: 'CR3',
      sizeBytes: 28.4 * 1024 * 1024,
      width: 6000,
      height: 4000,
    },
    settings,
    lang
  );

  const sampleHistogramSummary = `${
    settings.histogramMode === 'rgb'
      ? t('Barevný RGB', 'Color RGB')
      : t('Jas (Luma)', 'Luminance')
  } · ${
    settings.histogramSize === 'compact'
      ? t('Malý', 'Compact')
      : t('Střední', 'Standard')
  }${
    settings.histogramShowClipping
      ? ''
      : ` · ${t('bez přepalů', 'no clip dots')}`
  }`;

  const previewMetaParts: string[] = [];
  if (settings.showExposure && sampleExposure) previewMetaParts.push(sampleExposure);
  if (settings.showFocalLength && sampleFocal) previewMetaParts.push(sampleFocal);
  if (settings.showCamera && sampleCamera) previewMetaParts.push(sampleCamera);
  if (settings.showLens && sampleLens) previewMetaParts.push(sampleLens);
  if (settings.showDateTaken && sampleDate) previewMetaParts.push(sampleDate);
  if (settings.showFileDetails && sampleDetails) previewMetaParts.push(sampleDetails);

  const previewHasHeader =
    settings.showFileName && (Boolean(sampleTitle) || settings.fileShowPairBadge);

  const hasAnyOverlay =
    previewHasHeader || previewMetaParts.length > 0 || settings.showHistogram;

  const items: {
    key: CategoryKey;
    label: string;
    example: string;
    renderSubOptions: () => React.ReactNode;
  }[] = [
    {
      key: 'showFileName',
      label: t('Číslo a název fotky', 'Photo number & filename'),
      example:
        [
          sampleTitle,
          settings.fileShowPairBadge ? t('Pár: RAW+JPG', 'Pair: RAW+JPG') : null,
        ]
          .filter(Boolean)
          .join(' · ') || t('Nic nevybráno', 'Nothing selected'),
      renderSubOptions: () => (
        <div className="space-y-2">
          <p className="text-[11px] text-zinc-400">
            {t('Vyberte, co zobrazit v hlavičce:', 'Choose what to show in the header:')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <ChipToggle
              label={t('Pořadí (#12/145)', 'Number (#12/145)')}
              active={settings.fileShowIndex}
              onClick={() => {
                const next = !settings.fileShowIndex;
                toggleMultiPart(
                  'showFileName',
                  { fileShowIndex: next },
                  next || settings.fileShowName || settings.fileShowPairBadge
                );
              }}
            />
            <ChipToggle
              label={t('Název souboru', 'Filename')}
              active={settings.fileShowName}
              onClick={() => {
                const next = !settings.fileShowName;
                toggleMultiPart(
                  'showFileName',
                  { fileShowName: next },
                  settings.fileShowIndex || next || settings.fileShowPairBadge
                );
              }}
            />
            <ChipToggle
              label={t('Přípona (.CR3)', 'Extension (.CR3)')}
              active={settings.fileShowExtension}
              disabled={!settings.fileShowName}
              onClick={() =>
                update({
                  showFileName: true,
                  fileShowExtension: !settings.fileShowExtension,
                })
              }
            />
            <ChipToggle
              label={t('Odznak páru (RAW+JPG)', 'Pair badge (RAW+JPG)')}
              active={settings.fileShowPairBadge}
              onClick={() => {
                const next = !settings.fileShowPairBadge;
                toggleMultiPart(
                  'showFileName',
                  { fileShowPairBadge: next },
                  settings.fileShowIndex || settings.fileShowName || next
                );
              }}
            />
          </div>
        </div>
      ),
    },
    {
      key: 'showExposure',
      label: t('Expozice (clona, čas, ISO)', 'Exposure (aperture, shutter, ISO)'),
      example: sampleExposure || t('Nic nevybráno', 'Nothing selected'),
      renderSubOptions: () => (
        <div className="space-y-2.5">
          <div className="space-y-1.5">
            <p className="text-[11px] text-zinc-400">
              {t('Zobrazované hodnoty:', 'Values to include:')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <ChipToggle
                label={t('Clona (f/2.8)', 'Aperture (f/2.8)')}
                active={settings.exposureShowAperture}
                onClick={() => {
                  const next = !settings.exposureShowAperture;
                  toggleMultiPart(
                    'showExposure',
                    { exposureShowAperture: next },
                    next ||
                      settings.exposureShowShutter ||
                      settings.exposureShowIso
                  );
                }}
              />
              <ChipToggle
                label={t('Čas (1/1000)', 'Shutter (1/1000)')}
                active={settings.exposureShowShutter}
                onClick={() => {
                  const next = !settings.exposureShowShutter;
                  toggleMultiPart(
                    'showExposure',
                    { exposureShowShutter: next },
                    settings.exposureShowAperture ||
                      next ||
                      settings.exposureShowIso
                  );
                }}
              />
              <ChipToggle
                label="ISO"
                active={settings.exposureShowIso}
                onClick={() => {
                  const next = !settings.exposureShowIso;
                  toggleMultiPart(
                    'showExposure',
                    { exposureShowIso: next },
                    settings.exposureShowAperture ||
                      settings.exposureShowShutter ||
                      next
                  );
                }}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <p className="text-[11px] text-zinc-400">
              {t('Styl zápisu:', 'Format style:')}
            </p>
            <SegmentedControl<ExposureFormatStyle>
              value={settings.exposureStyle}
              ariaLabel={t('Styl zápisu expozice', 'Exposure format style')}
              options={[
                { id: 'full', label: t('Plný (1/1000 s · ISO 400)', 'Full (1/1000 s · ISO 400)') },
                { id: 'compact', label: t('Kompaktní (1/1000 ISO400)', 'Compact (1/1000 ISO400)') },
              ]}
              onChange={(val) =>
                update({ showExposure: true, exposureStyle: val })
              }
            />
          </div>
        </div>
      ),
    },
    {
      key: 'showFocalLength',
      label: t('Ohnisková vzdálenost', 'Focal length'),
      example: sampleFocal || '85 mm',
      renderSubOptions: () => (
        <div className="space-y-1.5">
          <p className="text-[11px] text-zinc-400">
            {t('Styl zápisu:', 'Format style:')}
          </p>
          <SegmentedControl<FocalLengthFormat>
            value={settings.focalLengthFormat}
            ariaLabel={t('Formát ohniskové vzdálenosti', 'Focal length format')}
            options={[
              { id: 'full', label: t('S mezerou (85 mm)', 'Spaced (85 mm)') },
              { id: 'compact', label: t('Kompaktní (85mm)', 'Compact (85mm)') },
            ]}
            onChange={(val) =>
              update({ showFocalLength: true, focalLengthFormat: val })
            }
          />
        </div>
      ),
    },
    {
      key: 'showDateTaken',
      label: t('Datum a čas pořízení', 'Date & time taken'),
      example: sampleDate || t('Nic nevybráno', 'Nothing selected'),
      renderSubOptions: () => (
        <div className="space-y-2">
          <p className="text-[11px] text-zinc-400">
            {t(
              'Vyberte přesně, co z data a času zobrazit:',
              'Choose exactly which date & time parts to show:'
            )}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <ChipToggle
              label={t('Datum', 'Date')}
              active={settings.dateShowDate}
              onClick={() => {
                const next = !settings.dateShowDate;
                toggleMultiPart(
                  'showDateTaken',
                  { dateShowDate: next },
                  next || settings.dateShowTime
                );
              }}
            />
            <ChipToggle
              label={t('Rok', 'Year')}
              active={settings.dateShowYear}
              disabled={!settings.dateShowDate}
              onClick={() =>
                update({
                  showDateTaken: true,
                  dateShowYear: !settings.dateShowYear,
                })
              }
            />
            <ChipToggle
              label={t('Čas', 'Time')}
              active={settings.dateShowTime}
              onClick={() => {
                const next = !settings.dateShowTime;
                toggleMultiPart(
                  'showDateTaken',
                  { dateShowTime: next },
                  settings.dateShowDate || next
                );
              }}
            />
            <ChipToggle
              label={t('Sekundy', 'Seconds')}
              active={settings.dateShowSeconds}
              disabled={!settings.dateShowTime}
              onClick={() =>
                update({
                  showDateTaken: true,
                  dateShowSeconds: !settings.dateShowSeconds,
                })
              }
            />
          </div>
        </div>
      ),
    },
    {
      key: 'showCamera',
      label: t('Fotoaparát', 'Camera'),
      example: sampleCamera || SAMPLE_CAMERA,
      renderSubOptions: () => (
        <div className="space-y-1.5">
          <p className="text-[11px] text-zinc-400">
            {t('Délka názvu těla:', 'Camera name format:')}
          </p>
          <SegmentedControl<CameraNameFormat>
            value={settings.cameraFormat}
            ariaLabel={t('Formát názvu fotoaparátu', 'Camera name format')}
            options={[
              { id: 'full', label: t('Plný (Canon EOS R6)', 'Full (Canon EOS R6)') },
              { id: 'short', label: t('Bez značky (EOS R6)', 'Short (EOS R6)') },
            ]}
            onChange={(val) =>
              update({ showCamera: true, cameraFormat: val })
            }
          />
        </div>
      ),
    },
    {
      key: 'showLens',
      label: t('Objektiv', 'Lens'),
      example: sampleLens || SAMPLE_LENS,
      renderSubOptions: () => (
        <div className="space-y-1.5">
          <p className="text-[11px] text-zinc-400">
            {t('Délka názvu objektivu:', 'Lens name format:')}
          </p>
          <SegmentedControl<LensNameFormat>
            value={settings.lensFormat}
            ariaLabel={t('Formát názvu objektivu', 'Lens name format')}
            options={[
              { id: 'full', label: t('Plný název', 'Full name') },
              { id: 'short', label: t('Zkrácený (70-200mm f/2.8)', 'Short (70-200mm f/2.8)') },
            ]}
            onChange={(val) => update({ showLens: true, lensFormat: val })}
          />
        </div>
      ),
    },
    {
      key: 'showFileDetails',
      label: t('Formát, velikost a rozlišení', 'Format, size & resolution'),
      example: sampleDetails || t('Nic nevybráno', 'Nothing selected'),
      renderSubOptions: () => (
        <div className="space-y-2.5">
          <div className="space-y-1.5">
            <p className="text-[11px] text-zinc-400">
              {t('Zobrazované údaje:', 'Details to include:')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <ChipToggle
                label={t('Formát (CR3)', 'Format (CR3)')}
                active={settings.detailsShowFormat}
                onClick={() => {
                  const next = !settings.detailsShowFormat;
                  toggleMultiPart(
                    'showFileDetails',
                    { detailsShowFormat: next },
                    next ||
                      settings.detailsShowSize ||
                      settings.detailsShowResolution
                  );
                }}
              />
              <ChipToggle
                label={t('Velikost (MB)', 'Size (MB)')}
                active={settings.detailsShowSize}
                onClick={() => {
                  const next = !settings.detailsShowSize;
                  toggleMultiPart(
                    'showFileDetails',
                    { detailsShowSize: next },
                    settings.detailsShowFormat ||
                      next ||
                      settings.detailsShowResolution
                  );
                }}
              />
              <ChipToggle
                label={t('Rozlišení', 'Resolution')}
                active={settings.detailsShowResolution}
                onClick={() => {
                  const next = !settings.detailsShowResolution;
                  toggleMultiPart(
                    'showFileDetails',
                    { detailsShowResolution: next },
                    settings.detailsShowFormat ||
                      settings.detailsShowSize ||
                      next
                  );
                }}
              />
            </div>
          </div>
          {settings.detailsShowResolution && (
            <div className="space-y-1.5">
              <p className="text-[11px] text-zinc-400">
                {t('Formát rozlišení:', 'Resolution format:')}
              </p>
              <SegmentedControl<ResolutionFormat>
                value={settings.detailsResolutionFormat}
                ariaLabel={t('Formát rozlišení', 'Resolution format')}
                options={[
                  { id: 'pixels', label: t('Pixely (6000×4000)', 'Pixels (6000×4000)') },
                  { id: 'megapixels', label: t('Megapixely (24 Mpx)', 'Megapixels (24 Mpx)') },
                ]}
                onChange={(val) =>
                  update({
                    showFileDetails: true,
                    detailsShowResolution: true,
                    detailsResolutionFormat: val,
                  })
                }
              />
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'showHistogram',
      label: t('Histogram na fotce', 'On-photo histogram'),
      example: sampleHistogramSummary,
      renderSubOptions: () => (
        <div className="space-y-2.5">
          <div className="space-y-1.5">
            <p className="text-[11px] text-zinc-400">
              {t('Typ grafu:', 'Graph mode:')}
            </p>
            <SegmentedControl<HistogramDisplayMode>
              value={settings.histogramMode}
              ariaLabel={t('Typ histogramu', 'Histogram mode')}
              options={[
                { id: 'rgb', label: t('Barevný RGB', 'Color RGB') },
                { id: 'luma', label: t('Jas (Luminance)', 'Luminance') },
              ]}
              onChange={(val) =>
                update({ showHistogram: true, histogramMode: val })
              }
            />
          </div>
          <div className="space-y-1.5">
            <p className="text-[11px] text-zinc-400">
              {t('Velikost na fotce:', 'On-photo size:')}
            </p>
            <SegmentedControl<HistogramSize>
              value={settings.histogramSize}
              ariaLabel={t('Velikost histogramu', 'Histogram size')}
              options={[
                { id: 'compact', label: t('Malý', 'Compact') },
                { id: 'normal', label: t('Střední', 'Standard') },
              ]}
              onChange={(val) =>
                update({ showHistogram: true, histogramSize: val })
              }
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            <ChipToggle
              label={t('Indikátory přepalů a stínů', 'Highlight & shadow clip dots')}
              active={settings.histogramShowClipping}
              onClick={() =>
                update({
                  showHistogram: true,
                  histogramShowClipping: !settings.histogramShowClipping,
                })
              }
            />
          </div>
        </div>
      ),
    },
  ];

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      {/* Live Mini Preview of Photo Bottom Overlay */}
      <div className="rounded-xl border border-zinc-800/90 bg-gradient-to-t from-black via-zinc-950 to-zinc-900/80 px-3 py-2.5 flex items-end justify-between gap-2.5 min-h-[54px]">
        <div className="min-w-0 flex-1 space-y-0.5">
          {!hasAnyOverlay ? (
            <p className="text-[11px] text-zinc-500 italic">
              {t(
                'Čistá fotografie bez informací v náhledu',
                'Clean photo with no overlay metadata'
              )}
            </p>
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              {previewHasHeader && (
                <span className="text-xs font-semibold text-zinc-100 inline-flex flex-wrap items-center gap-x-1.5">
                  {sampleTitle && <span>{sampleTitle}</span>}
                  {settings.fileShowPairBadge && (
                    <span className="text-[10px] font-medium text-amber-300">
                      {t('Pár: RAW+JPG', 'Pair: RAW+JPG')}
                    </span>
                  )}
                </span>
              )}
              {previewMetaParts.length > 0 && (
                <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                  {previewMetaParts.join(' · ')}
                </span>
              )}
            </div>
          )}
        </div>

        {settings.showHistogram && (
          <div
            aria-hidden="true"
            className={`relative shrink-0 rounded-md border border-white/15 bg-black/75 overflow-hidden p-0.5 flex items-end ${
              settings.histogramSize === 'compact'
                ? 'w-[54px] h-[22px]'
                : 'w-[74px] h-[30px]'
            }`}
          >
            <svg viewBox="0 0 72 26" className="w-full h-full">
              {settings.histogramMode === 'rgb' ? (
                <>
                  <path
                    d="M0 26 L8 22 L18 14 L30 9 L44 16 L58 10 L68 20 L72 26 Z"
                    fill="rgba(244,63,94,0.55)"
                    style={{ mixBlendMode: 'screen' }}
                  />
                  <path
                    d="M0 26 L10 19 L22 10 L36 6 L48 13 L60 15 L72 26 Z"
                    fill="rgba(34,197,94,0.55)"
                    style={{ mixBlendMode: 'screen' }}
                  />
                  <path
                    d="M0 26 L6 16 L16 8 L28 15 L42 11 L56 18 L72 26 Z"
                    fill="rgba(56,189,248,0.6)"
                    style={{ mixBlendMode: 'screen' }}
                  />
                </>
              ) : (
                <path
                  d="M0 26 L10 19 L22 10 L36 6 L48 13 L60 15 L72 26 Z"
                  fill="rgba(244,244,245,0.45)"
                  stroke="rgba(250,250,250,0.85)"
                  strokeWidth="1"
                />
              )}
            </svg>
            {settings.histogramShowClipping && (
              <>
                <span className="absolute top-0.5 left-0.5 h-1 w-1 rounded-full bg-sky-400" />
                <span className="absolute top-0.5 right-0.5 h-1 w-1 rounded-full bg-rose-400" />
              </>
            )}
          </div>
        )}
      </div>

      {/* Expandable Toggle Checklist with Per-Item Format Controls */}
      <div className="space-y-2">
        {items.map((item) => {
          const active = settings[item.key];
          const isExpanded = expandedKey === item.key;

          return (
            <div
              key={item.key}
              className={`rounded-xl border transition-colors ${
                active
                  ? 'border-amber-500/55 bg-amber-500/10'
                  : 'border-zinc-800 bg-[#09090B]'
              }`}
            >
              <div className="flex items-stretch">
                {/* Main Toggle Button */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={active}
                  onClick={() => toggleCategory(item.key)}
                  className="min-h-[48px] flex-1 min-w-0 flex items-center justify-between gap-2.5 pl-3 pr-2 py-2 text-left cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-xs font-medium leading-snug break-words ${
                        active ? 'text-zinc-100' : 'text-zinc-300'
                      }`}
                    >
                      {item.label}
                    </p>
                    <p
                      className={`mt-0.5 font-mono text-[11px] leading-snug break-words ${
                        active ? 'text-amber-200/75' : 'text-zinc-500'
                      }`}
                    >
                      {item.example}
                    </p>
                  </div>
                </button>

                {/* Customize Format Expand Button */}
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  aria-label={`${t('Upravit formát', 'Customize format')}: ${item.label}`}
                  onClick={() => toggleExpand(item.key)}
                  className={`shrink-0 inline-flex items-center gap-1 px-2.5 my-1.5 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                    isExpanded
                      ? 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                      : active
                        ? 'border-amber-500/25 bg-black/25 text-amber-300/90 hover:border-amber-500/45'
                        : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  <SlidersHorizontal className="w-3 h-3 shrink-0" aria-hidden="true" />
                  {!compact && (
                    <span>{t('Formát', 'Format')}</span>
                  )}
                  <ChevronDown
                    className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                      isExpanded ? 'rotate-180' : ''
                    }`}
                    aria-hidden="true"
                  />
                </button>

                {/* Checkbox Switch Indicator */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={active}
                  aria-label={item.label}
                  onClick={() => toggleCategory(item.key)}
                  className="shrink-0 pl-2 pr-3 flex items-center justify-center cursor-pointer"
                >
                  <span
                    aria-hidden="true"
                    className={`h-5 w-5 rounded-md border inline-flex items-center justify-center transition-colors ${
                      active
                        ? 'border-amber-400 bg-amber-500 text-zinc-950'
                        : 'border-zinc-700 bg-zinc-900 text-transparent'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5 stroke-[2.75]" />
                  </span>
                </button>
              </div>

              {/* Per-Item Format Sub-Options */}
              {isExpanded && (
                <div
                  className={`px-3 pb-3 pt-2.5 border-t ${
                    active
                      ? 'border-amber-500/20 bg-black/25 rounded-b-xl'
                      : 'border-zinc-800/80 bg-zinc-950/60 rounded-b-xl'
                  }`}
                >
                  {item.renderSubOptions()}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Quick Preset Actions */}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => {
            triggerHaptic('selection');
            setExpandedKey(null);
            onChange({
              ...DEFAULT_PHOTO_OVERLAY_SETTINGS,
            });
          }}
          className="min-h-[36px] px-2.5 py-1 rounded-lg border border-zinc-800 bg-[#09090B] text-[11px] font-medium text-zinc-300 hover:text-white hover:border-zinc-700 transition-colors cursor-pointer"
        >
          {t('Výchozí výběr', 'Default preset')}
        </button>
        <button
          type="button"
          onClick={() => {
            triggerHaptic('selection');
            onChange({
              ...settings,
              showFileName: true,
              showExposure: true,
              showFocalLength: true,
              showCamera: true,
              showLens: true,
              showDateTaken: true,
              showFileDetails: true,
              showHistogram: true,
            });
          }}
          className="min-h-[36px] px-2.5 py-1 rounded-lg border border-zinc-800 bg-[#09090B] text-[11px] font-medium text-zinc-300 hover:text-white hover:border-zinc-700 transition-colors cursor-pointer"
        >
          {t('Zobrazit vše', 'Show all')}
        </button>
        <button
          type="button"
          onClick={() => {
            triggerHaptic('selection');
            setExpandedKey(null);
            onChange({
              ...settings,
              showFileName: false,
              showExposure: false,
              showFocalLength: false,
              showCamera: false,
              showLens: false,
              showDateTaken: false,
              showFileDetails: false,
              showHistogram: false,
            });
          }}
          className="min-h-[36px] px-2.5 py-1 rounded-lg border border-zinc-800 bg-[#09090B] text-[11px] font-medium text-zinc-400 hover:text-white hover:border-zinc-700 transition-colors cursor-pointer"
        >
          {t('Skrýt vše', 'Hide all')}
        </button>
      </div>
    </div>
  );
};
