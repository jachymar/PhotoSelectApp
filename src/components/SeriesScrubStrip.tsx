import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowDownWideNarrow,
  Check,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Plus,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { PhotoBurstGroup, PhotoShotItem } from '../lib/burstGrouping';
import {
  DeleteModeState,
  SelectModeState,
  WorkflowMode,
} from '../lib/cullPersistence';
import type { EvaluatedPhotoFaceAnalysis } from '../lib/faceAnalyzer';
import type { FaceAnalysisProgress } from '../lib/faceAnalyzerClient';
import {
  ResolvedPhotoMedia,
  getCachedFilmstripThumbnailUrl,
  getFilmstripThumbnailUrl,
  invalidateThumbnailCache,
  predecodeAndRetainImage,
  resolveFilmstripThumbnailUrl,
} from '../lib/rawParser';
import {
  beginActiveGesture,
  markInteractionActive,
} from '../lib/interactionGate';
import { useI18n } from '../lib/i18n';

interface SeriesScrubStripProps {
  workflowMode: WorkflowMode;
  allOrderedShots: PhotoShotItem[];
  seriesShotIds: Set<string>;
  burstGroupByShotId?: Map<string, PhotoBurstGroup>;
  activeShotId: string | null;
  selectStateByShotId: Record<string, SelectModeState>;
  deleteStateByShotId: Record<string, DeleteModeState>;
  autoDimmedShotIds: Set<string>;
  isEditingSeries: boolean;
  isLockedManual?: boolean;
  seriesPositionLabel?: string;
  selectedMultiIds: Set<string>;
  accessToken?: string | null;
  tempPreviewMap: Record<string, string>;
  sharpMediaMap: Record<string, ResolvedPhotoMedia>;
  onSelectShot: (shotId: string) => void;
  onToggleShotInSeries: (shotId: string) => void;
  onToggleEditingSeries: () => void;
  onToggleMultiSelectShot: (shotId: string) => void;
  onConfirmMultiSelect: () => void;
  onSkipEntireSeries?: () => void;
  onDeleteEntireSeries?: () => void;
  onCloseSeries: () => void;
  faceAnalysisByShotId?: Record<string, EvaluatedPhotoFaceAnalysis>;
  faceAnalysisProgress?: FaceAnalysisProgress | null;
  faceAnalysisError?: string | null;
  faceSortMode?: 'chronological' | 'best';
  onAnalyzeSeriesFaces?: () => void;
  onCancelAnalyzeSeriesFaces?: () => void;
  onDismissFaceAnalysisError?: () => void;
  onToggleFaceSortMode?: () => void;
}

const CONTEXT_NEIGHBOR_RADIUS = 8;
const THUMB_CONCURRENCY = 4;
const EDGE_AUTO_SCROLL_ZONE_PX = 48;

const SeriesScrubStripInner: React.FC<SeriesScrubStripProps> = ({
  workflowMode,
  allOrderedShots,
  seriesShotIds,
  burstGroupByShotId,
  activeShotId,
  selectStateByShotId,
  deleteStateByShotId,
  autoDimmedShotIds,
  isEditingSeries,
  isLockedManual = false,
  selectedMultiIds,
  accessToken,
  tempPreviewMap,
  sharpMediaMap,
  onSelectShot,
  onToggleShotInSeries,
  onToggleEditingSeries,
  onToggleMultiSelectShot,
  onConfirmMultiSelect,
  onSkipEntireSeries,
  onDeleteEntireSeries,
  onCloseSeries,
  faceAnalysisByShotId,
  faceAnalysisProgress = null,
  faceAnalysisError = null,
  faceSortMode = 'chronological',
  onAnalyzeSeriesFaces,
  onCancelAnalyzeSeriesFaces,
  onDismissFaceAnalysisError,
  onToggleFaceSortMode,
}) => {
  const { t, plural } = useI18n();
  const trackRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const cachedRectsRef = useRef<
    Array<{ shot: PhotoShotItem; left: number; right: number; center: number }>
  >([]);
  const gestureReleaseRef = useRef<(() => void) | null>(null);
  const isScrubbingRef = useRef(false);
  const pendingScrubRef = useRef<{ pointerId: number; startX: number } | null>(
    null
  );
  const lastScrubShotIdRef = useRef<string | null>(null);
  const justSelectedOnPointerDownRef = useRef<string | null>(null);
  const lastPointerClientXRef = useRef<number | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const lastTapRef = useRef<{ shotId: string; time: number } | null>(null);
  const skipAutoCenterOnceRef = useRef(false);
  const sharpMediaMapRef = useRef(sharpMediaMap);
  sharpMediaMapRef.current = sharpMediaMap;
  const tempPreviewMapRef = useRef(tempPreviewMap);
  tempPreviewMapRef.current = tempPreviewMap;
  const predecodedUrlsRef = useRef<Set<string>>(new Set());

  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const thumbsRef = useRef(thumbs);
  thumbsRef.current = thumbs;
  const failedRetryRef = useRef<
    Map<string, { attempts: number; retryAt: number }>
  >(new Map());
  const [thumbRetryTick, setThumbRetryTick] = useState(0);

  const isFreeScrollMode = isEditingSeries;
  const isDeleteMode = workflowMode === 'delete';

  // Extract active series shots (in Výběr keep all shots visible including grayed siblings;
  // in Mazání filter out already-trashed shots so user compares remaining candidates)
  const { seriesShots, displayShots } = useMemo(() => {
    const inSeries: PhotoShotItem[] = [];
    let minIdx = allOrderedShots.length;
    let maxIdx = -1;

    for (let i = 0; i < allOrderedShots.length; i++) {
      const s = allOrderedShots[i];
      if (seriesShotIds.has(s.id)) {
        const delState = deleteStateByShotId[s.id] || 'unrated';
        if (!isDeleteMode || delState !== 'trash') {
          inSeries.push(s);
        }
        if (i < minIdx) minIdx = i;
        if (i > maxIdx) maxIdx = i;
      }
    }

    if (!isEditingSeries || minIdx > maxIdx) {
      const ordered =
        !isEditingSeries &&
        faceSortMode === 'best' &&
        faceAnalysisByShotId &&
        inSeries.some((s) => Boolean(faceAnalysisByShotId[s.id]))
          ? inSeries.slice().sort((a, b) => {
              const ra = faceAnalysisByShotId[a.id]?.rank ?? Number.POSITIVE_INFINITY;
              const rb = faceAnalysisByShotId[b.id]?.rank ?? Number.POSITIVE_INFINITY;
              return ra - rb;
            })
          : inSeries;
      return {
        seriesShots: ordered,
        displayShots: ordered,
      };
    }

    let start = Math.max(0, minIdx - CONTEXT_NEIGHBOR_RADIUS);
    let end = Math.min(
      allOrderedShots.length - 1,
      maxIdx + CONTEXT_NEIGHBOR_RADIUS
    );

    if (burstGroupByShotId) {
      const startGroup = burstGroupByShotId.get(allOrderedShots[start].id);
      if (startGroup) {
        while (
          start > 0 &&
          burstGroupByShotId.get(allOrderedShots[start - 1].id)?.id ===
            startGroup.id
        ) {
          start--;
        }
      }
      const endGroup = burstGroupByShotId.get(allOrderedShots[end].id);
      if (endGroup) {
        while (
          end < allOrderedShots.length - 1 &&
          burstGroupByShotId.get(allOrderedShots[end + 1].id)?.id ===
            endGroup.id
        ) {
          end++;
        }
      }
    }

    const withContext: PhotoShotItem[] = [];
    for (let i = start; i <= end; i++) {
      const s = allOrderedShots[i];
      const delState = deleteStateByShotId[s.id] || 'unrated';
      if (!isDeleteMode || delState !== 'trash') {
        withContext.push(s);
      }
    }
    return {
      seriesShots: inSeries,
      displayShots: withContext,
    };
  }, [
    allOrderedShots,
    seriesShotIds,
    burstGroupByShotId,
    deleteStateByShotId,
    isDeleteMode,
    isEditingSeries,
    faceSortMode,
    faceAnalysisByShotId,
  ]);

  const thumbTargetShots = useMemo(() => {
    return isEditingSeries ? displayShots : seriesShots;
  }, [isEditingSeries, displayShots, seriesShots]);

  useEffect(() => {
    if (thumbTargetShots.length === 0) return;

    const controller = new AbortController();
    const pending: PhotoShotItem[] = [];
    const syncHits: Record<string, string> = {};
    const now = Date.now();

    for (const shot of thumbTargetShots) {
      const file = shot.primary;
      const failInfo = failedRetryRef.current.get(file.id);
      if (
        thumbsRef.current[file.id] ||
        sharpMediaMapRef.current[file.id]?.url ||
        tempPreviewMapRef.current[file.id] ||
        (failInfo && (failInfo.attempts >= 3 || now < failInfo.retryAt))
      ) {
        continue;
      }
      const cached = getCachedFilmstripThumbnailUrl(file.id);
      if (cached) {
        syncHits[file.id] = cached;
        continue;
      }
      const fastDrive = getFilmstripThumbnailUrl(file.thumbnailLink);
      if (fastDrive && (!file.sourceKind || file.sourceKind === 'drive')) {
        syncHits[file.id] = fastDrive;
        continue;
      }
      pending.push(shot);
    }

    if (Object.keys(syncHits).length > 0) {
      setThumbs((prev) => ({ ...prev, ...syncHits }));
    }

    if (pending.length === 0) return;

    let cursor = 0;
    const batch: Record<string, string> = {};
    let flushTimer: number | null = null;
    let retryTimer: number | null = null;

    const flush = () => {
      flushTimer = null;
      const keys = Object.keys(batch);
      if (keys.length === 0) return;
      const copy = { ...batch };
      for (const k of keys) delete batch[k];
      setThumbs((prev) => ({ ...prev, ...copy }));
    };

    const scheduleFlush = () => {
      if (flushTimer !== null) return;
      flushTimer = window.setTimeout(() => {
        if (!controller.signal.aborted) flush();
      }, 45);
    };

    const worker = async () => {
      while (!controller.signal.aborted && cursor < pending.length) {
        const shot = pending[cursor++];
        const url = await resolveFilmstripThumbnailUrl(
          accessToken,
          shot.primary,
          controller.signal
        );
        if (controller.signal.aborted) return;
        if (url) {
          failedRetryRef.current.delete(shot.primary.id);
          batch[shot.primary.id] = url;
          if (Object.keys(batch).length >= 6) {
            flush();
          } else {
            scheduleFlush();
          }
        } else {
          const prevAttempts =
            failedRetryRef.current.get(shot.primary.id)?.attempts || 0;
          const nextAttempts = prevAttempts + 1;
          failedRetryRef.current.set(shot.primary.id, {
            attempts: nextAttempts,
            retryAt: Date.now() + 1600 * nextAttempts,
          });
          if (nextAttempts < 3 && retryTimer === null) {
            retryTimer = window.setTimeout(() => {
              retryTimer = null;
              setThumbRetryTick((t) => t + 1);
            }, 1650 * nextAttempts);
          }
        }
      }
    };

    void Promise.all(
      Array.from(
        { length: Math.min(THUMB_CONCURRENCY, pending.length) },
        () => worker()
      )
    ).then(() => {
      if (!controller.signal.aborted) flush();
    });

    return () => {
      controller.abort();
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
      }
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
    };
  }, [thumbTargetShots, accessToken, thumbRetryTick]);

  // Pre-decode full-res frames for the open series only when a genuinely new URL arrives
  useEffect(() => {
    const seen = predecodedUrlsRef.current;
    if (seen.size > 160) {
      seen.clear();
    }
    for (const shot of seriesShots) {
      const fileId = shot.primary.id;
      const sharpUrl = sharpMediaMap[fileId]?.url;
      const tempUrl = tempPreviewMap[fileId];
      const stripUrl =
        thumbs[fileId] ||
        getCachedFilmstripThumbnailUrl(fileId) ||
        getFilmstripThumbnailUrl(shot.primary.thumbnailLink);
      const primaryUrl = sharpUrl || tempUrl;
      if (primaryUrl && !seen.has(primaryUrl)) {
        seen.add(primaryUrl);
        predecodeAndRetainImage(primaryUrl, 12_000, true);
      }
      if (stripUrl && !seen.has(stripUrl)) {
        seen.add(stripUrl);
        predecodeAndRetainImage(stripUrl, 6_000, false);
      }
    }
  }, [seriesShots, sharpMediaMap, tempPreviewMap, thumbs]);

  useEffect(() => {
    if (
      !activeShotId ||
      isScrubbingRef.current ||
      pendingScrubRef.current !== null
    ) {
      return;
    }
    if (skipAutoCenterOnceRef.current) {
      skipAutoCenterOnceRef.current = false;
      return;
    }
    const btn = itemRefs.current.get(activeShotId);
    if (btn) {
      btn.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
        inline: 'center',
      });
    }
  }, [activeShotId, displayShots.length]);

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) {
      window.cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopAutoScroll();
      gestureReleaseRef.current?.();
      gestureReleaseRef.current = null;
    };
  }, [stopAutoScroll]);

  const refreshCachedRects = useCallback(() => {
    const rects: Array<{
      shot: PhotoShotItem;
      left: number;
      right: number;
      center: number;
    }> = [];
    for (const shot of seriesShots) {
      const el = itemRefs.current.get(shot.id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      rects.push({
        shot,
        left: r.left,
        right: r.right,
        center: (r.left + r.right) / 2,
      });
    }
    cachedRectsRef.current = rects;
    return rects;
  }, [seriesShots]);

  const resolveSeriesShotAtClientX = useCallback(
    (clientX: number, forceRefresh = false): PhotoShotItem | null => {
      if (seriesShots.length === 0) return null;
      const rects =
        forceRefresh || cachedRectsRef.current.length !== seriesShots.length
          ? refreshCachedRects()
          : cachedRectsRef.current;

      let bestShot: PhotoShotItem | null = null;
      let bestDist = Infinity;

      for (let i = 0; i < rects.length; i++) {
        const entry = rects[i];
        if (clientX >= entry.left && clientX <= entry.right) {
          return entry.shot;
        }
        const dist = Math.abs(clientX - entry.center);
        if (dist < bestDist) {
          bestDist = dist;
          bestShot = entry.shot;
        }
      }
      return bestShot;
    },
    [seriesShots.length, refreshCachedRects]
  );

  const ensureEdgeAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) return;

    const tick = () => {
      const track = trackRef.current;
      const clientX = lastPointerClientXRef.current;
      if (
        !isScrubbingRef.current ||
        !track ||
        clientX === null ||
        isFreeScrollMode
      ) {
        autoScrollRafRef.current = null;
        return;
      }

      const rect = track.getBoundingClientRect();
      let delta = 0;
      if (clientX < rect.left + EDGE_AUTO_SCROLL_ZONE_PX && track.scrollLeft > 0) {
        const ratio = Math.min(
          1,
          Math.max(
            0.2,
            (rect.left + EDGE_AUTO_SCROLL_ZONE_PX - clientX) /
              EDGE_AUTO_SCROLL_ZONE_PX
          )
        );
        delta = -Math.round(4 + ratio * 13);
      } else if (
        clientX > rect.right - EDGE_AUTO_SCROLL_ZONE_PX &&
        track.scrollLeft + track.clientWidth < track.scrollWidth - 1
      ) {
        const ratio = Math.min(
          1,
          Math.max(
            0.2,
            (clientX - (rect.right - EDGE_AUTO_SCROLL_ZONE_PX)) /
              EDGE_AUTO_SCROLL_ZONE_PX
          )
        );
        delta = Math.round(4 + ratio * 13);
      }

      if (delta !== 0) {
        track.scrollLeft += delta;
        const hit = resolveSeriesShotAtClientX(clientX, true);
        if (hit && hit.id !== lastScrubShotIdRef.current) {
          lastScrubShotIdRef.current = hit.id;
          onSelectShot(hit.id);
        }
        autoScrollRafRef.current = window.requestAnimationFrame(tick);
      } else {
        autoScrollRafRef.current = null;
      }
    };

    autoScrollRafRef.current = window.requestAnimationFrame(tick);
  }, [isFreeScrollMode, resolveSeriesShotAtClientX, onSelectShot]);

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isFreeScrollMode) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    if (!gestureReleaseRef.current) {
      gestureReleaseRef.current = beginActiveGesture(12_000, 140);
    } else {
      markInteractionActive(150);
    }
    pendingScrubRef.current = { pointerId: e.pointerId, startX: e.clientX };
    lastPointerClientXRef.current = e.clientX;

    // Snapshot all item rects ONCE on pointerdown (zero DOM reflows during pointermove!)
    const hit = resolveSeriesShotAtClientX(e.clientX, true);
    if (hit && hit.id !== activeShotId) {
      justSelectedOnPointerDownRef.current = hit.id;
      lastScrubShotIdRef.current = hit.id;
      const track = trackRef.current;
      const cached = cachedRectsRef.current.find((r) => r.shot.id === hit.id);
      if (track && cached) {
        const trackRect = track.getBoundingClientRect();
        if (
          cached.left >= trackRect.left + 4 &&
          cached.right <= trackRect.right - 4
        ) {
          skipAutoCenterOnceRef.current = true;
        }
      }
      onSelectShot(hit.id);
    } else {
      justSelectedOnPointerDownRef.current = null;
      lastScrubShotIdRef.current = activeShotId;
    }
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isFreeScrollMode) return;

    if (!isScrubbingRef.current) {
      const pending = pendingScrubRef.current;
      if (!pending || pending.pointerId !== e.pointerId) return;
      if (Math.abs(e.clientX - pending.startX) < 3) return;

      isScrubbingRef.current = true;
      justSelectedOnPointerDownRef.current = null;
      lastTapRef.current = null;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failure
      }
    }

    markInteractionActive(150);
    lastPointerClientXRef.current = e.clientX;
    // Pure in-memory rect lookup — zero getBoundingClientRect() layout thrashing!
    const hit = resolveSeriesShotAtClientX(e.clientX, false);
    if (hit && hit.id !== lastScrubShotIdRef.current) {
      lastScrubShotIdRef.current = hit.id;
      onSelectShot(hit.id);
    }
    ensureEdgeAutoScroll();
  };

  const handleTrackPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    pendingScrubRef.current = null;
    gestureReleaseRef.current?.();
    gestureReleaseRef.current = null;
    cachedRectsRef.current = [];
    if (!isScrubbingRef.current) return;
    const releasedShotId = lastScrubShotIdRef.current || activeShotId;
    isScrubbingRef.current = false;
    lastScrubShotIdRef.current = null;
    lastPointerClientXRef.current = null;
    stopAutoScroll();
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release error
      }
    }
    if (releasedShotId) {
      const btn = itemRefs.current.get(releasedShotId);
      btn?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
        inline: 'center',
      });
    }
  };

  const activeIdxInSeries = activeShotId
    ? seriesShots.findIndex((s) => s.id === activeShotId)
    : -1;

  const selectedInActiveSeriesCount = useMemo(
    () => seriesShots.filter((s) => selectedMultiIds.has(s.id)).length,
    [seriesShots, selectedMultiIds]
  );
  const hasPinnedShots = !isEditingSeries && selectedInActiveSeriesCount > 0;
  const isActivePinned = Boolean(
    activeShotId && selectedMultiIds.has(activeShotId)
  );

  const getShotThumbUrl = (shot: PhotoShotItem): string | null => {
    const fileId = shot.primary.id;
    return (
      thumbs[fileId] ||
      getCachedFilmstripThumbnailUrl(fileId) ||
      getFilmstripThumbnailUrl(shot.primary.thumbnailLink) ||
      tempPreviewMap[fileId] ||
      sharpMediaMap[fileId]?.url ||
      null
    );
  };

  return (
    <div
      aria-label={t(
        'Otevřená série pro porovnání snímků',
        'Open series comparison strip'
      )}
      className={`shrink-0 w-full rounded-xl border-2 bg-[#0D0D10]/98 overflow-hidden select-none ${
        hasPinnedShots
          ? 'border-emerald-400/80 shadow-[0_0_24px_rgba(16,185,129,0.16)]'
          : 'border-amber-400/75 shadow-[0_0_24px_rgba(245,158,11,0.12)]'
      }`}
    >
      {/* Top Bar of Open Series */}
      <div
        className={`flex items-center justify-between gap-1.5 sm:gap-2 px-2 sm:px-3 py-1 sm:py-1.5 border-b border-zinc-800/90 text-[11px] sm:text-xs overflow-x-auto no-scrollbar ${
          hasPinnedShots ? 'bg-emerald-500/12' : 'bg-amber-500/10'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0 truncate tabular-nums">
          <Layers
            className={`w-3.5 h-3.5 shrink-0 ${
              hasPinnedShots ? 'text-emerald-400' : 'text-amber-400'
            }`}
            aria-hidden="true"
          />
          {isLockedManual && (
            <span
              title={t(
                'Ručně upravená a uzamčená série',
                'Manually edited and locked series'
              )}
              className="inline-flex items-center justify-center text-amber-300 shrink-0"
            >
              <Lock className="w-3 h-3" aria-hidden="true" />
            </span>
          )}
          <span
            className={`font-mono font-semibold whitespace-nowrap ${
              hasPinnedShots ? 'text-emerald-200' : 'text-amber-200'
            }`}
          >
            {isEditingSeries
              ? `${t('Úprava', 'Edit')} · ${seriesShots.length}`
              : activeIdxInSeries >= 0
                ? `${activeIdxInSeries + 1}/${seriesShots.length}`
                : `${seriesShots.length}×`}
          </span>
          {hasPinnedShots && (
            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-200 whitespace-nowrap shrink-0">
              <Check className="w-2.5 h-2.5 stroke-[3]" aria-hidden="true" />
              {selectedInActiveSeriesCount}
            </span>
          )}
          <span aria-hidden="true" className="hidden md:inline text-zinc-500">
            ·
          </span>
          <span className="hidden md:inline text-[11px] text-zinc-300 truncate">
            {isEditingSeries
              ? seriesShots.length <= 1
                ? t(
                    'V okolí nebyly podobné fotky · klepnutím připojíte snímek nebo celou sérii',
                    'No similar neighbors found · tap to add a photo or merge a whole series'
                  )
                : t(
                    'Klepnutím na vedlejší sérii ji připojíte celou · vybrané lze odebírat po jedné',
                    'Tap a neighboring series to merge it · tap included shots to remove individually'
                  )
              : isDeleteMode
                ? t(
                    'Klepnutím na + Přidat nebo na aktivní miniaturu připnete fotky · vpravo sérii dokončíte a zbytek smažete',
                    'Tap + Add or the active thumbnail to pin keepers · swipe right to finish and delete the rest'
                  )
                : t(
                    'Klepnutím na + Přidat nebo na aktivní miniaturu připnete fotky · vpravo sérii dokončíte ★',
                    'Tap + Add or the active thumbnail to pin picks · swipe right to finish the series ★'
                  )}
          </span>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          {!isEditingSeries &&
            seriesShots.length >= 2 &&
            (onAnalyzeSeriesFaces || onToggleFaceSortMode) && (() => {
              const hasAnyAnalysis = Boolean(
                faceAnalysisByShotId &&
                  seriesShots.some((s) => Boolean(faceAnalysisByShotId[s.id]))
              );
              const isAnalyzing = Boolean(faceAnalysisProgress);
              return (
                <>
                  {hasAnyAnalysis && onToggleFaceSortMode && (
                    <button
                      type="button"
                      onClick={onToggleFaceSortMode}
                      title={
                        faceSortMode === 'best'
                          ? t('Seřazeno od nejlepší fotky (klepněte pro časové pořadí)', 'Sorted best-first (tap for chronological order)')
                          : t('Časové pořadí (klepněte pro seřazení od nejlepší)', 'Chronological order (tap to sort best-first)')
                      }
                      aria-label={t('Přepnout řazení série', 'Toggle series sort order')}
                      className={`min-h-[30px] sm:min-h-[32px] inline-flex items-center gap-1 px-2 py-0.5 sm:py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        faceSortMode === 'best'
                          ? 'border-amber-400/75 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                          : 'border-zinc-700 bg-[#141417] text-zinc-200 hover:border-amber-400/60'
                      }`}
                    >
                      <ArrowDownWideNarrow className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>
                        {faceSortMode === 'best'
                          ? t('Nejlepší', 'Best')
                          : t('Čas', 'Time')}
                      </span>
                    </button>
                  )}
                  {onAnalyzeSeriesFaces && !hasAnyAnalysis && (
                    <button
                      type="button"
                      disabled={isAnalyzing}
                      onClick={onAnalyzeSeriesFaces}
                      aria-label={t('Najít nejlepší fotku', 'Find best photo')}
                      title={t(
                        'Analyzovat obličeje v sérii lokálně na zařízení a seřadit fotky od nejlepší',
                        'Analyze faces in this series on-device and rank best-first'
                      )}
                      className="min-h-[30px] sm:min-h-[32px] inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-md border border-amber-400/60 bg-amber-500/15 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60"
                    >
                      {isAnalyzing ? (
                        <Loader2 className="w-3 h-3 animate-spin shrink-0" aria-hidden="true" />
                      ) : (
                        <Sparkles className="w-3 h-3 shrink-0" aria-hidden="true" />
                      )}
                      <span className="sm:hidden">{t('Nejlepší', 'Best')}</span>
                      <span className="hidden sm:inline">
                        {t('Najít nejlepší fotku', 'Find best photo')}
                      </span>
                    </button>
                  )}
                </>
              );
            })()}

          {!isEditingSeries && (
            <>
              {seriesShots.length >= 2 && activeShotId && (
                <button
                  type="button"
                  onClick={() => onToggleMultiSelectShot(activeShotId)}
                  aria-pressed={isActivePinned}
                  aria-label={
                    isActivePinned
                      ? t('Odepnout tuto fotku z výběru série', 'Unpin this photo from series picks')
                      : t('Připnout tuto fotku do výběru série bez zavření', 'Pin this photo to series picks without closing')
                  }
                  title={
                    isActivePinned
                      ? t(
                          'Odepnout aktuální fotku (série zůstane otevřená)',
                          'Unpin current photo (series stays open)'
                        )
                      : t(
                          'Přidat aktuální fotku do výběru a pokračovat v prohlížení série',
                          'Pin current photo and keep scrubbing the series'
                        )
                  }
                  className={`min-h-[30px] sm:min-h-[32px] inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    isActivePinned
                      ? 'border-emerald-400/80 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                      : 'border-zinc-700 bg-[#141417] text-emerald-200 hover:border-emerald-400/60 hover:bg-emerald-500/10'
                  }`}
                >
                  {isActivePinned ? (
                    <Check
                      className="w-3 h-3 text-emerald-300 stroke-[2.75] shrink-0"
                      aria-hidden="true"
                    />
                  ) : (
                    <Plus
                      className="w-3 h-3 text-emerald-300 stroke-[2.5] shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {isActivePinned
                      ? t('Připnuto', 'Pinned')
                      : t('Přidat', 'Add')}
                  </span>
                </button>
              )}

              {hasPinnedShots ? (
                <button
                  type="button"
                  onClick={onConfirmMultiSelect}
                  title={
                    isDeleteMode
                      ? t(
                          `Ponechat ${selectedInActiveSeriesCount} ${plural(selectedInActiveSeriesCount, ['připnutou fotku', 'připnuté fotky', 'připnutých fotek'], ['pinned photo', 'pinned photos'])} a zbytek série označit ke smazání`,
                          `Keep ${selectedInActiveSeriesCount} pinned ${plural(selectedInActiveSeriesCount, ['fotku', 'fotky', 'fotek'], ['photo', 'photos'])} and mark the rest for deletion`
                        )
                      : t(
                          `Vybrat ${selectedInActiveSeriesCount} ${plural(selectedInActiveSeriesCount, ['připnutou fotku', 'připnuté fotky', 'připnutých fotek'], ['pinned photo', 'pinned photos'])} ★ a uzavřít sérii`,
                          `Pick ${selectedInActiveSeriesCount} pinned ${plural(selectedInActiveSeriesCount, ['fotku', 'fotky', 'fotek'], ['photo', 'photos'])} ★ and finish series`
                        )
                  }
                  className="min-h-[30px] sm:min-h-[32px] inline-flex items-center gap-1 px-2.5 py-0.5 sm:py-1 rounded-md border border-emerald-400 bg-emerald-500 text-zinc-950 text-[11px] font-semibold hover:bg-emerald-400 transition-colors cursor-pointer whitespace-nowrap tabular-nums"
                >
                  <Check className="w-3.5 h-3.5 stroke-[2.75]" aria-hidden="true" />
                  <span>
                    {isDeleteMode
                      ? t(
                          `Nemazat (${selectedInActiveSeriesCount})`,
                          `Keep (${selectedInActiveSeriesCount})`
                        )
                      : t(
                          `Vybrat (${selectedInActiveSeriesCount})`,
                          `Pick (${selectedInActiveSeriesCount})`
                        )}
                  </span>
                </button>
              ) : (
                <>
                  {isDeleteMode && onDeleteEntireSeries && (
                    <button
                      type="button"
                      onClick={onDeleteEntireSeries}
                      disabled={seriesShots.length === 0}
                      aria-label={t(
                        `Smazat celou sérii (${seriesShots.length} snímků)`,
                        `Delete entire series (${seriesShots.length} shots)`
                      )}
                      title={t(
                        `Smazat celou sérii (${seriesShots.length} snímků)`,
                        `Delete entire series (${seriesShots.length} shots)`
                      )}
                      className="min-h-[30px] sm:min-h-[32px] inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-md border border-rose-500/50 bg-rose-500/15 text-[11px] font-medium text-rose-200 hover:bg-rose-500/28 hover:border-rose-400/70 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40"
                    >
                      <Trash2
                        className="w-3.5 h-3.5 text-rose-300 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="hidden sm:inline">
                        {t('Smazat sérii', 'Delete series')}
                      </span>
                    </button>
                  )}

                  {!isDeleteMode && onSkipEntireSeries && seriesShots.length >= 2 && (
                    <button
                      type="button"
                      onClick={onSkipEntireSeries}
                      aria-label={t(
                        `Přeskočit celou sérii (${seriesShots.length} snímků)`,
                        `Skip entire series (${seriesShots.length} shots)`
                      )}
                      title={t(
                        `Přeskočit celou sérii (${seriesShots.length} snímků) — fotky jen zešednou a posune se dál`,
                        `Skip entire series (${seriesShots.length} shots) — shots only dim and advance`
                      )}
                      className="min-h-[30px] sm:min-h-[32px] inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-md border border-zinc-700 bg-[#141417] text-[11px] font-medium text-zinc-200 hover:bg-zinc-800 hover:border-zinc-500 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <SkipForward
                        className="w-3.5 h-3.5 text-zinc-300 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="sm:hidden">{t('Přeskočit', 'Skip')}</span>
                      <span className="hidden sm:inline">
                        {t('Přeskočit sérii', 'Skip series')}
                      </span>
                    </button>
                  )}
                </>
              )}
            </>
          )}

          <button
            type="button"
            onClick={onToggleEditingSeries}
            aria-label={
              isEditingSeries
                ? t('Ukončit úpravu série', 'Finish editing series')
                : t('Upravit členy série', 'Edit series members')
            }
            className={`min-h-[30px] sm:min-h-[32px] inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
              isEditingSeries
                ? 'border-amber-400 bg-amber-500 text-zinc-950 font-semibold'
                : 'border-zinc-700 bg-[#141417] text-zinc-200 hover:border-amber-400/60 hover:text-amber-200'
            }`}
          >
            <SlidersHorizontal className="w-3 h-3" aria-hidden="true" />
            <span className={hasPinnedShots ? 'hidden sm:inline' : ''}>
              {isEditingSeries ? t('Hotovo', 'Done') : t('Upravit', 'Edit')}
            </span>
          </button>

          <button
            type="button"
            onClick={onCloseSeries}
            aria-label={t('Zavřít sérii', 'Close series')}
            className="min-h-[30px] sm:min-h-[32px] inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-md border border-zinc-700 bg-[#141417] text-[11px] font-medium text-zinc-200 hover:text-white hover:border-zinc-500 transition-colors cursor-pointer whitespace-nowrap"
          >
            <X className="w-3 h-3" aria-hidden="true" />
            <span className="hidden sm:inline">{t('Ukončit', 'Close')}</span>
          </button>
        </div>
      </div>

      {/* Slim on-demand face analysis progress / error strip */}
      {faceAnalysisProgress && (
        <div
          role="status"
          aria-live="polite"
          className="px-2.5 sm:px-3 py-1.5 border-b border-zinc-800/80 bg-amber-500/8 flex items-center gap-2 text-[11px] text-amber-100"
        >
          <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin shrink-0" aria-hidden="true" />
          <div className="flex-1 min-w-0 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium">
                {faceAnalysisProgress.phase === 'checking-cache'
                  ? t('Kontroluji cache…', 'Checking cache…')
                  : faceAnalysisProgress.phase === 'downloading-model'
                    ? `${t('Stahuji MediaPipe model…', 'Downloading MediaPipe model…')}${
                        typeof faceAnalysisProgress.modelProgressPct === 'number'
                          ? ` ${faceAnalysisProgress.modelProgressPct} %`
                          : ''
                      }`
                    : faceAnalysisProgress.phase === 'initializing-model'
                      ? t('Spouštím lokální model…', 'Starting local model…')
                      : `${t('Analyzuji obličeje', 'Analyzing faces')} ${faceAnalysisProgress.completed}/${faceAnalysisProgress.total}`}
              </span>
              {faceAnalysisProgress.phase === 'analyzing' && faceAnalysisProgress.currentFileName && (
                <span className="hidden sm:inline text-[10px] text-zinc-400 truncate max-w-[180px]">
                  {faceAnalysisProgress.currentFileName}
                </span>
              )}
            </div>
            <div className="h-1 w-full rounded-full bg-zinc-800 overflow-hidden">
              <div
                className="h-full bg-amber-400 transition-all duration-150"
                style={{
                  width: `${
                    faceAnalysisProgress.phase === 'downloading-model'
                      ? faceAnalysisProgress.modelProgressPct ?? 8
                      : faceAnalysisProgress.phase === 'analyzing' && faceAnalysisProgress.total > 0
                        ? Math.round((faceAnalysisProgress.completed / faceAnalysisProgress.total) * 100)
                        : 12
                  }%`,
                }}
              />
            </div>
          </div>
          {onCancelAnalyzeSeriesFaces && (
            <button
              type="button"
              onClick={onCancelAnalyzeSeriesFaces}
              className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-900 text-[10px] font-medium text-zinc-200 hover:text-white hover:border-zinc-500 cursor-pointer shrink-0"
            >
              {t('Zrušit', 'Cancel')}
            </button>
          )}
        </div>
      )}

      {!faceAnalysisProgress && faceAnalysisError && (
        <div
          role="alert"
          className="px-2.5 sm:px-3 py-1.5 border-b border-rose-500/30 bg-rose-500/12 flex items-center justify-between gap-2 text-[11px] text-rose-200"
        >
          <span className="truncate">{faceAnalysisError}</span>
          {onDismissFaceAnalysisError && (
            <button
              type="button"
              onClick={onDismissFaceAnalysisError}
              aria-label={t('Zavřít chybu', 'Dismiss error')}
              className="p-0.5 text-rose-300 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Scrubbing / Multi-Select / Editing Strip (2px inside series, 24px outside series) */}
      <div
        ref={trackRef}
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
        onPointerUp={handleTrackPointerEnd}
        onPointerCancel={handleTrackPointerEnd}
        className={`relative w-full py-1.5 sm:py-2 overflow-x-auto no-scrollbar ${
          isFreeScrollMode ? 'touch-pan-x overscroll-x-contain' : 'touch-none'
        }`}
      >
        <div className="flex min-w-full w-max px-3">
          <div className="mx-auto flex items-center gap-[2px]">
            {displayShots.map((shot, idx) => {
              const isInSeries = seriesShotIds.has(shot.id);
              const isActive = shot.id === activeShotId;
              const isMultiSelected = selectedMultiIds.has(shot.id);

              const selectState: SelectModeState =
                selectStateByShotId[shot.id] || 'unrated';
              const isSelectedInSelectMode =
                !isDeleteMode && selectState === 'selected';
              const isDimmedInSelectMode =
                !isDeleteMode &&
                !isSelectedInSelectMode &&
                (selectState === 'dimmed' || autoDimmedShotIds.has(shot.id));

              const fileId = shot.primary.id;
              const thumbUrl = getShotThumbUrl(shot);
              const neighborGroup =
                isEditingSeries && !isInSeries
                  ? burstGroupByShotId?.get(shot.id)
                  : undefined;
              const isNeighborGroup = Boolean(
                neighborGroup && neighborGroup.shots.length > 1
              );

              const prevShot = idx > 0 ? displayShots[idx - 1] : null;
              const prevInSeries = prevShot
                ? seriesShotIds.has(prevShot.id)
                : false;
              const prevNeighborGroupId =
                prevShot && !prevInSeries
                  ? burstGroupByShotId?.get(prevShot.id)?.id || null
                  : null;
              const currNeighborGroupId =
                !isInSeries && isNeighborGroup
                  ? neighborGroup?.id || null
                  : null;

              const prevSameNeighborGroup =
                isNeighborGroup &&
                idx > 0 &&
                !prevInSeries &&
                prevNeighborGroupId === currNeighborGroupId;

              const sameClusterAsPrev =
                idx === 0 ||
                (isInSeries && prevInSeries) ||
                prevSameNeighborGroup;

              return (
                <button
                  key={shot.id}
                  ref={(el) => {
                    if (el) itemRefs.current.set(shot.id, el);
                    else itemRefs.current.delete(shot.id);
                  }}
                  type="button"
                  onClick={(e) => {
                    if (isEditingSeries) {
                      onToggleShotInSeries(shot.id);
                    } else {
                      const now = Date.now();
                      const prevTap = lastTapRef.current;
                      const isFastRepeatTap = Boolean(
                        prevTap &&
                          prevTap.shotId === shot.id &&
                          now - prevTap.time <= 650
                      );

                      // If pointerDown just switched to this shot on this very tap, just view it — don't pin yet
                      if (
                        justSelectedOnPointerDownRef.current === shot.id &&
                        !isFastRepeatTap
                      ) {
                        justSelectedOnPointerDownRef.current = null;
                        lastTapRef.current = { shotId: shot.id, time: now };
                        return;
                      }
                      justSelectedOnPointerDownRef.current = null;

                      // Tap on an already-active photo (or fast double-tap) toggles pin while keeping live scrubbing active!
                      if (isActive || isFastRepeatTap) {
                        lastTapRef.current = null;
                        onToggleMultiSelectShot(shot.id);
                        if (!isActive) {
                          onSelectShot(shot.id);
                        }
                        return;
                      }
                      lastTapRef.current = { shotId: shot.id, time: now };
                      const track = trackRef.current;
                      if (track) {
                        const trackRect = track.getBoundingClientRect();
                        const btnRect = e.currentTarget.getBoundingClientRect();
                        if (
                          btnRect.left >= trackRect.left + 4 &&
                          btnRect.right <= trackRect.right - 4
                        ) {
                          skipAutoCenterOnceRef.current = true;
                        }
                      }
                      onSelectShot(shot.id);
                    }
                  }}
                  aria-label={
                    isEditingSeries
                      ? isInSeries
                        ? `${t('Odebrat ze série', 'Remove from series')}: ${shot.primary.name}`
                        : isNeighborGroup
                          ? `${t(`Připojit celou sérii (${neighborGroup!.shots.length} snímků)`, `Merge entire series (${neighborGroup!.shots.length} shots)`)}: ${shot.primary.name}`
                          : `${t('Zařadit do série', 'Add to series')}: ${shot.primary.name}`
                      : isActive
                        ? isMultiSelected
                          ? `${t('Odepnout snímek', 'Unpin shot')} ${shot.primary.name}`
                          : `${t('Připnout snímek do výběru série', 'Pin shot to series picks')} ${shot.primary.name}`
                        : `${t('Porovnat snímek (dalším klepnutím připnete)', 'Compare shot (tap again to pin)')}: ${shot.primary.name}`
                  }
                  aria-pressed={
                    isEditingSeries
                      ? isInSeries
                      : isMultiSelected || isActive
                  }
                  className={`relative h-[56px] sm:h-[74px] w-[58px] sm:w-[66px] shrink-0 overflow-hidden rounded-lg transition-opacity duration-75 cursor-pointer focus-visible:outline-2 focus-visible:outline-amber-400 ${
                    !sameClusterAsPrev ? 'ml-[10px]' : ''
                  } ${
                    isEditingSeries
                      ? isInSeries
                        ? 'border-2 border-amber-400 bg-zinc-900 opacity-100 shadow-[0_0_12px_rgba(245,158,11,0.25)]'
                        : isNeighborGroup
                          ? 'border border-zinc-500/90 bg-zinc-900 opacity-75 hover:opacity-100 hover:border-amber-300/70'
                          : 'border border-zinc-700/80 bg-zinc-900 opacity-45 hover:opacity-80'
                      : isActive
                        ? isMultiSelected
                          ? 'border-2 border-emerald-400 ring-2 ring-white ring-offset-2 ring-offset-[#0D0D10] scale-[1.04] bg-zinc-900 shadow-[0_0_12px_rgba(16,185,129,0.28)] z-10'
                          : 'ring-2 ring-white ring-offset-2 ring-offset-[#0D0D10] scale-[1.04] bg-zinc-900 z-10'
                        : isMultiSelected
                          ? 'border-2 border-emerald-400 bg-zinc-900 opacity-100 shadow-[0_0_12px_rgba(16,185,129,0.28)]'
                          : isSelectedInSelectMode
                            ? 'border-2 border-amber-400 bg-zinc-900'
                            : 'border border-zinc-700 bg-zinc-900 opacity-85 hover:opacity-100'
                  }`}
                >
                  {thumbUrl ? (
                    <img
                      src={thumbUrl}
                      alt={shot.primary.name}
                      referrerPolicy="no-referrer"
                      draggable={false}
                      onError={() => {
                        invalidateThumbnailCache(fileId);
                        setThumbs((prev) => {
                          if (!prev[fileId]) return prev;
                          const next = { ...prev };
                          delete next[fileId];
                          return next;
                        });
                        const prevAttempts =
                          failedRetryRef.current.get(fileId)?.attempts || 0;
                        if (prevAttempts < 3) {
                          failedRetryRef.current.set(fileId, {
                            attempts: prevAttempts + 1,
                            retryAt: Date.now() + 900 * (prevAttempts + 1),
                          });
                          window.setTimeout(() => {
                            setThumbRetryTick((t) => t + 1);
                          }, 950 * (prevAttempts + 1));
                        }
                      }}
                      className={`h-full w-full object-cover pointer-events-none ${
                        isDimmedInSelectMode ? 'opacity-35 grayscale' : ''
                      }`}
                    />
                  ) : (
                    <div className="h-full w-full flex flex-col items-center justify-center gap-0.5 text-zinc-600 pointer-events-none">
                      <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
                      <span className="font-mono text-[9px] uppercase">
                        {shot.primary.fileExtension}
                      </span>
                    </div>
                  )}

                  {/* Face Analysis Rank Badge & Status Dot */}
                  {!isEditingSeries && (() => {
                    const fa = faceAnalysisByShotId?.[shot.id];
                    if (!fa) return null;
                    const dotColor =
                      fa.blinkCount > 0
                        ? 'bg-rose-500 border-rose-200/70'
                        : fa.lookingAwayCount > 0 || fa.blurryCount > 0
                          ? 'bg-amber-400 border-amber-100/70'
                          : fa.faces.length > 0
                            ? 'bg-emerald-400 border-emerald-100/70'
                            : 'bg-zinc-500 border-zinc-300/60';
                    return (
                      <>
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute top-1 left-1 px-1 rounded text-[9px] font-mono font-bold leading-tight tabular-nums shadow ${
                            fa.isBest
                              ? 'bg-amber-400 text-zinc-950'
                              : 'bg-zinc-950/88 text-zinc-100 border border-zinc-600/80'
                          }`}
                        >
                          {fa.isBest ? `★ #${fa.rank}` : `#${fa.rank}`}
                        </span>
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute bottom-1.5 right-1 h-2.5 w-2.5 rounded-full border shadow ${dotColor}`}
                        />
                      </>
                    );
                  })()}

                  {/* Neighbor Series Count Badge During Edit Mode */}
                  {isEditingSeries &&
                    isNeighborGroup &&
                    !prevSameNeighborGroup && (
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute top-1 left-1 px-1 rounded bg-zinc-950/90 border border-zinc-600 text-[9px] font-mono font-semibold text-zinc-200 leading-tight tabular-nums"
                      >
                        +{neighborGroup!.shots.length}×
                      </span>
                    )}

                  {/* Selected Star Marker (ONLY in Výběr mode when not pinned!) */}
                  {!isEditingSeries && !isMultiSelected && isSelectedInSelectMode && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute bottom-1 left-1 flex h-4 w-4 items-center justify-center rounded bg-amber-400 text-zinc-950 shadow"
                    >
                      <Star className="w-2.5 h-2.5 fill-zinc-950" />
                    </span>
                  )}

                  {/* Pinned Checkmark Badge (always visible on pinned shots in open series!) */}
                  {!isEditingSeries && isMultiSelected && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-400 text-zinc-950 shadow"
                    >
                      <Check className="w-3 h-3 stroke-[3]" />
                    </span>
                  )}

                  {/* Series Membership Checkmark Only During Edit Mode */}
                  {isEditingSeries && isInSeries && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-amber-400 text-zinc-950 shadow"
                    >
                      <Check className="w-3 h-3 stroke-[3]" />
                    </span>
                  )}

                  {/* Active Scrub Bottom Accent Bar */}
                  {!isEditingSeries && isActive && (
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute bottom-0 inset-x-0 h-1 ${
                        isMultiSelected || hasPinnedShots
                          ? 'bg-emerald-400'
                          : 'bg-amber-400'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

export const SeriesScrubStrip = React.memo(SeriesScrubStripInner);
