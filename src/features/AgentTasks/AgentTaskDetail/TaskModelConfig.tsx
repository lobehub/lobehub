import { Flexbox, type SelectProps, Text } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { memo, useCallback } from 'react';

import { ModelIcon } from '@/components/LobeIcons';
import { ICON_SIZE } from '@/const/iconSize';
import ModelSelect from '@/features/ModelSelect';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';
import { useTaskStore } from '@/store/task';
import { taskDetailSelectors } from '@/store/task/selectors';

import AssigneeConfigPlaceholder from './AssigneeConfigPlaceholder';
import { HeterogeneousTaskConfig } from './HeterogeneousTaskConfig';
import { taskDetailLayoutStyles as styles } from './taskDetailLayoutStyles';
import { useAssigneeConfigResolving } from './useActiveTaskDetail';

const SELECT_STYLE = { maxWidth: '100%', minWidth: 0, paddingInline: 8 };

const renderPropertyLabel: SelectProps['labelRender'] = (option) => {
  const { id, title } = option as { id?: string; title?: string };
  if (!id) return option.label;

  return (
    <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
      <ModelIcon model={id} size={ICON_SIZE.md} />
      <Text ellipsis weight={500}>
        {title || id}
      </Text>
    </Flexbox>
  );
};

const TaskModelConfig = memo(() => {
  const { allowed: canEditTask } = usePermission('create_content');
  const taskId = useTaskStore(taskDetailSelectors.activeTaskId);
  const taskModel = useTaskStore(taskDetailSelectors.activeTaskModel);
  const taskProvider = useTaskStore(taskDetailSelectors.activeTaskProvider);
  const assigneeAgentId = useTaskStore(taskDetailSelectors.activeTaskAgentId);
  const updateTaskModelConfig = useTaskStore((s) => s.updateTaskModelConfig);

  // Fall back to the *assignee* agent's model, not whatever agent is active in
  // the surrounding chat (e.g. a Portal opened from an orchestrator). The detail
  // surface front-loads the assignee config (see `useActiveTaskDetail`) and this
  // control waits for it below, so it resolves correctly. Only an unassigned
  // task falls back to the active agent.
  const isAssigneeConfigResolving = useAssigneeConfigResolving(assigneeAgentId);
  const agentModel = useAgentStore((s) =>
    assigneeAgentId
      ? agentByIdSelectors.getAgentModelById(assigneeAgentId)(s)
      : agentSelectors.currentAgentModel(s),
  );
  const agentProvider = useAgentStore((s) =>
    assigneeAgentId
      ? agentByIdSelectors.getAgentModelProviderById(assigneeAgentId)(s)
      : agentSelectors.currentAgentModelProvider(s),
  );
  const heterogeneousProvider = useAgentStore(
    (s) => agentByIdSelectors.getAgencyConfigById(assigneeAgentId ?? '')(s)?.heterogeneousProvider,
    isEqual,
  );

  const runtimeConfig = useTaskStore(
    taskDetailSelectors.activeTaskRuntimeConfig(heterogeneousProvider),
    isEqual,
  );

  const model = taskModel || agentModel || '';
  const provider = taskProvider || agentProvider || '';

  const handleChange = useCallback(
    async (params: { model: string; provider: string }) => {
      if (!canEditTask) return;
      if (!taskId) return;
      await updateTaskModelConfig(taskId, params);
    },
    [canEditTask, taskId, updateTaskModelConfig],
  );

  // Until the assignee config lands, the picker would show the fallback model
  // and the runtime check could not see a heterogeneous assignee.
  if (isAssigneeConfigResolving) return <AssigneeConfigPlaceholder />;

  // External runtimes previously hid this picker because ordinary provider models
  // do not describe their execution. Expose their runtime-aware configuration instead.
  if (runtimeConfig) {
    return (
      <div className={styles.propertyControl}>
        <HeterogeneousTaskConfig fields={runtimeConfig} source={'task'} />
      </div>
    );
  }

  return (
    <div className={styles.propertyControl}>
      <ModelSelect
        initialWidth
        disabled={!canEditTask}
        labelRender={renderPropertyLabel}
        popupWidth={400}
        style={SELECT_STYLE}
        value={{ model, provider }}
        variant={'borderless'}
        onChange={handleChange}
      />
    </div>
  );
});

export default TaskModelConfig;
