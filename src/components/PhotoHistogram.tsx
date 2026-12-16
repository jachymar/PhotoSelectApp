import React, { useEffect, useMemo, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import type { HistogramDisplayMode, HistogramSize } from '../lib/appSettings';
import { useI18n } from '../lib/i18n';

interface HistogramData {
  r: number[];
  g: number[];
  b: number[];
  luma: number[];
  shadowClipped: boolean;
  highlightClipped: boolean;
  shadowClipPct: number;
  highlightClipPct: number;
}

const BIN_COUNT = 64;
const MAX_CACHE_ENTRIES = 48;
const histogramCache = new Map<string, HistogramData>();

let sharedCanvas: HTMLCanvasElement | null = null;
let sharedCtx: CanvasRenderingContext2D | null = null;

function getSamplingContext(): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === 'undefined') return null;
  if (!sharedCanvas) {
    sharedCanvas = document.createElement('canvas');
    sharedCtx = sharedCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!sharedCanvas || !sharedCtx) return null;
  return { canvas: sharedCanvas, ctx: sharedCtx };
}

function smoothAndNormalize(raw: Float32Array, peak: number): number[] {
  const out = new Array<number>(BIN_COUNT);
  const safePeak = peak > 0 ? peak : 1;
  for (let i = 0; i < BIN_COUNT; i++) {
    const prev = i > 0 ? raw[i - 1] : raw[i];
    const curr = raw[i];
    const next = i < BIN_COUNT - 1 ? raw[i + 1] : raw[i];
    const smoothed = prev * 0.25 + curr * 0.5 + next * 0.25;
    out[i] = Math.min(1, Math.max(0, smoothed / safePeak));
  }
  return out;
}

function computeHistogramFromImage(img: HTMLImageElement): HistogramData | null {
  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return null;
  }
  const sampling = getSamplingContext();
  if (!sampling) return null;

  const { canvas, ctx } = sampling;
  const maxDim = 128;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(16, Math.round(img.naturalWidth * scale));
  const h = Math.max(16, Math.round(img.naturalHeight * scale));

  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;

  let pixels: Uint8ClampedArray;
  try {
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    pixels = ctx.getImageData(0, 0, w, h).data;
  } catch {
    // Cross-origin Drive thumbnail without CORS headers; wait for blob/local image
    return null;
  }

  const rBins = new Float32Array(BIN_COUNT);
  const gBins = new Float32Array(BIN_COUNT);
  const bBins = new Float32Array(BIN_COUNT);
  const lBins = new Float32Array(BIN_COUNT);

  const totalPixels = w * h;
  let shadowClipCount = 0;
  let highlightClipCount = 0;

  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);

    rBins[r >> 2] += 1;
    gBins[g >> 2] += 1;
    bBins[b >> 2] += 1;
    lBins[luma >> 2] += 1;

    if (luma <= 3) shadowClipCount += 1;
    if (luma >= 252) highlightClipCount += 1;
  }

  // Normalize against interior peak (bins 2..61) so clipped blacks/whites don't crush midtones
  let rgbPeak = 0;
  let lumaPeak = 0;
  for (let i = 2; i < BIN_COUNT - 2; i++) {
    if (rBins[i] > rgbPeak) rgbPeak = rBins[i];
    if (gBins[i] > rgbPeak) rgbPeak = gBins[i];
    if (bBins[i] > rgbPeak) rgbPeak = bBins[i];
    if (lBins[i] > lumaPeak) lumaPeak = lBins[i];
  }
  if (rgbPeak <= 0 || lumaPeak <= 0) {
    for (let i = 0; i < BIN_COUNT; i++) {
      if (rBins[i] > rgbPeak) rgbPeak = rBins[i];
      if (gBins[i] > rgbPeak) rgbPeak = gBins[i];
      if (bBins[i] > rgbPeak) rgbPeak = bBins[i];
      if (lBins[i] > lumaPeak) lumaPeak = lBins[i];
    }
  }

  const shadowClipRatio = totalPixels > 0 ? shadowClipCount / totalPixels : 0;
  const highlightClipRatio =
    totalPixels > 0 ? highlightClipCount / totalPixels : 0;

  return {
    r: smoothAndNormalize(rBins, rgbPeak),
    g: smoothAndNormalize(gBins, rgbPeak),
    b: smoothAndNormalize(bBins, rgbPeak),
    luma: smoothAndNormalize(lBins, lumaPeak),
    shadowClipped: shadowClipRatio > 0.015,
    highlightClipped: highlightClipRatio > 0.015,
    shadowClipPct: shadowClipRatio * 100,
    highlightClipPct: highlightClipRatio * 100,
  };
}

function cacheHistogram(key: string, data: HistogramData) {
  if (histogramCache.has(key)) {
    histogramCache.delete(key);
  }
  histogramCache.set(key, data);
  if (histogramCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = histogramCache.keys().next().value;
    if (oldestKey) histogramCache.delete(oldestKey);
  }
}

function buildAreaPath(values: number[], width: number, height: number): string {
  if (values.length === 0) return '';
  const step = width / (values.length - 1);
  let d = `M 0 ${height}`;
  for (let i = 0; i < values.length; i++) {
    const x = (i * step).toFixed(1);
    const y = (height - values[i] * (height - 2) - 1).toFixed(1);
    d += ` L ${x} ${y}`;
  }
  d += ` L ${width} ${height} Z`;
  return d;
}

function buildLinePath(values: number[], width: number, height: number): string {
  if (values.length === 0) return '';
  const step = width / (values.length - 1);
  let d = '';
  for (let i = 0; i < values.length; i++) {
    const x = (i * step).toFixed(1);
    const y = (height - values[i] * (height - 2) - 1).toFixed(1);
    d += `${i === 0 ? 'M' : ' L'} ${x} ${y}`;
  }
  return d;
}

interface PhotoHistogramProps {
  imageUrl?: string;
  imageEl?: HTMLImageElement | null;
  imageVersion?: number;
  mode: HistogramDisplayMode;
  size?: HistogramSize;
  showClipping?: boolean;
  variant?: 'overlay' | 'panel' | 'expanded';
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
  ariaLabel?: string;
  className?: string;
}

export const PhotoHistogram: React.FC<PhotoHistogramProps> = ({
  imageUrl,
  imageEl,
  imageVersion = 0,
  mode,
  size = 'normal',
  showClipping = true,
  variant = 'overlay',
  onClick,
  ariaLabel,
  className = '',
}) => {
  const { t, lang } = useI18n();
  const [data, setData] = useState<HistogramData | null>(() =>
    imageUrl ? histogramCache.get(imageUrl) ?? null : null
  );

  useEffect(() => {
    if (!imageUrl) {
      setData(null);
      return;
    }

    const cached = histogramCache.get(imageUrl);
    if (cached) {
      setData(cached);
      return;
    }

    let cancelled = false;

    const tryFromDomImage = () => {
      if (
        imageEl &&
        imageEl.complete &&
        imageEl.naturalWidth > 0 &&
        imageEl.currentSrc === imageUrl
      ) {
        const computed = computeHistogramFromImage(imageEl);
        if (computed) {
          cacheHistogram(imageUrl, computed);
          if (!cancelled) setData(computed);
          return true;
        }
      }
      return false;
    };

    if (tryFromDomImage()) {
      return () => {
        cancelled = true;
      };
    }

    // Fallback: sample from a lightweight Image decode (for blob:/data:/local URLs)
    if (
      imageUrl.startsWith('blob:') ||
      imageUrl.startsWith('data:') ||
      imageUrl.startsWith('http://localhost') ||
      imageUrl.startsWith('https://localhost') ||
      imageUrl.startsWith('capacitor://')
    ) {
      const loader = new Image();
      loader.decoding = 'async';
      loader.onload = () => {
        if (cancelled) return;
        const computed = computeHistogramFromImage(loader);
        if (computed) {
          cacheHistogram(imageUrl, computed);
          setData(computed);
        } else {
          setData(null);
        }
      };
      loader.onerror = () => {
        if (!cancelled) setData(null);
      };
      loader.src = imageUrl;
    } else {
      setData(null);
    }

    return () => {
      cancelled = true;
    };
  }, [imageUrl, imageEl, imageVersion]);

  const isExpanded = variant === 'expanded';
  const isPanel = variant === 'panel';
  const svgWidth = isExpanded ? 288 : 144;
  const svgHeight = isExpanded ? 116 : 52;

  const paths = useMemo(() => {
    if (!data) return null;
    return {
      r: buildAreaPath(data.r, svgWidth, svgHeight),
      g: buildAreaPath(data.g, svgWidth, svgHeight),
      b: buildAreaPath(data.b, svgWidth, svgHeight),
      lumaArea: buildAreaPath(data.luma, svgWidth, svgHeight),
      lumaLine: buildLinePath(data.luma, svgWidth, svgHeight),
    };
  }, [data, svgWidth, svgHeight]);

  if (!data || !paths) return null;

  const formatPct = (val: number) =>
    `${val.toFixed(1).replace('.', lang === 'cs' ? ',' : '.')} %`;

  const graphContent = (
    <div
      className={`relative overflow-hidden ${
        isExpanded
          ? 'w-full h-[144px] sm:h-[176px] rounded-xl border border-zinc-800/90 bg-[#09090B]'
          : isPanel
            ? 'w-full h-[58px] rounded-lg border border-zinc-800 bg-[#09090B]/90'
            : size === 'compact'
              ? 'w-[84px] h-[32px] sm:w-[104px] sm:h-[38px] rounded-md border border-white/20 bg-black/70 backdrop-blur-sm shadow-lg'
              : 'w-[114px] h-[44px] sm:w-[144px] sm:h-[52px] rounded-lg border border-white/20 bg-black/70 backdrop-blur-sm shadow-lg'
      }`}
    >
      <svg
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        preserveAspectRatio="none"
        className="block w-full h-full"
        aria-hidden="true"
      >
        {isExpanded ? (
          <>
            {[0.2, 0.4, 0.6, 0.8].map((pos) => (
              <line
                key={pos}
                x1={svgWidth * pos}
                y1={0}
                x2={svgWidth * pos}
                y2={svgHeight}
                stroke={
                  pos === 0.4 || pos === 0.6
                    ? 'rgba(255,255,255,0.11)'
                    : 'rgba(255,255,255,0.08)'
                }
                strokeWidth="1"
              />
            ))}
            <line
              x1={0}
              y1={svgHeight * 0.5}
              x2={svgWidth}
              y2={svgHeight * 0.5}
              stroke="rgba(255,255,255,0.06)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
          </>
        ) : (
          <>
            <line
              x1={svgWidth * 0.25}
              y1={0}
              x2={svgWidth * 0.25}
              y2={svgHeight}
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1"
            />
            <line
              x1={svgWidth * 0.5}
              y1={0}
              x2={svgWidth * 0.5}
              y2={svgHeight}
              stroke="rgba(255,255,255,0.12)"
              strokeWidth="1"
            />
            <line
              x1={svgWidth * 0.75}
              y1={0}
              x2={svgWidth * 0.75}
              y2={svgHeight}
              stroke="rgba(255,255,255,0.09)"
              strokeWidth="1"
            />
          </>
        )}

        {mode === 'rgb' ? (
          <>
            <path
              d={paths.r}
              fill={isExpanded ? 'rgba(244, 63, 94, 0.6)' : 'rgba(244, 63, 94, 0.55)'}
              style={{ mixBlendMode: 'screen' }}
            />
            <path
              d={paths.g}
              fill={isExpanded ? 'rgba(34, 197, 94, 0.6)' : 'rgba(34, 197, 94, 0.55)'}
              style={{ mixBlendMode: 'screen' }}
            />
            <path
              d={paths.b}
              fill={isExpanded ? 'rgba(56, 189, 248, 0.65)' : 'rgba(56, 189, 248, 0.6)'}
              style={{ mixBlendMode: 'screen' }}
            />
            <path
              d={paths.lumaLine}
              fill="none"
              stroke="rgba(255, 255, 255, 0.8)"
              strokeWidth={isExpanded ? '1.5' : '1.15'}
              vectorEffect="non-scaling-stroke"
            />
          </>
        ) : (
          <>
            <path
              d={paths.lumaArea}
              fill={isExpanded ? 'rgba(244, 244, 245, 0.48)' : 'rgba(244, 244, 245, 0.42)'}
            />
            <path
              d={paths.lumaLine}
              fill="none"
              stroke="rgba(250, 250, 250, 0.94)"
              strokeWidth={isExpanded ? '1.6' : '1.25'}
              vectorEffect="non-scaling-stroke"
            />
          </>
        )}
      </svg>

      {/* Subtle shadow/highlight clipping ticks */}
      {(showClipping || isExpanded) && data.shadowClipped && (
        <span
          aria-hidden="true"
          className={`absolute rounded-full bg-sky-400/95 ${
            isExpanded ? 'top-2 left-2 h-2 w-2' : 'top-1 left-1 h-1.5 w-1.5'
          }`}
        />
      )}
      {(showClipping || isExpanded) && data.highlightClipped && (
        <span
          aria-hidden="true"
          className={`absolute rounded-full bg-rose-400/95 ${
            isExpanded ? 'top-2 right-2 h-2 w-2' : 'top-1 right-1 h-1.5 w-1.5'
          }`}
        />
      )}

      {/* Subtle expand affordance icon on clickable compact overlay */}
      {onClick && !isExpanded && (
        <span
          aria-hidden="true"
          className="absolute bottom-1 right-1 flex h-4 w-4 items-center justify-center rounded bg-black/60 text-zinc-300/85"
        >
          <Maximize2 className="h-2.5 w-2.5" />
        </span>
      )}
    </div>
  );

  if (isExpanded) {
    return (
      <div className={`space-y-2 ${className}`}>
        {onClick ? (
          <button
            type="button"
            onClick={onClick}
            onTouchStart={(e) => e.stopPropagation()}
            aria-label={
              ariaLabel || t('Zmenšit histogram', 'Shrink histogram')
            }
            className="block w-full text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-400 rounded-xl"
          >
            {graphContent}
          </button>
        ) : (
          graphContent
        )}

        <div className="grid grid-cols-5 text-center font-mono text-[10px] text-zinc-500">
          <span>{t('Černá', 'Blacks')}</span>
          <span>{t('Stíny', 'Shadows')}</span>
          <span>{t('Středy', 'Mids')}</span>
          <span>{t('Světla', 'Highs')}</span>
          <span>{t('Bílá', 'Whites')}</span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-zinc-800/80 font-mono text-[11px] tabular-nums">
          <span
            className={`inline-flex items-center gap-1.5 ${
              data.shadowClipped ? 'text-sky-300 font-medium' : 'text-zinc-400'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                data.shadowClipped ? 'bg-sky-400' : 'bg-zinc-600'
              }`}
              aria-hidden="true"
            />
            {t('Podexponováno', 'Shadows')}: {formatPct(data.shadowClipPct)}
          </span>
          <span
            className={`inline-flex items-center gap-1.5 ${
              data.highlightClipped
                ? 'text-rose-300 font-medium'
                : 'text-zinc-400'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                data.highlightClipped ? 'bg-rose-400' : 'bg-zinc-600'
              }`}
              aria-hidden="true"
            />
            {t('Přepaly', 'Highlights')}: {formatPct(data.highlightClipPct)}
          </span>
        </div>
      </div>
    );
  }

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        onTouchStart={(e) => e.stopPropagation()}
        aria-label={ariaLabel || t('Zvětšit histogram', 'Enlarge histogram')}
        className={`pointer-events-auto block text-left rounded-lg cursor-pointer active:scale-[0.97] transition-transform focus-visible:outline-2 focus-visible:outline-amber-400 ${
          isPanel ? 'w-full' : ''
        } ${className}`}
      >
        {graphContent}
      </button>
    );
  }

  return (
    <div aria-label={ariaLabel || 'Histogram'} className={className}>
      {graphContent}
    </div>
  );
};
