'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupSelectors } from '@/store/agentGroup/selectors';

import type { UpdateAgentPromptParams, UpdateAgentPromptState } from '../../../types';

export const UpdateAgentPromptInspector = memo<
  BuiltinInspectorProps<UpdateAgentPromptParams, UpdateAgentPromptState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const agentId = args?.agentId || partialArgs?.agentId;
  const prompt = args?.prompt || partialArgs?.prompt;

  // Get agent info from the current group
  const agent = useAgentGroupStore((s) => {
    const agents = s.activeGroupId ? agentGroupSelectors.getGroupAgents(s.activeGroupId)(s) : [];
    return agents.find((a) => a.id === agentId);
  });

  // Calculate length difference
  const lengthDiff = useMemo(() => {
    if (!pluginState) return null;

    const newLength = pluginState.newPrompt?.length ?? 0;
    const prevLength = pluginState.previousPrompt?.length ?? 0;
    return newLength - prevLength;
  }, [pluginState]);

  const active = isArgumentsStreaming || isLoading;
  const streamingLength = prompt?.length ?? 0;
  // The supervisor is the group itself, so its row names no agent.
  const target = agent?.isSupervisor ? undefined : agent;

  return (
    <InspectorRow
      active={active}
      subject={target?.title}
      meta={
        active
          ? streamingLength > 0 && t('builtins.inspector.chars', { count: streamingLength })
          : !!lengthDiff &&
            `${lengthDiff > 0 ? '+' : ''}${t('builtins.inspector.chars', { count: lengthDiff })}`
      }
      subjectIcon={
        target && (
          <Avatar avatar={target.avatar ?? undefined} size={16} title={target.title ?? undefined} />
        )
      }
      title={t(
        agent?.isSupervisor
          ? 'builtins.builtin-group-agent-builder.apiName.updateSupervisorPrompt'
          : 'builtins.builtin-group-agent-builder.apiName.updateAgentPrompt',
      )}
    />
  );
});

UpdateAgentPromptInspector.displayName = 'UpdateAgentPromptInspector';

export default UpdateAgentPromptInspector;
