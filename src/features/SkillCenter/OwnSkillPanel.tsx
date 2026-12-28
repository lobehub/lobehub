'use client';

import { Button, Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import AgentOwnedSkillDetailContent from '@/features/AgentOwnedSkillModal/DetailContent';
import { useAgentOwnedSkillMenu } from '@/features/AgentOwnedSkillModal/useAgentOwnedSkillMenu';
import { usePortalShareUrl } from '@/features/Portal/components/PortalMoreMenu/shareUrl';

import NoteBox from './NoteBox';
import PanelHero from './PanelHero';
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
  const title = skill.title || skill.name;
  const { remove } = useAgentOwnedSkillMenu(skill.agentId, assistant.mine, onClose);
  const copyLink = usePortalShareUrl(`/skills/${skill.id}`);

  return (
    <PanelContent title={title} onClose={onClose}>
      <Flexbox flex={'none'} gap={16} paddingBlock={'16px 8px'} paddingInline={16}>
        <PanelHero
          description={skill.description}
          name={skill.name}
          title={title}
          version={skill.latestVersion}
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
      </Flexbox>
      <AgentOwnedSkillDetailContent agentId={skill.agentId} key={skill.id} skillId={skill.id} />
    </PanelContent>
  );
};

OwnSkillPanel.displayName = 'OwnSkillPanel';

export default OwnSkillPanel;
