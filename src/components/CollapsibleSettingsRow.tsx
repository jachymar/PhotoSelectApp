import React from 'react';
import { ChevronDown } from 'lucide-react';
import { triggerHaptic } from '../lib/haptics';

export type SettingsIconTone = 'amber' | 'zinc' | 'emerald' | 'rose' | 'sky';

const ICON_TONE_CLASSES: Record<SettingsIconTone, string> = {
  amber: 'bg-amber-500/12 text-amber-400 border-amber-500/20',
  zinc: 'bg-zinc-800/90 text-zinc-300 border-zinc-700/60',
  emerald: 'bg-emerald-500/12 text-emerald-400 border-emerald-500/20',
  rose: 'bg-rose-500/12 text-rose-400 border-rose-500/20',
  sky: 'bg-sky-500/12 text-sky-400 border-sky-500/20',
};

const DOT_TONE_CLASSES: Record<'amber' | 'emerald' | 'rose', string> = {
  amber: 'bg-amber-400',
  emerald: 'bg-emerald-400',
  rose: 'bg-rose-400',
};

interface SettingsGroupProps {
  label?: string;
  children: React.ReactNode;
  className?: string;
  compact?: boolean;
}

export const SettingsGroup: React.FC<SettingsGroupProps> = ({
  label,
  children,
  className = '',
  compact = false,
}) => {
  return (
    <div className={className}>
      {label && (
        <h2
          className={`px-1 font-semibold uppercase tracking-wider text-zinc-500 ${
            compact ? 'text-[10px] mb-1.5' : 'text-[11px] mb-2'
          }`}
        >
          {label}
        </h2>
      )}
      <div
        className={`border border-zinc-800 bg-[#141417] divide-y divide-zinc-800/80 overflow-hidden ${
          compact ? 'rounded-xl' : 'rounded-2xl'
        }`}
      >
        {children}
      </div>
    </div>
  );
};

interface CollapsibleSettingsRowProps {
  id?: string;
  icon: React.ReactNode;
  iconTone?: SettingsIconTone;
  title: string;
  summary?: React.ReactNode;
  statusDot?: 'amber' | 'emerald' | 'rose' | null;
  trailingValue?: React.ReactNode;
  isOpen: boolean;
  onToggle: () => void;
  children: React.ReactNode;
  compact?: boolean;
  standalone?: boolean;
  className?: string;
}

export const CollapsibleSettingsRow: React.FC<CollapsibleSettingsRowProps> = ({
  id,
  icon,
  iconTone = 'amber',
  title,
  summary,
  statusDot = null,
  trailingValue,
  isOpen,
  onToggle,
  children,
  compact = false,
  standalone = false,
  className = '',
}) => {
  const handleToggle = () => {
    triggerHaptic('selection');
    onToggle();
  };

  return (
    <section
      id={id}
      className={`scroll-mt-20 ${
        standalone
          ? `${compact ? 'rounded-xl' : 'rounded-2xl'} border border-zinc-800 bg-[#141417] overflow-hidden`
          : ''
      } ${className}`}
    >
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={isOpen}
        className={`w-full text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
          compact
            ? 'min-h-[52px] px-3 py-2.5'
            : 'min-h-[60px] px-3.5 py-3 sm:px-5 sm:py-3.5'
        } ${
          isOpen
            ? 'bg-zinc-900/70'
            : 'hover:bg-zinc-800/35 active:bg-zinc-800/55'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div
            className={`relative shrink-0 flex items-center justify-center rounded-xl border ${
              compact ? 'h-8 w-8' : 'h-9 w-9 sm:h-10 sm:w-10'
            } ${ICON_TONE_CLASSES[iconTone]}`}
          >
            {icon}
            {statusDot && (
              <span
                className={`absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#141417] ${DOT_TONE_CLASSES[statusDot]}`}
                aria-hidden="true"
              />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span
                className={`font-semibold text-zinc-100 leading-snug break-words ${
                  compact ? 'text-[13px]' : 'text-[15px] sm:text-base'
                }`}
              >
                {title}
              </span>
            </div>
            {summary !== undefined && summary !== null && summary !== '' && (
              <div
                className={`text-zinc-400 leading-snug break-words mt-0.5 ${
                  compact ? 'text-[11px]' : 'text-xs sm:text-[13px]'
                }`}
              >
                {summary}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {trailingValue && (
            <div className="text-right shrink-0">{trailingValue}</div>
          )}
          <ChevronDown
            className={`w-4 h-4 shrink-0 transition-transform duration-200 ${
              isOpen ? 'rotate-180 text-amber-400' : 'text-zinc-500'
            }`}
            aria-hidden="true"
          />
        </div>
      </button>

      {isOpen && (
        <div
          className={`border-t border-zinc-800/75 bg-[#0C0C0F]/85 ${
            compact
              ? 'px-3 py-3.5 space-y-3.5'
              : 'px-3.5 py-4 sm:px-5 sm:py-5 space-y-4'
          }`}
        >
          {children}
        </div>
      )}
    </section>
  );
};
