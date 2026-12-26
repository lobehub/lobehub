'use client';

import { ActionIcon, Button, confirmModal, DropdownMenu, Flexbox, Icon } from '@lobehub/ui';
import { FolderOpenIcon, MoreHorizontalIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  GitHubSkillSource,
  GitHubSkillUpdate,
  hasGitHubSource,
} from '@/features/AgentSkillDetail/GitHubSkillUpdate';
import { useUninstallLibrarySkill } from '@/features/Marketplace/Skills/useUninstallLibrarySkill';
import { usePermission } from '@/hooks/usePermission';
import { useResourceManageable } from '@/hooks/useResourceManageable';

import { skillVersionOptions } from '../SkillSync/skillSyncView';
import { useSkillSyncRun } from '../SkillSync/useSkillSync';
import AccessSwitches from './AccessSwitches';
import PanelHero from './PanelHero';
import { PanelContent } from './SidePanel';
import { LibrarySkillBody, LocalSkillBody } from './SkillBody';
import type { SkillCardData } from './skillCards';
import StatusLabel from './StatusLabel';
import SyncNote from './SyncNote';
import type { Assistant } from './useAssistants';
import { canSwitchAgents, useSkillAccess } from './useSkillCenter';

const LibraryMenu = ({ id, onRemoved }: { id: string; onRemoved: () => void }) => {
  const { t } = useTranslation(['setting', 'plugin', 'common']);
  const { removing, uninstall } = useUninstallLibrarySkill(id);

  const confirm = () =>
    confirmModal({
      cancelText: t('common:cancel'),
      content: t('skillCenter.remove.content'),
      okButtonProps: { danger: true },
      okText: t('skillCenter.remove.ok'),
      onOk: async () => {
        await uninstall();
        onRemoved();
      },
      title: t('skillCenter.remove.title'),
    });

  return (
    <DropdownMenu
      placement={'bottomRight'}
      items={[
        {
          danger: true,
          icon: <Icon icon={Trash2Icon} />,
          key: 'remove',
          label: t('skillCenter.remove.ok'),
          onClick: confirm,
        },
      ]}
    >
      <ActionIcon
        icon={MoreHorizontalIcon}
        loading={removing}
        size={'small'}
        title={t('common:more')}
      />
    </DropdownMenu>
  );
};

interface SkillPanelProps {
  assistants: Assistant[];
  card: SkillCardData;
  onClose: () => void;
}

/** One skill of the library or of this computer: who can use it, and what it says. */
const SkillPanel = ({ assistants, card, onClose }: SkillPanelProps) => {
  const { t } = useTranslation('setting');
  const { entry, item, view } = card;
  const access = useSkillAccess();
  const run = useSkillSyncRun();
  const { allowed: canEdit } = usePermission('edit_own_content');
  const canManage = useResourceManageable(item?.userId);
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
          {item && canEdit && canManage && <LibraryMenu id={item.id} onRemoved={onClose} />}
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
                onClick={() => run.upload({ dirs: [entry.dir!] })}
              >
                {t(item ? 'skillCenter.action.uploadChanges' : 'skillCenter.action.upload')}
              </Button>
            )}
            {view.action === 'download' && entry?.id && (
              <Button
                loading={run.running}
                size={'small'}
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
