'use client';

import { ActionIcon, Button, Flexbox } from '@lobehub/ui';
import { FolderOpenIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  GitHubSkillSource,
  GitHubSkillUpdate,
  hasGitHubSource,
} from '@/features/AgentSkillDetail/GitHubSkillUpdate';
import { usePermission } from '@/hooks/usePermission';
import { useResourceManageableChecker } from '@/hooks/useResourceManageable';

import { skillVersionOptions } from '../SkillSync/skillSyncView';
import { useSkillSyncRun } from '../SkillSync/useSkillSync';
import AccessSwitches from './AccessSwitches';
import MoveToAssistantNote from './MoveToAssistantNote';
import PanelHero from './PanelHero';
import { PanelContent } from './SidePanel';
import { LibrarySkillBody, LocalSkillBody } from './SkillBody';
import type { SkillCardData } from './skillCards';
import StatusLabel from './StatusLabel';
import SyncNote from './SyncNote';
import type { Assistant } from './useAssistants';
import { useDeleteSkills } from './useDeleteSkills';
import { canSwitchAgents, useSkillAccess } from './useSkillCenter';

interface SkillPanelProps {
  assistants: Assistant[];
  card: SkillCardData;
  onClose: () => void;
  /** The assistant whose page this opened from: the skill can become its own there. */
  viewedFrom?: Assistant;
}

/** One skill of the library or of this computer: who can use it, and what it says. */
const SkillPanel = ({ assistants, card, onClose, viewedFrom }: SkillPanelProps) => {
  const { t } = useTranslation(['setting', 'common']);
  const { entry, item, view } = card;
  const access = useSkillAccess();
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

  return (
    <PanelContent
      actions={
        <>
          {item && hasGitHubSource(item) && (
            <>
              <GitHubSkillUpdate skill={item} />
              <GitHubSkillSource skill={item} />
            </>
          )}
          {folder && (
            <ActionIcon
              icon={FolderOpenIcon}
              size={'small'}
              title={t('skillSync.action.openFolder')}
              onClick={() => run.openFolder(folder)}
            />
          )}
          {onDelete && (
            <ActionIcon
              icon={Trash2Icon}
              size={'small'}
              title={t('common:delete')}
              onClick={onDelete}
            />
          )}
        </>
      }
      onClose={onClose}
    >
      <Flexbox gap={20} padding={16}>
        <PanelHero description={card.description} name={card.name} title={card.title}>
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
        <AccessSwitches
          agents={card.agents}
          assistantIds={card.assistantIds}
          assistants={assistants.filter(({ mine }) => mine)}
          disabled={!canEdit || !canSwitchAgents(card)}
          onAssistant={(id, on) => access.setAssistant(card, id, on)}
          onLocalAgent={(id, on) => access.setLocalAgent([card], id, on)}
        />
        {dir ? (
          <LocalSkillBody dir={dir} key={dir} />
        ) : (
          item && <LibrarySkillBody id={item.id} key={item.id} />
        )}
      </Flexbox>
    </PanelContent>
  );
};

SkillPanel.displayName = 'SkillPanel';

export default SkillPanel;
