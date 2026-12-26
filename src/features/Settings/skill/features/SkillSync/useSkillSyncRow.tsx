import type { SkillSyncEntry } from '@lobechat/electron-client-ipc';
import { Button, cssVar } from '@lobehub/ui';
import { type MouseEvent, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useElectronStore } from '@/store/electron';
import { desktopStateSelectors } from '@/store/electron/selectors';

import { openConflictModal, openCredentialsModal, openDuplicateModal } from './decisionModals';
import type { SkillSyncNote, SkillSyncRowView } from './skillSyncView';
import { useSkillSyncActions } from './useSkillSync';

/** The second line and the one button a row shows for its state on this computer. */
export const useSkillSyncRow = (entry: SkillSyncEntry | undefined, view: SkillSyncRowView) => {
  const { t } = useTranslation('setting');
  const actions = useSkillSyncActions();
  const [running, setRunning] = useState(false);
  const path = view.note && 'path' in view.note ? view.note.path : '';
  const displayPath = useElectronStore(desktopStateSelectors.displayRelativePath(path));

  const run = async (work: () => Promise<void>) => {
    setRunning(true);
    try {
      await work();
    } finally {
      setRunning(false);
    }
  };

  const download = () => entry?.id && run(() => actions.download({ ids: [entry.id!] }));

  const act = () => {
    if (!entry) return;
    switch (view.action) {
      case 'download': {
        void download();
        break;
      }
      case 'openFolder': {
        if (entry.dir) actions.openFolder(entry.dir);
        break;
      }
      case 'resolveConflict': {
        openConflictModal(entry, actions);
        break;
      }
      case 'resolveDuplicate': {
        openDuplicateModal(entry, actions);
        break;
      }
      case 'reviewFiles': {
        openCredentialsModal(entry, actions);
        break;
      }
      case 'upload': {
        if (entry.dir) void run(() => actions.upload({ dirs: [entry.dir!] }));
        break;
      }
    }
  };

  const noteText = (note: SkillSyncNote) =>
    t(`skillSync.note.${note.key}`, { ...note, path: displayPath });
  const button: ReactNode = view.action && (
    <Button
      loading={running}
      size={'small'}
      onClick={(event: MouseEvent) => {
        event.stopPropagation();
        act();
      }}
    >
      {t(
        view.action === 'download' || (view.action === 'upload' && entry?.id)
          ? 'skillSync.action.syncChanges'
          : `skillSync.action.${view.action}`,
      )}
    </Button>
  );

  return {
    button,
    download,
    openFolder: entry?.dir ? () => actions.openFolder(entry.dir!) : undefined,
    running,
    summary: view.note && (
      <span style={view.warning ? { color: cssVar.colorWarningText } : undefined}>
        {noteText(view.note)}
      </span>
    ),
  };
};
