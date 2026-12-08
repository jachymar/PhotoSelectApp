import React, { useEffect, useState } from 'react';
import { Check, Loader2, Pencil, Search, X } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { NativePhotoEditorApp } from '../lib/localMedia';
import type { PreferredPhotoEditor } from '../lib/appSettings';

interface PhotoEditorPickerModalProps {
  isOpen: boolean;
  currentEditor: PreferredPhotoEditor | null;
  subtitle?: string;
  onSelect: (editor: PreferredPhotoEditor) => void;
  onClear?: () => void;
  onClose: () => void;
}

export const PhotoEditorPickerModal: React.FC<PhotoEditorPickerModalProps> = ({
  isOpen,
  currentEditor,
  subtitle,
  onSelect,
  onClear,
  onClose,
}) => {
  const { t: tr } = useI18n();
  const [apps, setApps] = useState<NativePhotoEditorApp[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    setQuery('');

    const loadApps = async () => {
      try {
        if (!window.FrameCullNative?.listPhotoEditorApps) {
          setApps([]);
          setError(
            tr(
              'Výběr nainstalovaného editoru je dostupný v Android aplikaci Selectra.',
              'Selecting an installed photo editor is available in the Android Selectra app.'
            )
          );
          return;
        }
        const list = await window.FrameCullNative.listPhotoEditorApps();
        if (!cancelled) {
          setApps(list);
          if (list.length === 0) {
            setError(
              tr(
                'V zařízení nebyla nalezena žádná aplikace pro úpravu fotografií.',
                'No photo editing apps were found on this device.'
              )
            );
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : tr(
                  'Nepodařilo se načíst seznam nainstalovaných aplikací.',
                  'Failed to load installed apps.'
                )
          );
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    void loadApps();
    return () => {
      cancelled = true;
    };
  }, [isOpen, tr]);

  useEffect(() => {
    if (!isOpen) return;
    const onHardwareBack = (e: Event) => {
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('selectraHardwareBack', onHardwareBack, true);
    return () => {
      window.removeEventListener('selectraHardwareBack', onHardwareBack, true);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const trimmedQuery = query.trim().toLowerCase();
  const filteredApps = trimmedQuery
    ? apps.filter(
        (a) =>
          a.label.toLowerCase().includes(trimmedQuery) ||
          a.packageName.toLowerCase().includes(trimmedQuery)
      )
    : apps;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm px-2 sm:px-4 modal-safe"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md max-h-[85dvh] sm:max-h-[82vh] flex flex-col rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-3.5 sm:px-4 py-3 sm:py-3.5 border-b border-zinc-800/80">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Pencil className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="break-words sm:truncate">
                {tr('Výchozí editor fotek', 'Default photo editor')}
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400 leading-relaxed">
              {subtitle ||
                tr(
                  'Vyberte aplikaci (např. Lightroom), která se otevře po klepnutí na ikonu tužky.',
                  'Choose an app (e.g. Lightroom) to open when tapping the pencil button.'
                )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('Zavřít', 'Close')}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-900 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {apps.length > 6 && (
          <div className="px-4 pt-3 pb-1">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr('Hledat aplikaci…', 'Search app…')}
                className="w-full h-9 pl-8 pr-3 rounded-lg bg-zinc-900 border border-zinc-800 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500/60"
              />
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-3 py-2.5 space-y-1">
          {isLoading ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-zinc-400 text-xs">
              <Loader2 className="w-5 h-5 animate-spin text-amber-400" />
              <span>
                {tr('Načítám nainstalované editory…', 'Loading installed editors…')}
              </span>
            </div>
          ) : error ? (
            <div className="py-6 px-3 text-center text-xs text-zinc-400 leading-relaxed">
              {error}
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="py-6 px-3 text-center text-xs text-zinc-500">
              {tr('Žádná aplikace neodpovídá hledání.', 'No apps match your search.')}
            </div>
          ) : (
            filteredApps.map((app) => {
              const isSelected = currentEditor?.packageName === app.packageName;
              return (
                <button
                  key={app.packageName}
                  type="button"
                  onClick={() =>
                    onSelect({
                      packageName: app.packageName,
                      label: app.label,
                    })
                  }
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border text-left transition-colors ${
                    isSelected
                      ? 'bg-amber-500/12 border-amber-500/45 text-white'
                      : 'bg-zinc-900/50 border-zinc-800/80 text-zinc-200 hover:bg-zinc-900 hover:border-zinc-700'
                  }`}
                >
                  {app.iconDataUrl ? (
                    <img
                      src={app.iconDataUrl}
                      alt=""
                      className="w-8 h-8 rounded-lg object-contain shrink-0"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-lg bg-zinc-800 flex items-center justify-center text-zinc-400 shrink-0">
                      <Pencil className="w-4 h-4" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium break-words sm:truncate">{app.label}</div>
                    <div className="text-[11px] text-zinc-500 break-words sm:truncate">
                      {app.isKnownEditor
                        ? tr('Doporučený editor fotek', 'Recommended photo editor')
                        : app.packageName}
                    </div>
                  </div>
                  {isSelected && (
                    <Check className="w-4 h-4 text-amber-400 shrink-0" />
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-3.5 sm:px-4 py-3 border-t border-zinc-800/80 bg-zinc-950/90">
          {currentEditor && onClear ? (
            <button
              type="button"
              onClick={onClear}
              className="min-h-[42px] sm:min-h-0 px-3 py-2 rounded-lg text-xs font-medium text-zinc-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
            >
              {tr('Zrušit výchozí', 'Clear default')}
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] sm:min-h-0 px-3.5 py-2 rounded-lg border border-zinc-800 bg-zinc-900 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors"
          >
            {tr('Zavřít', 'Close')}
          </button>
        </div>
      </div>
    </div>
  );
};
