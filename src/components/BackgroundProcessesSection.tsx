import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudUpload,
  FolderOutput,
  ListOrdered,
  Loader2,
  RotateCcw,
  Trash2,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import {
  BackgroundTaskItem,
  isBackgroundTaskActive,
} from '../lib/backgroundTasks';
import { useI18n } from '../lib/i18n';

interface BackgroundProcessesSectionProps {
  tasks: BackgroundTaskItem[];
  onCancelTask: (taskId: string) => void;
  onRetryTask: (taskId: string) => void;
  onClearCompleted: () => void;
}

export const BackgroundProcessesSection: React.FC<
  BackgroundProcessesSectionProps
> = ({ tasks, onCancelTask, onRetryTask, onClearCompleted }) => {
  const { t, plural, formatNumber } = useI18n();
  const [expandedErrorIds, setExpandedErrorIds] = useState<
    Record<string, boolean>
  >({});

  const { runningTasks, queuedTasks, completedTasks } = useMemo(() => {
    const running: BackgroundTaskItem[] = [];
    const queued: BackgroundTaskItem[] = [];
    const completed: BackgroundTaskItem[] = [];

    for (const item of tasks) {
      if (
        item.status === 'running' ||
        item.status === 'waiting-network' ||
        item.status === 'retrying'
      ) {
        running.push(item);
      } else if (item.status === 'queued') {
        queued.push(item);
      } else {
        completed.push(item);
      }
    }

    // Running: oldest started first
    running.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
    // Queued: strict FIFO ascending order matching exact execution sequence
    queued.sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
    // Completed: newest finished/created first
    completed.sort(
      (a, b) =>
        (b.completedAtMs || b.createdAtMs || 0) -
        (a.completedAtMs || a.createdAtMs || 0)
    );

    return {
      runningTasks: running,
      queuedTasks: queued,
      completedTasks: completed,
    };
  }, [tasks]);

  const activeCount = runningTasks.length + queuedTasks.length;
  const completedCount = completedTasks.length;

  const toggleErrors = (taskId: string) => {
    setExpandedErrorIds((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
  };

  const renderKindIcon = (task: BackgroundTaskItem) => {
    if (task.status === 'waiting-network') {
      return <WifiOff className="w-4 h-4 text-amber-400" aria-hidden="true" />;
    }
    if (task.kind === 'google-photos') {
      return (
        <CloudUpload className="w-4 h-4 text-sky-400" aria-hidden="true" />
      );
    }
    if (
      task.kind === 'delete-trash' ||
      task.kind === 'delete-permanent'
    ) {
      return <Trash2 className="w-4 h-4 text-rose-400" aria-hidden="true" />;
    }
    return (
      <FolderOutput className="w-4 h-4 text-amber-400" aria-hidden="true" />
    );
  };

  const getStatusLabel = (
    task: BackgroundTaskItem,
    queueIndex?: number
  ): string => {
    if (task.status === 'queued') {
      if (runningTasks.length === 0 && queueIndex === 0) {
        return task.statusDetail?.trim() || t('Spouštím…', 'Starting…');
      }
      if (typeof queueIndex === 'number') {
        return queueIndex === 0
          ? t(
              '1. na řadě · spustí se po dokončení probíhajícího procesu',
              'Up next · starts when the current process finishes'
            )
          : t(
              `${formatNumber(queueIndex + 1)}. na řadě ve frontě`,
              `#${formatNumber(queueIndex + 1)} in queue`
            );
      }
      return t('Čeká ve frontě…', 'Waiting in queue…');
    }
    if (task.statusDetail && task.statusDetail.trim().length > 0) {
      return task.statusDetail;
    }
    switch (task.status) {
      case 'running':
        return task.kind === 'google-photos'
          ? t('Nahrávám na pozadí…', 'Uploading in background…')
          : task.kind === 'delete-trash' || task.kind === 'delete-permanent'
            ? t('Mažu na pozadí…', 'Deleting in background…')
            : t('Přenáším na pozadí…', 'Transferring in background…');
      case 'waiting-network':
        return t(
          'Čekám na připojení k síti (Wi-Fi nebo mobilní data)…',
          'Waiting for network (Wi-Fi or mobile data)…'
        );
      case 'retrying':
        return t('Automatický opakovaný pokus…', 'Retrying automatically…');
      case 'done':
        return task.summaryMessage || t('Dokončeno', 'Completed');
      case 'partial':
        return (
          task.summaryMessage ||
          t('Dokončeno s chybami', 'Finished with errors')
        );
      case 'error':
        return task.summaryMessage || t('Úloha selhala', 'Task failed');
      case 'cancelled':
        return task.summaryMessage || t('Zrušeno uživatelem', 'Cancelled');
      default:
        return '';
    }
  };

  const headerSubtitle = useMemo(() => {
    if (runningTasks.length > 0 && queuedTasks.length > 0) {
      return t(
        `Probíhá ${formatNumber(runningTasks.length)} · ${plural(
          queuedTasks.length,
          ['další čeká ve frontě', 'další čekají ve frontě', 'dalších čeká ve frontě'],
          ['more waiting in queue', 'more waiting in queue']
        )}.`,
        `${formatNumber(runningTasks.length)} running · ${formatNumber(
          queuedTasks.length
        )} waiting in queue (runs even when app is closed).`
      );
    }
    if (runningTasks.length > 0) {
      return t(
        `Probíhá ${formatNumber(runningTasks.length)} na pozadí (i při zavřené aplikaci).`,
        `${formatNumber(runningTasks.length)} running in the background (even when app is closed).`
      );
    }
    if (queuedTasks.length > 0) {
      return t(
        `Ve frontě ${plural(
          queuedTasks.length,
          ['proces', 'procesy', 'procesů'],
          ['process', 'processes']
        )} na pozadí.`,
        `${plural(
          queuedTasks.length,
          ['proces', 'procesy', 'procesů'],
          ['process', 'processes']
        )} queued in the background.`
      );
    }
    if (tasks.length > 0) {
      return t(
        'Přehled posledních nahrávání, mazání a přenosů na pozadí.',
        'Recent background uploads, deletions, and transfers.'
      );
    }
    return t(
      'Žádné aktivní procesy. Nahrávání na Google Fotky a mazání poběží na pozadí zde.',
      'No active processes. Google Photos uploads and deletions run in the background here.'
    );
  }, [runningTasks.length, queuedTasks.length, tasks.length, t, plural, formatNumber]);

  const renderTaskCard = (task: BackgroundTaskItem, queueIndex?: number) => {
    const isQueued = task.status === 'queued';
    const active = isBackgroundTaskActive(task.status);
    const pct =
      task.total > 0
        ? Math.min(100, Math.round((task.done / task.total) * 100))
        : active
          ? 8
          : 100;
    const hasFailures = task.failedItems.length > 0;
    const isExpanded = Boolean(expandedErrorIds[task.id]);
    const canRetry =
      !active &&
      (task.status === 'partial' ||
        task.status === 'error' ||
        task.status === 'cancelled');

    const barColor =
      task.status === 'waiting-network' || task.status === 'retrying'
        ? 'bg-amber-400'
        : task.kind === 'google-photos'
          ? 'bg-sky-400'
          : task.kind === 'delete-trash' || task.kind === 'delete-permanent'
            ? 'bg-rose-500'
            : 'bg-amber-400';

    return (
      <div
        key={task.id}
        className={`rounded-xl border p-3 sm:p-4 space-y-2.5 ${
          isQueued
            ? 'border-zinc-800/80 bg-[#0b0b0e]/90'
            : active
              ? 'border-amber-500/25 bg-[#09090B]/95'
              : 'border-zinc-800/90 bg-[#09090B]/90'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 sm:gap-3">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            {isQueued && typeof queueIndex === 'number' ? (
              <div className="relative w-9 h-9 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0 mt-0.5">
                {renderKindIcon(task)}
                <span className="absolute -top-1.5 -left-1.5 min-w-[18px] h-[18px] px-1 rounded-md bg-zinc-800 border border-zinc-700 text-[10px] font-mono font-semibold text-zinc-200 flex items-center justify-center tabular-nums">
                  {formatNumber(queueIndex + 1)}
                </span>
              </div>
            ) : (
              <div className="w-9 h-9 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0 mt-0.5">
                {active ? (
                  task.status === 'waiting-network' ? (
                    <WifiOff
                      className="w-4 h-4 text-amber-400"
                      aria-hidden="true"
                    />
                  ) : (
                    <Loader2
                      className="w-4 h-4 animate-spin text-amber-400"
                      aria-hidden="true"
                    />
                  )
                ) : task.status === 'done' ? (
                  <CheckCircle2
                    className="w-4 h-4 text-emerald-400"
                    aria-hidden="true"
                  />
                ) : task.status === 'partial' ? (
                  <AlertTriangle
                    className="w-4 h-4 text-amber-400"
                    aria-hidden="true"
                  />
                ) : task.status === 'cancelled' ? (
                  <XCircle
                    className="w-4 h-4 text-zinc-400"
                    aria-hidden="true"
                  />
                ) : (
                  renderKindIcon(task)
                )}
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <p className="text-sm font-semibold text-zinc-100 break-words sm:truncate">
                  {task.title}
                </p>
                {task.total > 0 && (
                  <span className="text-xs font-mono text-zinc-400 tabular-nums shrink-0">
                    {isQueued
                      ? plural(
                          task.total,
                          ['soubor', 'soubory', 'souborů'],
                          ['file', 'files']
                        )
                      : `${formatNumber(task.done)} / ${formatNumber(task.total)}`}
                  </span>
                )}
              </div>
              {task.subtitle && (
                <p className="text-xs text-zinc-400 break-words sm:truncate mt-0.5">
                  {task.subtitle}
                </p>
              )}
              <p
                className={`text-xs mt-1 leading-snug flex items-center gap-1.5 ${
                  task.status === 'error'
                    ? 'text-rose-300'
                    : task.status === 'partial' ||
                        task.status === 'waiting-network' ||
                        task.status === 'retrying'
                      ? 'text-amber-300'
                      : task.status === 'done'
                        ? 'text-emerald-300'
                        : isQueued
                          ? 'text-zinc-400'
                          : 'text-zinc-300'
                }`}
              >
                {isQueued && (
                  <Clock
                    className="w-3 h-3 shrink-0 text-zinc-500"
                    aria-hidden="true"
                  />
                )}
                <span className="min-w-0 break-words">{getStatusLabel(task, queueIndex)}</span>
              </p>
            </div>
          </div>

          {(active || canRetry) && (
            <div className="flex items-center gap-1.5 w-full sm:w-auto shrink-0">
              {active && (
                <button
                  type="button"
                  onClick={() => onCancelTask(task.id)}
                  className="flex-1 sm:flex-none min-h-[44px] px-3 rounded-xl border border-zinc-700/80 bg-zinc-900 hover:bg-rose-500/15 hover:border-rose-500/40 text-xs font-medium text-zinc-200 hover:text-rose-200 inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  {t('Zrušit', 'Cancel')}
                </button>
              )}

              {canRetry && (
                <button
                  type="button"
                  onClick={() => onRetryTask(task.id)}
                  className="flex-1 sm:flex-none min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 rounded-xl border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-semibold text-amber-200 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t('Opakovat', 'Retry')}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {active && !isQueued && (
          <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${barColor}`}
              style={{ width: `${Math.max(4, pct)}%` }}
            />
          </div>
        )}

        {hasFailures && (
          <div className="pt-1 border-t border-zinc-800/80">
            <button
              type="button"
              onClick={() => toggleErrors(task.id)}
              className="min-h-[36px] inline-flex items-center gap-1.5 text-xs font-medium text-amber-300 hover:text-amber-200 cursor-pointer"
            >
              {isExpanded ? (
                <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>
                {t(
                  `Zobrazit chyby (${formatNumber(task.failedItems.length)})`,
                  `Show errors (${formatNumber(task.failedItems.length)})`
                )}
              </span>
            </button>

            {isExpanded && (
              <ul className="mt-2 max-h-40 overflow-y-auto space-y-1.5 pr-1">
                {task.failedItems.map((fail) => (
                  <li
                    key={`${task.id}-${fail.id}-${fail.name}`}
                    className="text-xs text-zinc-300 bg-zinc-900/90 border border-zinc-800 rounded-lg px-2.5 py-1.5"
                  >
                    <span className="font-medium text-zinc-100">
                      {fail.name}:{' '}
                    </span>
                    <span className="text-rose-300">{fail.error}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    );
  };

  const hasMultipleGroups =
    [runningTasks.length > 0, queuedTasks.length > 0, completedTasks.length > 0].filter(
      Boolean
    ).length > 1;

  return (
    <section
      id="menu-processes-section"
      aria-label={t('Procesy na pozadí', 'Background processes')}
      className="rounded-2xl border border-zinc-800 bg-[#141417] p-3.5 sm:p-6 scroll-mt-20"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-zinc-800/90 text-amber-400">
            {activeCount > 0 ? (
              <Loader2
                className="w-5 h-5 animate-spin text-amber-400"
                aria-hidden="true"
              />
            ) : (
              <Activity className="w-5 h-5" aria-hidden="true" />
            )}
          </div>
          <div className="space-y-0.5 min-w-0">
            <h2 className="font-display text-lg font-semibold text-zinc-100">
              {t('Procesy', 'Processes')}
            </h2>
            <p className="text-sm text-zinc-400">{headerSubtitle}</p>
          </div>
        </div>

        {completedCount > 0 && (
          <button
            type="button"
            onClick={onClearCompleted}
            className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-700/80 bg-zinc-900/70 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{t('Vymazat dokončené', 'Clear finished')}</span>
          </button>
        )}
      </div>

      {tasks.length > 0 && (
        <div className="mt-4 space-y-4">
          {runningTasks.length > 0 && (
            <div className="space-y-2.5">
              {(hasMultipleGroups || queuedTasks.length > 0) && (
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-400/90 px-0.5">
                  <Loader2
                    className="w-3 h-3 animate-spin"
                    aria-hidden="true"
                  />
                  <span>{t('Právě probíhá', 'Running now')}</span>
                </div>
              )}
              {runningTasks.map((task) => renderTaskCard(task))}
            </div>
          )}

          {queuedTasks.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400 px-0.5">
                <span className="inline-flex items-center gap-1.5">
                  <ListOrdered className="w-3.5 h-3.5 text-zinc-400" aria-hidden="true" />
                  <span>
                    {t(
                      `Fronta (${formatNumber(queuedTasks.length)})`,
                      `Queue (${formatNumber(queuedTasks.length)})`
                    )}
                  </span>
                </span>
                <span className="font-normal normal-case tracking-normal text-zinc-500">
                  {t('Spustí se postupně v tomto pořadí', 'Runs sequentially in this order')}
                </span>
              </div>
              {queuedTasks.map((task, idx) => renderTaskCard(task, idx))}
            </div>
          )}

          {completedTasks.length > 0 && (
            <div className="space-y-2.5">
              {hasMultipleGroups && (
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 px-0.5 pt-1">
                  {t('Dokončené', 'Finished')}
                </div>
              )}
              {completedTasks.map((task) => renderTaskCard(task))}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
