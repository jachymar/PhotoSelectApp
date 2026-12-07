import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  Copy,
  FolderInput,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import type { BackgroundTaskItem } from '../lib/backgroundTasks';
import { useI18n } from '../lib/i18n';

interface BackgroundTaskTrayProps {
  tasks: BackgroundTaskItem[];
  hasBottomNav: boolean;
  onDismissTask: (taskId: string) => void;
}

export const BackgroundTaskTray: React.FC<BackgroundTaskTrayProps> = ({
  tasks,
  hasBottomNav,
  onDismissTask,
}) => {
  const { t, formatNumber } = useI18n();
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  if (tasks.length === 0) return null;

  return (
    <div
      className="fixed left-3 right-3 z-50 pointer-events-none flex flex-col items-center gap-2"
      style={{
        bottom: hasBottomNav
          ? 'calc(4.75rem + env(safe-area-inset-bottom, 0px))'
          : 'calc(0.9rem + env(safe-area-inset-bottom, 0px))',
      }}
      role="region"
      aria-live="polite"
      aria-label={t('Úlohy na pozadí', 'Background tasks')}
    >
      {tasks.map((task) => {
        const isRunning = task.status === 'running';
        const isError = task.status === 'error';
        const isPartial = task.status === 'partial';
        const isDone = task.status === 'done';
        const pct =
          task.total > 0
            ? Math.min(100, Math.round((task.done / task.total) * 100))
            : isDone
              ? 100
              : 0;
        const isExpanded = expandedTaskId === task.id;

        const accentBarClass =
          task.kind === 'delete-permanent' || task.kind === 'delete-trash'
            ? 'bg-rose-500'
            : task.kind === 'google-photos'
              ? 'bg-sky-400'
              : 'bg-amber-500';

        const iconColorClass =
          task.kind === 'delete-permanent' || task.kind === 'delete-trash'
            ? 'text-rose-400'
            : task.kind === 'google-photos'
              ? 'text-sky-400'
              : 'text-amber-400';

        const renderKindIcon = () => {
          if (isRunning) {
            return (
              <Loader2
                className={`w-4 h-4 shrink-0 animate-spin ${iconColorClass}`}
                aria-hidden="true"
              />
            );
          }
          if (isDone) {
            return (
              <CheckCircle2
                className="w-4 h-4 shrink-0 text-emerald-400"
                aria-hidden="true"
              />
            );
          }
          if (isError || isPartial) {
            return (
              <AlertTriangle
                className={`w-4 h-4 shrink-0 ${
                  isError ? 'text-rose-400' : 'text-amber-400'
                }`}
                aria-hidden="true"
              />
            );
          }
          if (task.kind === 'google-photos') {
            return <CloudUpload className={`w-4 h-4 shrink-0 ${iconColorClass}`} />;
          }
          if (task.kind === 'export-move') {
            return <FolderInput className={`w-4 h-4 shrink-0 ${iconColorClass}`} />;
          }
          if (task.kind === 'export-copy') {
            return <Copy className={`w-4 h-4 shrink-0 ${iconColorClass}`} />;
          }
          return <Trash2 className={`w-4 h-4 shrink-0 ${iconColorClass}`} />;
        };

        return (
          <div
            key={task.id}
            className={`pointer-events-auto w-full max-w-md rounded-2xl border backdrop-blur-md shadow-2xl overflow-hidden transition-colors ${
              isError
                ? 'border-rose-500/45 bg-[#181215]/95'
                : isPartial
                  ? 'border-amber-500/45 bg-[#171512]/95'
                  : isDone
                    ? 'border-emerald-500/40 bg-[#111714]/95'
                    : 'border-zinc-700/90 bg-[#141418]/95'
            }`}
          >
            <div className="px-3.5 py-2.5 flex items-center gap-2.5">
              {renderKindIcon()}

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-zinc-100 truncate">
                    {task.title}
                  </p>
                  {isRunning && task.total > 0 && (
                    <span className="font-mono text-[11px] text-zinc-300 shrink-0 tabular-nums">
                      {formatNumber(task.done)}/{formatNumber(task.total)}
                    </span>
                  )}
                </div>

                <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                  {isRunning
                    ? task.subtitle ||
                      t(
                        'Probíhá na pozadí — můžete dál třídit fotky',
                        'Running in background — you can keep sorting'
                      )
                    : task.summaryMessage ||
                      (isDone
                        ? t('Dokončeno', 'Completed')
                        : t('Dokončeno s chybami', 'Completed with errors'))}
                </p>
              </div>

              {task.failedItems.length > 0 && !isRunning && (
                <button
                  type="button"
                  onClick={() =>
                    setExpandedTaskId(isExpanded ? null : task.id)
                  }
                  className="shrink-0 min-h-[30px] inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-700 bg-zinc-900 text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                >
                  <span>
                    {t(
                      `Chyby (${task.failedItems.length})`,
                      `Errors (${task.failedItems.length})`
                    )}
                  </span>
                  {isExpanded ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </button>
              )}

              {!isRunning && (
                <button
                  type="button"
                  onClick={() => onDismissTask(task.id)}
                  aria-label={t('Zavřít oznámení', 'Dismiss notification')}
                  className="shrink-0 min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {isRunning && (
              <div className="h-1 w-full bg-zinc-800/90 overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${accentBarClass}`}
                  style={{ width: `${Math.max(4, pct)}%` }}
                />
              </div>
            )}

            {isExpanded && task.failedItems.length > 0 && (
              <div className="border-t border-zinc-800/80 px-3.5 py-2.5 max-h-36 overflow-y-auto space-y-1 bg-[#09090B]/70">
                {task.failedItems.slice(0, 20).map((f) => (
                  <p
                    key={`${f.id}-${f.name}`}
                    className="text-[11px] text-rose-300 truncate"
                    title={`${f.name}: ${f.error}`}
                  >
                    <span className="font-mono text-zinc-300">{f.name}:</span>{' '}
                    {f.error}
                  </p>
                ))}
                {task.failedItems.length > 20 && (
                  <p className="text-[10px] text-zinc-500">
                    {t(
                      `…a dalších ${task.failedItems.length - 20} chyb.`,
                      `…and ${task.failedItems.length - 20} more errors.`
                    )}
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
