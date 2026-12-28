'use client';

import { Button, Flexbox, Icon } from '@lobehub/ui';
import { FolderOpenIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  GitHubSkillSource,
  GitHubSkillUpdate,
  hasGitHubSource,
} from '@/features/AgentSkillDetail/GitHubSkillUpdate';
import { usePortalShareUrl } from '@/features/Portal/components/PortalMoreMenu/shareUrl';
import type { PortalMoreMenuConfig } from '@/features/Portal/components/PortalMoreMenu/types';
import { usePermission } from '@/hooks/usePermission';
import { useResourceManageableChecker } from '@/hooks/useResourceManageable';

import { skillVersionOptions } from '../SkillSync/skillSyncView';
import { useSkillSyncRun } from '../SkillSync/useSkillSync';
import AccessRow from './AccessRow';
import MoveToAssistantNote from './MoveToAssistantNote';
import PanelHero from './PanelHero';
import PanelLayout from './PanelLayout';
import { PanelContent } from './SidePanel';
import { LibrarySkillBody, LocalSkillBody } from './SkillBody';
import type { SkillCardData } from './skillCards';
import StatusLabel from './StatusLabel';
import SyncNote from './SyncNote';
import type { Assistant } from './useAssistants';
import { useDeleteSkills } from './useDeleteSkills';

interface SkillPanelProps {
  assistants: Assistant[];
  card: SkillCardData;
  onClose: () => void;
  /** The assistant whose page this opened from: the skill can become its own there. */
  viewedFrom?: Assistant;
}

/** One skill of the library or of this computer: who can use it, and what it says. */
const SkillPanel = ({ assistants, card, onClose, viewedFrom }: SkillPanelProps) => {
  const { t } = useTranslation('setting');
  const { entry, item, view } = card;
  const run = useSkillSyncRun();
  const { allowed: canEdit } = usePermission('edit_own_content');
  const isManageable = useResourceManageableChecker();
  const onDelete = useDeleteSkills([card], onClose);
  const [picked, setPicked] = useState<string>();
  const options = skillVersionOptions(entry);
  const version = options.find(({ key }) => key === picked) ?? options[0];
  // What is on screen: a version that was picked, else the library's, else the folder.
  const dir = version ? version.dir : item ? undefined : (entry?.dir ?? entry?.duplicates?.[0]);
  const folder = dir ?? entry?.dir;
  const copyLink = usePortalShareUrl(item && `/skills/${item.id}`);
  const menu: PortalMoreMenuConfig = {
    copyLink,
    delete: onDelete,
    extraItems: folder
      ? [
          {
            icon: <Icon icon={FolderOpenIcon} />,
            key: 'openFolder',
            label: t('skillSync.action.openFolder'),
            onClick: () => run.openFolder(folder),
          },
        ]
      : undefined,
  };

  return (
    <PanelContent
      title={card.title}
      actions={
        item &&
        hasGitHubSource(item) && (
          <>
            <GitHubSkillUpdate skill={item} />
            <GitHubSkillSource skill={item} />
          </>
        )
      }
      onClose={onClose}
    >
      <PanelLayout
        intro={
          <>
            <PanelHero
              description={card.description}
              menu={menu}
              name={card.name}
              title={card.title}
            >
              <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
                <StatusLabel card={card} />
                {view.action === 'upload' && entry?.dir && (
                  <Button
                    loading={run.running}
                    size={'small'}
                    variant={'secondary'}
                    onClick={() => run.upload({ dirs: [entry.dir!] })}
                  >
                    {t(item ? 'skillCenter.action.uploadChanges' : 'skillCenter.action.upload')}
                  </Button>
                )}
                {view.action === 'download' && entry?.id && (
                  <Button
                    loading={run.running}
                    size={'small'}
                    variant={'secondary'}
                    onClick={() => run.download({ ids: [entry.id!] })}
                  >
                    {t(
                      card.status === 'cloudChanges'
                        ? 'skillCenter.action.update'
                        : 'skillSync.action.download',
                    )}
                  </Button>
                )}
              </Flexbox>
            </PanelHero>
            <SyncNote
              card={card}
              options={options}
              run={run}
              version={version}
              onVersionChange={setPicked}
            />
            {viewedFrom?.mine &&
              item &&
              canEdit &&
              card.assistantIds.includes(viewedFrom.id) &&
              isManageable(item.userId) && (
                <MoveToAssistantNote
                  assistant={viewedFrom}
                  skillId={item.id}
                  title={card.title}
                  onMoved={onClose}
                />
              )}
            <AccessRow assistants={assistants} canEdit={canEdit} card={card} />
          </>
        }
      >
        {dir ? (
          <LocalSkillBody dir={dir} key={dir} />
        ) : (
          item && <LibrarySkillBody id={item.id} key={item.id} />
        )}
      </PanelLayout>
    </PanelContent>
  );
};

SkillPanel.displayName = 'SkillPanel';

export default SkillPanel;
