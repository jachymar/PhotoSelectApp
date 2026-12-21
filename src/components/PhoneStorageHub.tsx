import React from 'react';
import { HardDrive } from 'lucide-react';
import {
  FolderResumeTarget,
  PersistedFolderSummary,
  WorkflowMode,
} from '../lib/cullPersistence';
import { LocalStreamStarter } from '../lib/localMedia';
import { LocalFolderExplorer } from './LocalFolderExplorer';
import { useI18n } from '../lib/i18n';

interface PhoneStorageHubProps {
  localSummaries: Record<string, PersistedFolderSummary>;
  onStartLocalStream: (
    starter: LocalStreamStarter,
    mode: WorkflowMode,
    explicitTarget?: FolderResumeTarget
  ) => void;
  onFolderOpened?: () => void;
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
}

export const PhoneStorageHub: React.FC<PhoneStorageHubProps> = ({
  localSummaries,
  onStartLocalStream,
  onFolderOpened,
  onRegisterBackHandler,
}) => {
  const { t } = useI18n();

  return (
    <main className="mx-auto max-w-6xl px-3 sm:px-6 lg:px-8 pt-3.5 sm:pt-5 pb-24 md:pb-12 space-y-4 sm:space-y-6 px-safe">
      {/* Top Header */}
      <div className="pb-3.5 sm:pb-5 border-b border-zinc-800/80 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-xl sm:text-3xl font-bold tracking-tight text-zinc-50 [text-wrap:balance]">
            {t('Lokální úložiště', 'Local Storage')}
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            {t(
              'Vestavěný průzkumník úložiště zařízení, SD karet i USB disků.',
              'Built-in explorer for device storage, SD cards, and USB drives.'
            )}
          </p>
        </div>
        <div className="hidden sm:flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-400">
          <HardDrive className="w-5 h-5" aria-hidden="true" />
        </div>
      </div>

      {/* In-App Local Folder Explorer */}
      <LocalFolderExplorer
        localSummaries={localSummaries}
        onStartLocalStream={onStartLocalStream}
        onFolderOpened={onFolderOpened}
        onRegisterBackHandler={onRegisterBackHandler}
      />
    </main>
  );
};
