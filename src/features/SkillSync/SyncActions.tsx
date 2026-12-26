'use client';

import type { SkillSyncEntry } from '@lobechat/electron-client-ipc';
import { ActionIcon, Button } from '@lobehub/ui';
import { FolderOpenIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { SkillSyncView } from './skillSyncView';
import type { SkillSyncRun } from './useSkillSync';

interface SyncActionsProps {
  entry: SkillSyncEntry | undefined;
  /** The folder on screen. */
  folder?: string;
  run: SkillSyncRun;
  view: SkillSyncView;
}

/** The title row's side of the sync: one step that needs no reading first, and the folder. */
const SyncActions = ({ entry, folder, run, view }: SyncActionsProps) => {
  const { t } = useTranslation('setting');
  if (!entry) return null;
  const { dir, id } = entry;

  return (
    <>
      {folder && view.action !== 'openFolder' && (
        <ActionIcon
          icon={FolderOpenIcon}
          size={'small'}
          title={t('skillSync.action.openFolder')}
          onClick={() => run.openFolder(folder)}
        />
      )}
      {view.action === 'download' && id && (
        <Button loading={run.running} size={'small'} onClick={() => run.download({ ids: [id] })}>
          {t(
            entry.state === 'cloud-changes'
              ? 'skillSync.action.syncChanges'
              : 'skillSync.action.download',
          )}
        </Button>
      )}
      {view.action === 'upload' && dir && (
        <Button
          loading={run.running}
          size={'small'}
          type={id ? undefined : 'primary'}
          onClick={() => run.upload({ dirs: [dir] })}
        >
          {t(id ? 'skillSync.action.syncChanges' : 'skillSync.action.upload')}
        </Button>
      )}
    </>
  );
};

SyncActions.displayName = 'SkillSyncActions';

export default SyncActions;
