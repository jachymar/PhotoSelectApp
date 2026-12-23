import React from 'react';
import type { EvaluatedFace } from '../lib/faceAnalyzer';

export interface FaceOverlayImageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface FaceAnalysisOverlayProps {
  faces: EvaluatedFace[];
  imageRect: FaceOverlayImageRect | null;
  visible: boolean;
  lang: 'cs' | 'en';
}

export const FaceAnalysisOverlay: React.FC<FaceAnalysisOverlayProps> = React.memo(
  ({ faces, imageRect, visible, lang }) => {
    if (!visible || !imageRect || imageRect.width <= 0 || imageRect.height <= 0 || faces.length === 0) {
      return null;
    }

    return (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute z-10 overflow-hidden"
        style={{
          left: `${imageRect.left}px`,
          top: `${imageRect.top}px`,
          width: `${imageRect.width}px`,
          height: `${imageRect.height}px`,
        }}
      >
        {faces.map((face, idx) => {
          const isBlink = face.status === 'blink';
          const isWarn = face.status === 'looking_away' || face.status === 'blurry';

          const boxClass = isBlink
            ? 'border-rose-500 bg-rose-500/15 shadow-[0_0_8px_rgba(244,63,94,0.45)]'
            : isWarn
              ? 'border-amber-400 bg-amber-500/12 shadow-[0_0_8px_rgba(251,191,36,0.35)]'
              : 'border-emerald-400/90 bg-emerald-500/8';

          const pillClass = isBlink
            ? 'bg-rose-600/95 text-white'
            : 'bg-amber-500/95 text-zinc-950';

          const shortLabel = isBlink
            ? lang === 'en'
              ? 'Blink'
              : 'Zavřené oči'
            : face.status === 'blurry'
              ? lang === 'en'
                ? 'Blurry'
                : 'Rozmazaný'
              : face.status === 'looking_away'
                ? lang === 'en'
                  ? 'Away'
                  : 'Mimo'
                : null;

          const topPct = face.bbox.y * 100;
          const placeLabelBelow = topPct < 10;

          return (
            <div
              key={`${idx}-${face.bbox.x.toFixed(3)}-${face.bbox.y.toFixed(3)}`}
              className={`absolute rounded-md border-[1.5px] sm:border-2 ${boxClass}`}
              style={{
                left: `${face.bbox.x * 100}%`,
                top: `${topPct}%`,
                width: `${face.bbox.width * 100}%`,
                height: `${face.bbox.height * 100}%`,
              }}
            >
              {shortLabel && (
                <span
                  className={`absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded px-1 py-[1px] text-[9px] sm:text-[10px] font-semibold leading-tight shadow ${pillClass} ${
                    placeLabelBelow ? 'top-full mt-0.5' : 'bottom-full mb-0.5'
                  }`}
                >
                  {shortLabel}
                </span>
              )}
            </div>
          );
        })}
      </div>
    );
  }
);

FaceAnalysisOverlay.displayName = 'FaceAnalysisOverlay';
