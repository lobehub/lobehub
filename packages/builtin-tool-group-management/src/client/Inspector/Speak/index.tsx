'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupSelectors } from '@/store/agentGroup/selectors';

import type { SpeakParams } from '../../../types';

export const SpeakInspector = memo<BuiltinInspectorProps<SpeakParams>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');

    const agentId = args?.agentId || partialArgs?.agentId;

    // Get active group ID and agent from store
    const activeGroupId = useAgentGroupStore(agentGroupSelectors.activeGroupId);
    const agent = useAgentGroupStore((s) =>
      activeGroupId && agentId
        ? agentGroupSelectors.getAgentByIdFromGroup(activeGroupId, agentId)(s)
        : undefined,
    );
    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        subject={agent?.title}
        title={t('builtins.builtin-group-management.inspector.speak.title')}
        subjectIcon={
          agent && (
            <AgentAvatar
              agentId={agentId}
              avatar={agent.avatar}
              background={agent.backgroundColor ?? undefined}
              shape={'square'}
              size={16}
              title={agent.title || undefined}
            />
          )
        }
      />
    );
  },
);

SpeakInspector.displayName = 'SpeakInspector';

export default SpeakInspector;
