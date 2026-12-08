import {
  AuthExpiredError,
  getDriveRateLimitWaitMs,
  waitForDriveRateLimitClear,
} from './driveApi';

export type ResilientBatchStatus =
  | 'idle'
  | 'running'
  | 'reconnecting'
  | 'paused-network'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface ResilientBatchItemDescriptor {
  fileId: string;
  fileName: string;
  fileExtension: string;
  isRaw: boolean;
}

export interface ResilientBatchRetryEntry {
  fileId: string;
  fileName: string;
  fileExtension: string;
  isRaw: boolean;
  index: number;
  attempts: number;
  nextRetryAtMs: number;
  lastError: string;
  firstFailedAtMs: number;
  lastFailedAtMs: number;
}

export interface ResilientBatchCheckpoint {
  folderId: string;
  lastProcessedIndex: number;
  lastProcessedFileId: string | null;
  totalItems: number;
  retryQueue: ResilientBatchRetryEntry[];
  completedCount: number;
  pausedDueToNetwork: boolean;
  updatedAtMs: number;
}

export interface ResilientBatchSnapshot {
  status: ResilientBatchStatus;
  folderId: string;
  currentIndex: number;
  totalItems: number;
  processedCount: number;
  succeededCount: number;
  skippedCount: number;
  failedPermanentCount: number;
  retryQueueSize: number;
  retryQueueRawCount: number;
  networkLostSinceMs: number | null;
  currentFileName: string;
  errorMessage?: string;
}

export interface ResilientBatchProcessResult {
  outcome: 'success' | 'skip' | 'retryable-error' | 'network-error' | 'fatal-error';
  errorMessage?: string;
}

export interface ResilientBatchManagerOptions<T> {
  folderId: string;
  items: T[];
  getDescriptor: (item: T) => ResilientBatchItemDescriptor;
  /** True for remote streams (e.g. Google Drive) where connectivity loss should pause/resume the stream. */
  requiresNetwork: boolean;
  concurrency?: number;
  /** Delay between item executions on each worker (ms). */
  itemSpacingMs?: number;
  /** Pause the stream automatically if network stays lost longer than this threshold (default 30,000 ms). */
  networkPauseThresholdMs?: number;
  /** Maximum online retry attempts for RAW/CR3 items (default 5). */
  maxRawRetries?: number;
  /** Maximum online retry attempts for non-RAW items (default 3). */
  maxStandardRetries?: number;
  /** Optional starting index hint when no saved checkpoint exists in localStorage. */
  initialStartIndex?: number;
  /** Optional predicate to skip items already cached/ready before calling processItem. */
  shouldSkip?: (item: T, index: number) => boolean;
  /** Optional gate (e.g. waitForBackgroundSlot) invoked before each work unit. */
  waitForSlot?: (signal: AbortSignal) => Promise<void>;
  /** Executes the actual CR3/RAW/image processing step for a single item. */
  processItem: (
    item: T,
    index: number,
    context: {
      signal: AbortSignal;
      isRetry: boolean;
      attempt: number;
    }
  ) => Promise<ResilientBatchProcessResult>;
  onStateChange?: (snapshot: ResilientBatchSnapshot) => void;
  onAuthExpired?: (err: AuthExpiredError) => void;
}

const STORAGE_KEY_PREFIX = 'selectra_cr3_batch_checkpoint_v1:';
const CHECKPOINT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_NETWORK_PAUSE_THRESHOLD_MS = 30_000;
const MAX_RETRY_BACKOFF_MS = 30_000;
const BASE_RETRY_BACKOFF_MS = 2_000;

function getStorageKey(folderId: string): string {
  return `${STORAGE_KEY_PREFIX}${folderId}`;
}

export function loadBatchCheckpoint(
  folderId: string
): ResilientBatchCheckpoint | null {
  if (!folderId || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getStorageKey(folderId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ResilientBatchCheckpoint>;
    if (!parsed || parsed.folderId !== folderId) return null;
    if (
      typeof parsed.updatedAtMs === 'number' &&
      Date.now() - parsed.updatedAtMs > CHECKPOINT_MAX_AGE_MS
    ) {
      window.localStorage.removeItem(getStorageKey(folderId));
      return null;
    }
    const retryQueue = Array.isArray(parsed.retryQueue)
      ? parsed.retryQueue.filter(
          (entry): entry is ResilientBatchRetryEntry =>
            Boolean(
              entry &&
                typeof entry.fileId === 'string' &&
                typeof entry.index === 'number' &&
                typeof entry.attempts === 'number'
            )
        )
      : [];
    return {
      folderId,
      lastProcessedIndex:
        typeof parsed.lastProcessedIndex === 'number' &&
        Number.isFinite(parsed.lastProcessedIndex) &&
        parsed.lastProcessedIndex >= 0
          ? Math.floor(parsed.lastProcessedIndex)
          : 0,
      lastProcessedFileId:
        typeof parsed.lastProcessedFileId === 'string'
          ? parsed.lastProcessedFileId
          : null,
      totalItems:
        typeof parsed.totalItems === 'number' && parsed.totalItems >= 0
          ? Math.floor(parsed.totalItems)
          : 0,
      retryQueue,
      completedCount:
        typeof parsed.completedCount === 'number' && parsed.completedCount >= 0
          ? Math.floor(parsed.completedCount)
          : 0,
      pausedDueToNetwork: Boolean(parsed.pausedDueToNetwork),
      updatedAtMs:
        typeof parsed.updatedAtMs === 'number' ? parsed.updatedAtMs : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveBatchCheckpoint(checkpoint: ResilientBatchCheckpoint): void {
  if (!checkpoint.folderId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      getStorageKey(checkpoint.folderId),
      JSON.stringify({
        ...checkpoint,
        updatedAtMs: Date.now(),
      })
    );
  } catch {
    // Ignore localStorage quota / private-mode errors gracefully
  }
}

export function clearBatchCheckpoint(folderId: string): void {
  if (!folderId || typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(getStorageKey(folderId));
  } catch {
    // Ignore storage cleanup errors
  }
}

export function isLikelyNetworkFailure(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (!err) return false;
  if (err instanceof TypeError) {
    // Fetch throws TypeError on DNS failure, dropped socket, or offline state
    return true;
  }
  const msg =
    err instanceof Error
      ? err.message.toLowerCase()
      : String(err).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network error') ||
    msg.includes('load failed') ||
    msg.includes('err_internet_disconnected') ||
    msg.includes('err_network') ||
    msg.includes('připojení k internetu') ||
    msg.includes('no internet') ||
    msg.includes('offline') ||
    msg.includes('timed out') ||
    msg.includes('vypršelo') ||
    msg.includes('timeout')
  );
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Resilient batch manager for CR3/RAW and folder image stream processing.
 *
 * Features:
 * - Tracks failing folder items (prioritizing CR3/RAW files) in a persisted retry queue with exponential backoff.
 * - Detects network loss (both browser `offline` events and stalled/failing remote transfers), waits through
 *   brief dropouts, and automatically pauses the stream if connectivity remains lost for > 30 seconds.
 * - Persists the exact stream index position (`lastProcessedIndex` + `lastProcessedFileId`) and retry queue
 *   to `localStorage` so restarts or prolonged drops resume seamlessly without re-scanning from zero.
 * - Automatically resumes processing and flushes queued CR3/RAW retries once connectivity is restored.
 */
export class ResilientCr3BatchManager<T> {
  private readonly folderId: string;
  private readonly items: T[];
  private readonly getDescriptor: (item: T) => ResilientBatchItemDescriptor;
  private readonly requiresNetwork: boolean;
  private readonly concurrency: number;
  private readonly itemSpacingMs: number;
  private readonly networkPauseThresholdMs: number;
  private readonly maxRawRetries: number;
  private readonly maxStandardRetries: number;
  private readonly shouldSkip?: (item: T, index: number) => boolean;
  private readonly waitForSlot?: (signal: AbortSignal) => Promise<void>;
  private readonly processItem: ResilientBatchManagerOptions<T>['processItem'];
  private readonly onStateChange?: (snapshot: ResilientBatchSnapshot) => void;
  private readonly onAuthExpired?: (err: AuthExpiredError) => void;

  private readonly itemIndexByFileId = new Map<string, number>();
  private readonly retryQueue = new Map<string, ResilientBatchRetryEntry>();
  private readonly inFlightFileIds = new Set<string>();
  private readonly completedFileIds = new Set<string>();
  private readonly permanentFailedFileIds = new Set<string>();

  private status: ResilientBatchStatus = 'idle';
  private nextIndex = 0;
  private lastProcessedIndex = 0;
  private lastProcessedFileId: string | null = null;
  private succeededCount = 0;
  private skippedCount = 0;
  private currentFileName = '';
  private errorMessage: string | undefined;

  private networkLostSinceMs: number | null = null;
  private networkPauseTimerId: number | null = null;
  private consecutiveNetworkErrors = 0;
  private resumeWaiters: Array<() => void> = [];
  private lastCheckpointSaveAtMs = 0;
  private lastEmitAtMs = 0;
  private fatalAuthError: AuthExpiredError | null = null;

  constructor(options: ResilientBatchManagerOptions<T>) {
    this.folderId = options.folderId;
    this.items = options.items;
    this.getDescriptor = options.getDescriptor;
    this.requiresNetwork = options.requiresNetwork;
    this.concurrency = Math.max(1, options.concurrency ?? (options.requiresNetwork ? 1 : 2));
    this.itemSpacingMs = Math.max(0, options.itemSpacingMs ?? (options.requiresNetwork ? 300 : 20));
    this.networkPauseThresholdMs =
      options.networkPauseThresholdMs ?? DEFAULT_NETWORK_PAUSE_THRESHOLD_MS;
    this.maxRawRetries = Math.max(1, options.maxRawRetries ?? 5);
    this.maxStandardRetries = Math.max(1, options.maxStandardRetries ?? 3);
    this.shouldSkip = options.shouldSkip;
    this.waitForSlot = options.waitForSlot;
    this.processItem = options.processItem;
    this.onStateChange = options.onStateChange;
    this.onAuthExpired = options.onAuthExpired;

    for (let i = 0; i < this.items.length; i++) {
      const desc = this.getDescriptor(this.items[i]);
      this.itemIndexByFileId.set(desc.fileId, i);
    }

    this.hydrateFromCheckpoint(options.initialStartIndex);
  }

  private hydrateFromCheckpoint(initialStartIndex?: number): void {
    const saved = loadBatchCheckpoint(this.folderId);
    if (!saved) {
      const clampedStart =
        typeof initialStartIndex === 'number' && Number.isFinite(initialStartIndex)
          ? Math.max(0, Math.min(this.items.length, Math.floor(initialStartIndex)))
          : 0;
      this.nextIndex = clampedStart;
      this.lastProcessedIndex = clampedStart;
      return;
    }

    // Resolve saved index accurately even if items shifted slightly since last run
    let restoredIndex = Math.max(
      0,
      Math.min(this.items.length, saved.lastProcessedIndex)
    );
    if (saved.lastProcessedFileId) {
      const exactIdx = this.itemIndexByFileId.get(saved.lastProcessedFileId);
      if (exactIdx !== undefined) {
        // Resume immediately after the last processed item
        restoredIndex = Math.min(this.items.length, exactIdx + 1);
      }
    }

    this.nextIndex = restoredIndex;
    this.lastProcessedIndex = restoredIndex;
    this.lastProcessedFileId = saved.lastProcessedFileId;

    // Rehydrate pending CR3/RAW retry queue entries that still exist in this folder
    const now = Date.now();
    for (const entry of saved.retryQueue) {
      const currentIdx = this.itemIndexByFileId.get(entry.fileId);
      if (currentIdx === undefined) continue;
      this.retryQueue.set(entry.fileId, {
        ...entry,
        index: currentIdx,
        // Make previously persisted retry entries eligible immediately on resume
        nextRetryAtMs: Math.min(entry.nextRetryAtMs, now),
      });
    }
  }

  public getSnapshot(): ResilientBatchSnapshot {
    let retryQueueRawCount = 0;
    for (const entry of this.retryQueue.values()) {
      if (entry.isRaw) retryQueueRawCount++;
    }
    return {
      status: this.status,
      folderId: this.folderId,
      currentIndex: this.lastProcessedIndex,
      totalItems: this.items.length,
      processedCount:
        this.succeededCount + this.skippedCount + this.permanentFailedFileIds.size,
      succeededCount: this.succeededCount,
      skippedCount: this.skippedCount,
      failedPermanentCount: this.permanentFailedFileIds.size,
      retryQueueSize: this.retryQueue.size,
      retryQueueRawCount,
      networkLostSinceMs: this.networkLostSinceMs,
      currentFileName: this.currentFileName,
      errorMessage: this.errorMessage,
    };
  }

  public getRetryQueue(): ResilientBatchRetryEntry[] {
    return Array.from(this.retryQueue.values());
  }

  private emitState(force = false): void {
    if (!this.onStateChange) return;
    const now = Date.now();
    if (!force && now - this.lastEmitAtMs < 110) return;
    this.lastEmitAtMs = now;
    this.onStateChange(this.getSnapshot());
  }

  private persistCheckpoint(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastCheckpointSaveAtMs < 400) return;
    this.lastCheckpointSaveAtMs = now;

    saveBatchCheckpoint({
      folderId: this.folderId,
      lastProcessedIndex: this.lastProcessedIndex,
      lastProcessedFileId: this.lastProcessedFileId,
      totalItems: this.items.length,
      retryQueue: Array.from(this.retryQueue.values()),
      completedCount: this.succeededCount + this.skippedCount,
      pausedDueToNetwork: this.status === 'paused-network',
      updatedAtMs: now,
    });
  }

  private isBrowserOffline(): boolean {
    return (
      this.requiresNetwork &&
      typeof navigator !== 'undefined' &&
      navigator.onLine === false
    );
  }

  private notifyResumeWaiters(): void {
    const waiters = this.resumeWaiters;
    this.resumeWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }

  private clearNetworkPauseTimer(): void {
    if (this.networkPauseTimerId !== null) {
      window.clearTimeout(this.networkPauseTimerId);
      this.networkPauseTimerId = null;
    }
  }

  private markNetworkLost(signal: AbortSignal): void {
    if (!this.requiresNetwork || signal.aborted) return;
    const now = Date.now();

    if (this.networkLostSinceMs === null) {
      this.networkLostSinceMs = now;
    }

    const elapsedMs = now - this.networkLostSinceMs;
    if (elapsedMs >= this.networkPauseThresholdMs) {
      this.enterNetworkPause();
      return;
    }

    if (this.status === 'running') {
      this.status = 'reconnecting';
      this.emitState(true);
    }

    if (this.networkPauseTimerId === null) {
      const remainingMs = Math.max(50, this.networkPauseThresholdMs - elapsedMs);
      this.networkPauseTimerId = window.setTimeout(() => {
        this.networkPauseTimerId = null;
        if (signal.aborted) return;
        if (
          this.networkLostSinceMs !== null &&
          (this.isBrowserOffline() || this.consecutiveNetworkErrors > 0)
        ) {
          this.enterNetworkPause();
        }
      }, remainingMs);
    }
  }

  private enterNetworkPause(): void {
    this.clearNetworkPauseTimer();
    if (this.status === 'paused-network') return;
    this.status = 'paused-network';
    // Immediately flush exact index & CR3 retry queue to localStorage before sleeping
    this.persistCheckpoint(true);
    this.emitState(true);
  }

  private markNetworkRestored(signal: AbortSignal): void {
    if (signal.aborted) return;
    const wasInterrupted =
      this.networkLostSinceMs !== null ||
      this.status === 'paused-network' ||
      this.status === 'reconnecting';

    this.clearNetworkPauseTimer();
    this.networkLostSinceMs = null;
    this.consecutiveNetworkErrors = 0;

    if (wasInterrupted) {
      // Make all queued CR3/RAW retry items eligible immediately upon reconnect
      const now = Date.now();
      for (const entry of this.retryQueue.values()) {
        entry.nextRetryAtMs = now;
      }
      if (this.status === 'paused-network' || this.status === 'reconnecting') {
        this.status = 'running';
      }
      this.persistCheckpoint(true);
      this.emitState(true);
      this.notifyResumeWaiters();
    }
  }

  private async waitWhileNetworkInterrupted(signal: AbortSignal): Promise<void> {
    if (!this.requiresNetwork || signal.aborted) return;

    if (this.isBrowserOffline()) {
      this.markNetworkLost(signal);
    }

    while (!signal.aborted) {
      if (this.status === 'paused-network') {
        await new Promise<void>((resolve) => {
          const onAbort = () => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          };
          const onResume = () => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          };
          signal.addEventListener('abort', onAbort, { once: true });
          this.resumeWaiters.push(onResume);
        });
        continue;
      }

      if (this.isBrowserOffline()) {
        this.markNetworkLost(signal);
        // Wait gently until either `online` fires or the 30s threshold pauses the stream
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(() => {
            signal.removeEventListener('abort', done);
            resolve();
          }, 1500);
          const done = () => {
            window.clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
          };
          signal.addEventListener('abort', done, { once: true });
          this.resumeWaiters.push(done);
        });
        continue;
      }

      if (this.status === 'reconnecting' && this.networkLostSinceMs !== null) {
        const elapsed = Date.now() - this.networkLostSinceMs;
        if (elapsed >= this.networkPauseThresholdMs) {
          this.enterNetworkPause();
          continue;
        }
        // Brief reconnect backoff before probing the next item
        await abortableSleep(Math.min(2500, this.networkPauseThresholdMs - elapsed), signal);
        break;
      }

      break;
    }
  }

  private enqueueRetry(
    desc: ResilientBatchItemDescriptor,
    index: number,
    errorMessage: string,
    countAsOnlineAttempt: boolean
  ): void {
    const now = Date.now();
    const existing = this.retryQueue.get(desc.fileId);
    const maxRetries = desc.isRaw ? this.maxRawRetries : this.maxStandardRetries;
    const prevAttempts = existing?.attempts ?? 0;
    const nextAttempts = countAsOnlineAttempt ? prevAttempts + 1 : prevAttempts;

    if (countAsOnlineAttempt && nextAttempts > maxRetries) {
      this.retryQueue.delete(desc.fileId);
      this.permanentFailedFileIds.add(desc.fileId);
      this.persistCheckpoint(true);
      return;
    }

    const backoffExponent = Math.max(0, nextAttempts - 1);
    const jitter = Math.floor(Math.random() * 500);
    const delayMs = countAsOnlineAttempt
      ? Math.min(MAX_RETRY_BACKOFF_MS, BASE_RETRY_BACKOFF_MS * Math.pow(2, backoffExponent) + jitter)
      : 1500;

    this.retryQueue.set(desc.fileId, {
      fileId: desc.fileId,
      fileName: desc.fileName,
      fileExtension: desc.fileExtension,
      isRaw: desc.isRaw,
      index,
      attempts: nextAttempts,
      nextRetryAtMs: now + delayMs,
      lastError: errorMessage,
      firstFailedAtMs: existing?.firstFailedAtMs ?? now,
      lastFailedAtMs: now,
    });
    this.persistCheckpoint(true);
  }

  private pickNextWorkUnit():
    | {
        kind: 'item';
        item: T;
        index: number;
        desc: ResilientBatchItemDescriptor;
        isRetry: boolean;
        attempt: number;
      }
    | { kind: 'wait-retry'; waitMs: number }
    | { kind: 'done' } {
    const now = Date.now();

    // 1. Prioritize any due item from the retry queue (CR3/RAW failures first)
    let bestDueRetry: ResilientBatchRetryEntry | null = null;
    let earliestFutureRetryMs = Number.POSITIVE_INFINITY;

    for (const entry of this.retryQueue.values()) {
      if (this.inFlightFileIds.has(entry.fileId)) continue;
      if (entry.nextRetryAtMs <= now) {
        if (
          !bestDueRetry ||
          (entry.isRaw && !bestDueRetry.isRaw) ||
          entry.nextRetryAtMs < bestDueRetry.nextRetryAtMs
        ) {
          bestDueRetry = entry;
        }
      } else if (entry.nextRetryAtMs < earliestFutureRetryMs) {
        earliestFutureRetryMs = entry.nextRetryAtMs;
      }
    }

    if (bestDueRetry) {
      const idx = this.itemIndexByFileId.get(bestDueRetry.fileId);
      if (idx !== undefined && this.items[idx]) {
        const item = this.items[idx];
        const desc = this.getDescriptor(item);
        if (this.shouldSkip?.(item, idx)) {
          this.retryQueue.delete(desc.fileId);
          this.completedFileIds.add(desc.fileId);
          this.skippedCount++;
          this.persistCheckpoint(false);
          return this.pickNextWorkUnit();
        }
        this.inFlightFileIds.add(desc.fileId);
        return {
          kind: 'item',
          item,
          index: idx,
          desc,
          isRetry: true,
          attempt: bestDueRetry.attempts + 1,
        };
      }
      this.retryQueue.delete(bestDueRetry.fileId);
    }

    // 2. Advance forward sequentially from the persisted stream index (wrapping once to catch earlier uncached items)
    const total = this.items.length;
    while (this.nextIndex < total) {
      const idx = this.nextIndex++;
      const item = this.items[idx];
      const desc = this.getDescriptor(item);

      this.lastProcessedIndex = idx;
      this.lastProcessedFileId = desc.fileId;

      if (
        this.completedFileIds.has(desc.fileId) ||
        this.permanentFailedFileIds.has(desc.fileId) ||
        this.inFlightFileIds.has(desc.fileId) ||
        this.retryQueue.has(desc.fileId)
      ) {
        continue;
      }

      if (this.shouldSkip?.(item, idx)) {
        this.completedFileIds.add(desc.fileId);
        this.skippedCount++;
        this.persistCheckpoint(false);
        this.emitState(false);
        continue;
      }

      this.inFlightFileIds.add(desc.fileId);
      this.persistCheckpoint(false);
      return {
        kind: 'item',
        item,
        index: idx,
        desc,
        isRetry: false,
        attempt: 1,
      };
    }

    // 3. Wrap-around pass for any items earlier than the restored index that still aren't cached
    for (let idx = 0; idx < total; idx++) {
      const item = this.items[idx];
      const desc = this.getDescriptor(item);
      if (
        this.completedFileIds.has(desc.fileId) ||
        this.permanentFailedFileIds.has(desc.fileId) ||
        this.inFlightFileIds.has(desc.fileId) ||
        this.retryQueue.has(desc.fileId)
      ) {
        continue;
      }
      if (this.shouldSkip?.(item, idx)) {
        this.completedFileIds.add(desc.fileId);
        this.skippedCount++;
        continue;
      }
      this.inFlightFileIds.add(desc.fileId);
      return {
        kind: 'item',
        item,
        index: idx,
        desc,
        isRetry: false,
        attempt: 1,
      };
    }

    // 4. If retry items exist with a future backoff timestamp, wait until the earliest one is due
    if (Number.isFinite(earliestFutureRetryMs)) {
      return {
        kind: 'wait-retry',
        waitMs: Math.max(200, earliestFutureRetryMs - now),
      };
    }

    // 5. If other workers are still in-flight, wait briefly in case an in-flight item gets requeued
    if (this.inFlightFileIds.size > 0) {
      return { kind: 'wait-retry', waitMs: 350 };
    }

    return { kind: 'done' };
  }

  public async run(signal: AbortSignal): Promise<ResilientBatchSnapshot> {
    if (this.items.length === 0) {
      this.status = 'completed';
      clearBatchCheckpoint(this.folderId);
      this.emitState(true);
      return this.getSnapshot();
    }

    this.status = this.isBrowserOffline() ? 'reconnecting' : 'running';
    this.emitState(true);

    const onOffline = () => {
      this.markNetworkLost(signal);
    };
    const onOnline = () => {
      this.markNetworkRestored(signal);
    };
    const onVisibility = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        !this.isBrowserOffline() &&
        (this.status === 'paused-network' || this.status === 'reconnecting')
      ) {
        this.markNetworkRestored(signal);
      }
    };
    const onAbort = () => {
      this.clearNetworkPauseTimer();
      this.persistCheckpoint(true);
      this.notifyResumeWaiters();
    };

    if (this.requiresNetwork && typeof window !== 'undefined') {
      window.addEventListener('offline', onOffline);
      window.addEventListener('online', onOnline);
      document.addEventListener('visibilitychange', onVisibility);
    }
    signal.addEventListener('abort', onAbort, { once: true });

    if (this.isBrowserOffline()) {
      this.markNetworkLost(signal);
    }

    const worker = async () => {
      while (!signal.aborted && !this.fatalAuthError) {
        await this.waitWhileNetworkInterrupted(signal);
        if (signal.aborted || this.fatalAuthError) break;

        if (this.waitForSlot) {
          await this.waitForSlot(signal);
          if (signal.aborted || this.fatalAuthError) break;
        }

        if (this.requiresNetwork && getDriveRateLimitWaitMs() > 0) {
          await waitForDriveRateLimitClear(signal);
          if (signal.aborted || this.fatalAuthError) break;
        }

        const work = this.pickNextWorkUnit();
        if (work.kind === 'done') break;
        if (work.kind === 'wait-retry') {
          await new Promise<void>((resolve) => {
            const timer = window.setTimeout(() => {
              signal.removeEventListener('abort', done);
              resolve();
            }, Math.min(work.waitMs, 2000));
            const done = () => {
              window.clearTimeout(timer);
              signal.removeEventListener('abort', done);
              resolve();
            };
            signal.addEventListener('abort', done, { once: true });
            this.resumeWaiters.push(done);
          });
          continue;
        }

        const { item, index, desc, isRetry, attempt } = work;
        this.currentFileName = desc.fileName;
        this.emitState(false);

        try {
          const result = await this.processItem(item, index, {
            signal,
            isRetry,
            attempt,
          });

          if (signal.aborted) {
            // Re-keep in retry queue if it was a retry, otherwise rewind index on next start
            if (!isRetry) {
              this.lastProcessedIndex = Math.min(this.lastProcessedIndex, index);
            }
            break;
          }

          if (result.outcome === 'success') {
            this.markNetworkRestored(signal);
            this.retryQueue.delete(desc.fileId);
            this.completedFileIds.add(desc.fileId);
            this.succeededCount++;
            this.lastProcessedIndex = Math.max(this.lastProcessedIndex, index);
            this.lastProcessedFileId = desc.fileId;
            this.persistCheckpoint(false);
          } else if (result.outcome === 'skip') {
            this.retryQueue.delete(desc.fileId);
            this.completedFileIds.add(desc.fileId);
            this.skippedCount++;
            this.persistCheckpoint(false);
          } else if (result.outcome === 'network-error') {
            this.consecutiveNetworkErrors++;
            this.enqueueRetry(
              desc,
              index,
              result.errorMessage || 'Network connection lost',
              false
            );
            this.markNetworkLost(signal);
          } else if (result.outcome === 'retryable-error') {
            if (this.isBrowserOffline()) {
              this.consecutiveNetworkErrors++;
              this.enqueueRetry(
                desc,
                index,
                result.errorMessage || 'Offline',
                false
              );
              this.markNetworkLost(signal);
            } else {
              this.enqueueRetry(
                desc,
                index,
                result.errorMessage || `Failed to process ${desc.fileName}`,
                true
              );
            }
          } else {
            this.retryQueue.delete(desc.fileId);
            this.permanentFailedFileIds.add(desc.fileId);
            this.persistCheckpoint(true);
          }
        } catch (err) {
          if (err instanceof AuthExpiredError) {
            this.fatalAuthError = err;
            this.errorMessage = err.message;
            this.persistCheckpoint(true);
            this.onAuthExpired?.(err);
            break;
          }
          if ((err as { name?: string })?.name === 'AbortError' || signal.aborted) {
            break;
          }

          const msg = err instanceof Error ? err.message : String(err);
          if (this.requiresNetwork && isLikelyNetworkFailure(err)) {
            this.consecutiveNetworkErrors++;
            this.enqueueRetry(desc, index, msg, false);
            this.markNetworkLost(signal);
          } else {
            this.enqueueRetry(desc, index, msg, true);
          }
        } finally {
          this.inFlightFileIds.delete(desc.fileId);
          this.emitState(false);
        }

        if (!signal.aborted && !this.fatalAuthError && this.itemSpacingMs > 0) {
          await abortableSleep(this.itemSpacingMs, signal);
        }
      }
    };

    try {
      await Promise.all(
        Array.from(
          { length: Math.min(this.concurrency, this.items.length) },
          () => worker()
        )
      );
    } finally {
      this.clearNetworkPauseTimer();
      if (this.requiresNetwork && typeof window !== 'undefined') {
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('online', onOnline);
        document.removeEventListener('visibilitychange', onVisibility);
      }
      signal.removeEventListener('abort', onAbort);
    }

    if (signal.aborted) {
      this.status = 'cancelled';
      this.persistCheckpoint(true);
    } else if (this.fatalAuthError) {
      this.status = 'error';
      this.persistCheckpoint(true);
    } else {
      this.status = 'completed';
      this.currentFileName = '';
      if (this.retryQueue.size === 0) {
        clearBatchCheckpoint(this.folderId);
      } else {
        this.persistCheckpoint(true);
      }
    }

    this.emitState(true);
    return this.getSnapshot();
  }
}
