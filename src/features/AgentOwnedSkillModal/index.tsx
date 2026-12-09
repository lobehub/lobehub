'use client';

import { createModal, type ModalInstance } from '@lobehub/ui';
import { t } from 'i18next';

import AgentOwnedSkillDetailContent from './DetailContent';
import AgentOwnedSkillDetailHeader from './DetailHeader';
import PromoteAgentOwnedSkillContent, {
  type PromoteAgentOwnedSkillContentProps,
} from './PromoteContent';
import { createDetailViewStore } from './viewStore';

export interface AgentOwnedSkillModalOptions {
  agentId: string;
  skillId: string;
  /** The skill's name as the opener already knows it. */
  title: string;
}

/** Read-only detail of one of an agent's own skills. */
export const createAgentOwnedSkillModal = ({
  agentId,
  skillId,
  title,
}: AgentOwnedSkillModalOptions): ModalInstance => {
  const viewStore = createDetailViewStore();

  return createModal({
    content: (
      <AgentOwnedSkillDetailContent agentId={agentId} skillId={skillId} viewStore={viewStore} />
    ),
    footer: null,
    maskClosable: true,
    styles: {
      content: {
        display: 'flex',
        flexDirection: 'column',
        height: 'min(80vh, 800px)',
        overflow: 'hidden',
        padding: 0,
      },
      title: { flex: 1, minWidth: 0 },
    },
    title: (
      <AgentOwnedSkillDetailHeader
        agentId={agentId}
        fallbackTitle={title || t('workingPanel.skills.detail.title', { ns: 'chat' })}
        skillId={skillId}
        viewStore={viewStore}
      />
    ),
    width: 'min(90vw, 960px)',
  });
};

/** Confirms moving an agent's own skill into the library. */
export const createPromoteAgentOwnedSkillModal = (
  props: PromoteAgentOwnedSkillContentProps,
): ModalInstance =>
  createModal({
    content: <PromoteAgentOwnedSkillContent {...props} />,
    footer: null,
    maskClosable: true,
    styles: { header: { borderBottom: 'none' } },
    title: t('agentOwnedSkill.promote.title', { name: props.name, ns: 'chat' }),
    width: 'min(90vw, 440px)',
  });
