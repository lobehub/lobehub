'use client';

import type { SkillSyncEntry } from '@lobechat/electron-client-ipc';
import { Button } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { uploadableDirs } from './skillSyncView';
import { useSkillSyncActions } from './useSkillSync';

const UploadAllButton = ({ entries }: { entries: SkillSyncEntry[] }) => {
  const { t } = useTranslation('setting');
  const { upload } = useSkillSyncActions();
  const [running, setRunning] = useState(false);
  const dirs = uploadableDirs(entries);
  // One row already has the same button.
  if (dirs.length < 2) return null;

  return (
    <Button
      loading={running}
      size={'small'}
      onClick={async () => {
        setRunning(true);
        try {
          await upload({ dirs });
        } finally {
          setRunning(false);
        }
      }}
    >
      {t('skillSync.action.uploadAll', { count: dirs.length })}
    </Button>
  );
};

UploadAllButton.displayName = 'UploadAllButton';

export default UploadAllButton;
