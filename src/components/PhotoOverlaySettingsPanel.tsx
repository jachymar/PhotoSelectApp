import React from 'react';
import { BarChart3, Check } from 'lucide-react';
import {
  DEFAULT_PHOTO_OVERLAY_SETTINGS,
  HistogramDisplayMode,
  PhotoOverlaySettings,
} from '../lib/appSettings';
import { triggerHaptic } from '../lib/haptics';
import { useI18n } from '../lib/i18n';

interface PhotoOverlaySettingsPanelProps {
  settings: PhotoOverlaySettings;
  onChange: (next: PhotoOverlaySettings) => void;
  compact?: boolean;
}

type BooleanSettingKey = {
  [K in keyof PhotoOverlaySettings]: PhotoOverlaySettings[K] extends boolean
    ? K
    : never;
}[keyof PhotoOverlaySettings];

export const PhotoOverlaySettingsPanel: React.FC<
  PhotoOverlaySettingsPanelProps
> = ({ settings, onChange, compact = false }) => {
  const { t } = useI18n();

  const toggleKey = (key: BooleanSettingKey) => {
    triggerHaptic('selection');
    onChange({
      ...settings,
      [key]: !settings[key],
    });
  };

  const setHistogramMode = (mode: HistogramDisplayMode) => {
    triggerHaptic('selection');
    onChange({
      ...settings,
      histogramMode: mode,
    });
  };

  const items: {
    key: BooleanSettingKey;
    label: string;
    example: string;
  }[] = [
    {
      key: 'showFileName',
      label: t('Číslo a název fotky', 'Photo number & filename'),
      example: '#12/145 · IMG_4821.CR3',
    },
    {
      key: 'showExposure',
      label: t('Expozice (clona, čas, ISO)', 'Exposure (aperture, shutter, ISO)'),
      example: 'f/2.8 · 1/1000 s · ISO 400',
    },
    {
      key: 'showFocalLength',
      label: t('Ohnisková vzdálenost', 'Focal length'),
      example: '85 mm',
    },
    {
      key: 'showDateTaken',
      label: t('Datum a čas pořízení', 'Date & time taken'),
      example: '14. 5. 2025 18:24',
    },
    {
      key: 'showCamera',
      label: t('Fotoaparát', 'Camera'),
      example: 'Canon EOS R6',
    },
    {
      key: 'showLens',
      label: t('Objektiv', 'Lens'),
      example: 'RF 70-200mm F2.8L',
    },
    {
      key: 'showFileDetails',
      label: t('Formát, velikost a rozlišení', 'Format, size & resolution'),
      example: 'CR3 · 28,4 MB · 6000×4000',
    },
    {
      key: 'showHistogram',
      label: t('Histogram na fotce', 'On-photo histogram'),
      example: t('Živý graf jasu a barev (RGB)', 'Live luminance & RGB graph'),
    },
  ];

  const previewMetaParts: string[] = [];
  if (settings.showExposure) previewMetaParts.push('f/2.8 · 1/1000 s · ISO 400');
  if (settings.showFocalLength) previewMetaParts.push('85 mm');
  if (settings.showCamera) previewMetaParts.push('EOS R6');
  if (settings.showLens) previewMetaParts.push('RF 70-200mm');
  if (settings.showDateTaken) previewMetaParts.push('14. 5. 18:24');
  if (settings.showFileDetails) previewMetaParts.push('CR3 · 28,4 MB');

  const hasAnyOverlay =
    settings.showFileName ||
    previewMetaParts.length > 0 ||
    settings.showHistogram;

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
              {settings.showFileName && (
                <span className="text-xs font-semibold text-zinc-100">
                  #12/145 · IMG_4821.CR3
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
            className="shrink-0 w-[72px] h-[28px] rounded-md border border-white/15 bg-black/75 overflow-hidden p-0.5 flex items-end"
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
          </div>
        )}
      </div>

      {/* Toggle Checklist */}
      <div
        className={
          compact
            ? 'grid grid-cols-1 gap-1.5'
            : 'grid grid-cols-1 sm:grid-cols-2 gap-2'
        }
      >
        {items.map((item) => {
          const active = settings[item.key];
          return (
            <button
              key={item.key}
              type="button"
              role="switch"
              aria-checked={active}
              onClick={() => toggleKey(item.key)}
              className={`min-h-[44px] w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                active
                  ? 'border-amber-500/55 bg-amber-500/10 text-zinc-100'
                  : 'border-zinc-800 bg-[#09090B] text-zinc-300 hover:border-zinc-700'
              }`}
            >
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium leading-snug break-words">
                  {item.label}
                </p>
                <p className="mt-0.5 font-mono text-[11px] text-zinc-500 leading-snug break-words">
                  {item.example}
                </p>
              </div>
              <span
                aria-hidden="true"
                className={`shrink-0 h-5 w-5 rounded-md border inline-flex items-center justify-center transition-colors ${
                  active
                    ? 'border-amber-400 bg-amber-500 text-zinc-950'
                    : 'border-zinc-700 bg-zinc-900 text-transparent'
                }`}
              >
                <Check className="w-3.5 h-3.5 stroke-[2.75]" />
              </span>
            </button>
          );
        })}
      </div>

      {/* Histogram Mode Selector (visible when histogram is enabled) */}
      {settings.showHistogram && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-zinc-800/90 bg-[#09090B] px-3 py-2.5">
          <div className="flex items-center gap-2 text-xs text-zinc-300">
            <BarChart3 className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
            <span>{t('Typ histogramu', 'Histogram mode')}</span>
          </div>
          <div
            className="grid grid-cols-2 sm:flex items-center gap-1 p-0.5 rounded-lg border border-zinc-800 bg-[#141417] w-full sm:w-auto"
            role="group"
            aria-label={t('Typ histogramu', 'Histogram mode')}
          >
            {(
              [
                { id: 'rgb', label: t('Barevný RGB', 'Color RGB') },
                { id: 'luma', label: t('Jas (Luminance)', 'Luminance') },
              ] as { id: HistogramDisplayMode; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setHistogramMode(opt.id)}
                className={`min-h-[34px] px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer text-center ${
                  settings.histogramMode === opt.id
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

      {/* Quick Preset Actions */}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => {
            triggerHaptic('selection');
            onChange({
              ...DEFAULT_PHOTO_OVERLAY_SETTINGS,
              histogramMode: settings.histogramMode,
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
              showFileName: true,
              showExposure: true,
              showFocalLength: true,
              showCamera: true,
              showLens: true,
              showDateTaken: true,
              showFileDetails: true,
              showHistogram: true,
              histogramMode: settings.histogramMode,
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
            onChange({
              showFileName: false,
              showExposure: false,
              showFocalLength: false,
              showCamera: false,
              showLens: false,
              showDateTaken: false,
              showFileDetails: false,
              showHistogram: false,
              histogramMode: settings.histogramMode,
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
