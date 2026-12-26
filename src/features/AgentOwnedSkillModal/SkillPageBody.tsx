'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { memo, useMemo } from 'react';

import AgentOwnedSkillDetailContent from './DetailContent';
import AgentOwnedSkillDetailHeader from './DetailHeader';
import { createDetailViewStore } from './viewStore';

interface AgentOwnedSkillPageBodyProps {
  agentId: string;
  /** The skill's name as the opener already knows it, shown until the detail loads. */
  fallbackTitle?: string;
  skillId: string;
}

/**
 * One agent-owned skill laid out as a page: the title row over its content or
 * version history. Shared by `/skills/:id` and `/agent/:aid/skills/:skillId`.
 */
const SkillPageBodyInner = memo<AgentOwnedSkillPageBodyProps>(
  ({ agentId, fallbackTitle = '', skillId }) => {
    const viewStore = useMemo(() => createDetailViewStore(), []);

    return (
      <Flexbox height={'100%'} style={{ minHeight: 0 }} width={'100%'}>
        <Flexbox
          paddingBlock={12}
          paddingInline={16}
          style={{ borderBlockEnd: `1px solid ${cssVar.colorBorderSecondary}` }}
        >
          <AgentOwnedSkillDetailHeader
            agentId={agentId}
            fallbackTitle={fallbackTitle}
            skillId={skillId}
            viewStore={viewStore}
          />
        </Flexbox>
        <AgentOwnedSkillDetailContent agentId={agentId} skillId={skillId} viewStore={viewStore} />
      </Flexbox>
    );
  },
);

SkillPageBodyInner.displayName = 'AgentOwnedSkillPageBodyInner';

// Keyed by skill, so switching skills lands on the new one's content, not the old history view.
const AgentOwnedSkillPageBody = memo<AgentOwnedSkillPageBodyProps>((props) => (
  <SkillPageBodyInner key={`${props.agentId}:${props.skillId}`} {...props} />
));

AgentOwnedSkillPageBody.displayName = 'AgentOwnedSkillPageBody';

export default AgentOwnedSkillPageBody;
