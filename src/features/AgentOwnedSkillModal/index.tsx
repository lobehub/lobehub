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
      // The imperative modal pins its close button absolutely (32px box, 8px from the
      // top, 12px from the right) instead of laying it out in the header row. Keep the
      // header at the 48px row that centres on that button, so compact density does not
      // shrink it and push the title above the close icon, and keep the title's
      // right-hand version button clear of it.
      header: { minHeight: 48, paddingBlock: 8 },
      title: { flex: 1, minWidth: 0, paddingInlineEnd: 36 },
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
