'use client';

import type { SkillSyncEntry } from '@lobechat/electron-client-ipc';
import { Icon } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { FolderOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

import { RowMoreMenu } from '../RowActions';
import SkillListRow from '../SkillListRow';
import { localSkillView } from './skillSyncView';
import { useSkillSyncRow } from './useSkillSyncRow';

/** A skill folder on this computer that the library does not have. */
const LocalSkillItem = ({ entry }: { entry: SkillSyncEntry }) => {
  const { t } = useTranslation('setting');
  const view = localSkillView(entry);
  const { button, openFolder, summary } = useSkillSyncRow(entry, view);

  return (
    <SkillListRow
      icon={() => <Icon icon={SkillsIcon} size={ICON_SIZE.xl} />}
      summary={summary ?? entry.description}
      title={entry.name}
      extra={
        <>
          {button}
          {openFolder && view.action !== 'openFolder' && (
            <RowMoreMenu
              items={[
                {
                  icon: <Icon icon={FolderOpen} />,
                  key: 'openFolder',
                  label: t('skillSync.action.openFolder'),
                  onClick: openFolder,
                },
              ]}
            />
          )}
        </>
      }
    />
  );
};

LocalSkillItem.displayName = 'LocalSkillItem';

export default LocalSkillItem;
