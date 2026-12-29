'use client';

import {
  ToolResultRow,
  ToolResultSection,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import type { UIChatMessage } from '@lobechat/types';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupSelectors } from '@/store/agentGroup/selectors';

import type { TaskItem } from '../types';
import { MemberTaskDetail, MemberTaskTitle } from './MemberProgress';

export interface MemberTaskRowProps {
  /** The member's own message, once the server started it. */
  anchor?: UIChatMessage;
  /** The instruction is still being written. */
  animated?: boolean;
  task: Partial<TaskItem>;
}

/** One member's task: who does what and how it goes. Unfolds to the instruction and the answer. */
export const MemberTaskRow = memo<MemberTaskRowProps>(({ anchor, animated, task }) => {
  const { t } = useTranslation(['plugin', 'tool']);
  const { agentId, instruction, title } = task;
  const activeGroupId = useAgentGroupStore(agentGroupSelectors.activeGroupId);
  const agent = useAgentGroupStore((s) =>
    activeGroupId && agentId
      ? agentGroupSelectors.getAgentByIdFromGroup(activeGroupId, agentId)(s)
      : undefined,
  );

  const agentName =
    agent?.title || t('agentGroupManagement.executeTask.intervention.unknownAgent', { ns: 'tool' });

  return (
    <ToolResultRow
      description={title && agentName}
      title={<MemberTaskTitle anchor={anchor}>{title || agentName}</MemberTaskTitle>}
      detail={
        (instruction || anchor) && (
          <>
            {instruction && (
              <ToolResultText
                animated={animated}
                follow={animated}
                label={t('builtins.lobe-claude-code.agent.instruction')}
              >
                {instruction}
              </ToolResultText>
            )}
            {anchor && (
              <ToolResultSection label={t('builtins.lobe-claude-code.agent.result')}>
                <MemberTaskDetail anchor={anchor} />
              </ToolResultSection>
            )}
          </>
        )
      }
      icon={
        <AgentAvatar
          agentId={agentId}
          avatar={agent?.avatar}
          background={agent?.backgroundColor || cssVar.colorBgContainer}
          name={agentName}
          shape={'square'}
          size={32}
        />
      }
    />
  );
});

MemberTaskRow.displayName = 'MemberTaskRow';
