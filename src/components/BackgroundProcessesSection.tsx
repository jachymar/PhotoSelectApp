import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  FolderOutput,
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
  const { t, formatNumber } = useI18n();
  const [expandedErrorIds, setExpandedErrorIds] = useState<
    Record<string, boolean>
  >({});

  const sortedTasks = useMemo(() => {
    return [...tasks].sort((a, b) => {
      const aActive = isBackgroundTaskActive(a.status) ? 1 : 0;
      const bActive = isBackgroundTaskActive(b.status) ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      return (b.createdAtMs || 0) - (a.createdAtMs || 0);
    });
  }, [tasks]);

  const activeCount = useMemo(
    () => tasks.filter((item) => isBackgroundTaskActive(item.status)).length,
    [tasks]
  );

  const completedCount = tasks.length - activeCount;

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

  const getStatusLabel = (task: BackgroundTaskItem): string => {
    if (task.statusDetail && task.statusDetail.trim().length > 0) {
      return task.statusDetail;
    }
    switch (task.status) {
      case 'queued':
        return t('Ve frontě…', 'Queued…');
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

  return (
    <section
      id="menu-processes-section"
      aria-label={t('Procesy na pozadí', 'Background processes')}
      className="rounded-2xl border border-zinc-800 bg-[#141417] p-5 sm:p-6 scroll-mt-20"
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
            <p className="text-sm text-zinc-400">
              {activeCount > 0
                ? t(
                    `Probíhá ${formatNumber(activeCount)} na pozadí (i při zavřené aplikaci).`,
                    `${formatNumber(activeCount)} running in the background (even when app is closed).`
                  )
                : tasks.length > 0
                  ? t(
                      'Přehled posledních nahrávání, mazání a přenosů na pozadí.',
                      'Recent background uploads, deletions, and transfers.'
                    )
                  : t(
                      'Žádné aktivní procesy. Nahrávání na Google Fotky a mazání poběží na pozadí zde.',
                      'No active processes. Google Photos uploads and deletions run in the background here.'
                    )}
            </p>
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

      {sortedTasks.length > 0 && (
        <div className="mt-4 space-y-3">
          {sortedTasks.map((task) => {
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
                  : task.kind === 'delete-trash' ||
                      task.kind === 'delete-permanent'
                    ? 'bg-rose-500'
                    : 'bg-amber-400';

            return (
              <div
                key={task.id}
                className="rounded-xl border border-zinc-800/90 bg-[#09090B]/90 p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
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

                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="text-sm font-semibold text-zinc-100 truncate">
                          {task.title}
                        </p>
                        {task.total > 0 && (
                          <span className="text-xs font-mono text-zinc-400 tabular-nums shrink-0">
                            {formatNumber(task.done)} / {formatNumber(task.total)}
                          </span>
                        )}
                      </div>
                      {task.subtitle && (
                        <p className="text-xs text-zinc-400 truncate mt-0.5">
                          {task.subtitle}
                        </p>
                      )}
                      <p
                        className={`text-xs mt-1 leading-snug ${
                          task.status === 'error'
                            ? 'text-rose-300'
                            : task.status === 'partial' ||
                                task.status === 'waiting-network' ||
                                task.status === 'retrying'
                              ? 'text-amber-300'
                              : task.status === 'done'
                                ? 'text-emerald-300'
                                : 'text-zinc-400'
                        }`}
                      >
                        {getStatusLabel(task)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {active && (
                      <button
                        type="button"
                        onClick={() => onCancelTask(task.id)}
                        className="min-h-[44px] px-3 rounded-xl border border-zinc-700/80 bg-zinc-900 hover:bg-rose-500/15 hover:border-rose-500/40 text-xs font-medium text-zinc-200 hover:text-rose-200 transition-colors cursor-pointer"
                      >
                        {t('Zrušit', 'Cancel')}
                      </button>
                    )}

                    {canRetry && (
                      <button
                        type="button"
                        onClick={() => onRetryTask(task.id)}
                        className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-xl border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-semibold text-amber-200 transition-colors cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{t('Opakovat', 'Retry')}</span>
                      </button>
                    )}
                  </div>
                </div>

                {active && (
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
                        <ChevronDown
                          className="w-3.5 h-3.5"
                          aria-hidden="true"
                        />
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
          })}
        </div>
      )}
    </section>
  );
};
