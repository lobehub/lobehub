'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { AgentGroupMember, BuiltinInspectorProps } from '@lobechat/types';
import { safeParsePartialJSON } from '@lobechat/utils';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupSelectors } from '@/store/agentGroup/selectors';

import type { ExecuteTasksParams, TaskItem } from '../../../types';

export const ExecuteAgentTasksInspector = memo<BuiltinInspectorProps<ExecuteTasksParams>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');

    // Handle case where LLM returns tasks as stringified JSON instead of array
    const tasks = useMemo(() => {
      const rawTasks = args?.tasks || partialArgs?.tasks;
      if (!rawTasks) return [];
      if (typeof rawTasks === 'string') {
        return safeParsePartialJSON<TaskItem[]>(rawTasks) || [];
      }
      return rawTasks;
    }, [args?.tasks, partialArgs?.tasks]);

    const agentIds = useMemo(() => {
      return tasks?.map((task) => task?.agentId)?.filter(Boolean);
    }, [tasks]);

    // Get active group ID and agents from store
    const activeGroupId = useAgentGroupStore(agentGroupSelectors.activeGroupId);
    const groupAgents = useAgentGroupStore((s) =>
      activeGroupId ? agentGroupSelectors.getGroupAgents(activeGroupId)(s) : [],
    );

    // Get agent details for the task targets
    const agents = useMemo(() => {
      if (!agentIds.length || !groupAgents.length) return [];
      return agentIds
        .map((id) => groupAgents.find((agent) => agent.id === id))
        .filter((agent): agent is AgentGroupMember => !!agent);
    }, [agentIds, groupAgents]);

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        title={t('builtins.builtin-group-management.inspector.executeAgentTasks.title')}
        subject={agents
          .map((agent) => agent.title)
          .filter(Boolean)
          .join(', ')}
      />
    );
  },
);
