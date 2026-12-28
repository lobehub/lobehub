'use client';

import { Button, Flexbox, Text } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import AgentOwnedSkillDetailContent from '@/features/AgentOwnedSkillModal/DetailContent';
import { AgentOwnedSkillVersionsToggle } from '@/features/AgentOwnedSkillModal/DetailHeader';
import { useAgentOwnedSkillMenu } from '@/features/AgentOwnedSkillModal/useAgentOwnedSkillMenu';
import { createDetailViewStore } from '@/features/AgentOwnedSkillModal/viewStore';
import { usePortalShareUrl } from '@/features/Portal/components/PortalMoreMenu/shareUrl';

import NoteBox from './NoteBox';
import PanelHero from './PanelHero';
import PanelLayout from './PanelLayout';
import { PanelContent } from './SidePanel';
import type { Assistant, OwnSkill } from './useAssistants';

interface OwnSkillPanelProps {
  assistant: Assistant;
  onClose: () => void;
  onPromote: () => void;
  skill: OwnSkill;
}

/** A skill an assistant wrote for itself: nobody else has it until it joins the library. */
const OwnSkillPanel = ({ assistant, onClose, onPromote, skill }: OwnSkillPanelProps) => {
  const { t } = useTranslation(['setting', 'chat']);
  const [viewStore] = useState(createDetailViewStore);
  const params = { agentId: skill.agentId, skillId: skill.id };
  const title = skill.title || skill.name;
  const { remove } = useAgentOwnedSkillMenu(skill.agentId, assistant.mine, onClose);
  const copyLink = usePortalShareUrl(`/skills/${skill.id}`);

  return (
    <PanelContent
      actions={<AgentOwnedSkillVersionsToggle {...params} viewStore={viewStore} />}
      title={title}
      onClose={onClose}
    >
      <PanelLayout
        intro={
          <>
            <PanelHero
              description={skill.description}
              name={skill.name}
              title={title}
              menu={{
                copyLink,
                delete: assistant.mine ? () => remove({ id: skill.id, name: title }) : undefined,
              }}
            />
            <NoteBox row>
              <AgentAvatar
                agentId={assistant.id}
                avatar={assistant.avatar}
                background={assistant.backgroundColor}
                name={assistant.name}
                size={20}
              />
              <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
                <Text fontSize={13}>{t('skillCenter.own.only', { name: assistant.name })}</Text>
                {assistant.mine && (
                  <Text fontSize={12} type={'secondary'}>
                    {t('skillCenter.own.promoteDesc')}
                  </Text>
                )}
              </Flexbox>
              {assistant.mine && (
                <Button
                  size={'small'}
                  style={{ flex: 'none' }}
                  variant={'secondary'}
                  onClick={onPromote}
                >
                  {t('chat:agentOwnedSkill.action.promote')}
                </Button>
              )}
            </NoteBox>
          </>
        }
      >
        <AgentOwnedSkillDetailContent {...params} viewStore={viewStore} />
      </PanelLayout>
    </PanelContent>
  );
};

OwnSkillPanel.displayName = 'OwnSkillPanel';

export default OwnSkillPanel;
