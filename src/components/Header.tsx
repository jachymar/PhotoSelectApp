import React from 'react';
import { useI18n } from '../lib/i18n';

export type AppView = 'phone' | 'drive' | 'select' | 'delete' | 'menu';

interface HeaderProps {
  activeView: AppView;
  hasUpdateAvailable?: boolean;
  onNavigate: (view: AppView) => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeView,
  hasUpdateAvailable = false,
  onNavigate,
}) => {
  const { t } = useI18n();

  return (
    <header className="hidden md:block sticky top-0 z-30 border-b border-zinc-800/80 bg-[#09090B]/95 backdrop-blur-md pt-safe px-safe">
      <div className="mx-auto flex h-12 sm:h-14 max-w-6xl items-center justify-between gap-4 sm:gap-8 px-4 sm:px-6 lg:px-8">
        {/* Zone 1: Single text element Brand wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('phone')}
          className="font-display min-h-[44px] inline-flex items-center text-base sm:text-lg font-bold tracking-tight text-zinc-100 whitespace-nowrap shrink-0 transition-colors hover:text-amber-400 focus-visible:outline-2 focus-visible:outline-amber-500 rounded-sm cursor-pointer"
        >
          Selectra
        </button>

        {/* Zone 2: Clean single-line text navigation links (Tablet & Desktop) */}
        <nav
          aria-label={t('Hlavní navigace', 'Main navigation')}
          className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-400"
        >
          <button
            type="button"
            onClick={() => onNavigate('phone')}
            className={`min-h-[44px] inline-flex items-center whitespace-nowrap shrink-0 transition-colors hover:text-zinc-100 hover:underline underline-offset-4 cursor-pointer ${
              activeView === 'phone' ? 'text-zinc-100 underline' : ''
            }`}
          >
            {t('Lokální úložiště', 'Local Storage')}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('drive')}
            className={`min-h-[44px] inline-flex items-center whitespace-nowrap shrink-0 transition-colors hover:text-zinc-100 hover:underline underline-offset-4 cursor-pointer ${
              activeView === 'drive' ? 'text-zinc-100 underline' : ''
            }`}
          >
            Google Drive
          </button>
          <button
            type="button"
            onClick={() => onNavigate('select')}
            className={`min-h-[44px] inline-flex items-center whitespace-nowrap shrink-0 transition-colors hover:text-amber-300 hover:underline underline-offset-4 cursor-pointer ${
              activeView === 'select' ? 'text-amber-400 underline' : ''
            }`}
          >
            {t('Výběr', 'Select')}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('delete')}
            className={`min-h-[44px] inline-flex items-center whitespace-nowrap shrink-0 transition-colors hover:text-rose-300 hover:underline underline-offset-4 cursor-pointer ${
              activeView === 'delete' ? 'text-rose-400 underline' : ''
            }`}
          >
            {t('Mazání', 'Delete')}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('menu')}
            aria-label={
              hasUpdateAvailable
                ? t('Menu — je dostupná aktualizace', 'Menu — update available')
                : 'Menu'
            }
            className={`min-h-[44px] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors hover:text-zinc-100 hover:underline underline-offset-4 cursor-pointer ${
              activeView === 'menu' ? 'text-zinc-100 underline' : ''
            }`}
          >
            <span>Menu</span>
            {hasUpdateAvailable && (
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-amber-400 ring-2 ring-[#09090B]"
              />
            )}
          </button>
        </nav>

        <div className="hidden md:block w-16 shrink-0" aria-hidden="true" />
      </div>
    </header>
  );
};
