'use client';

import { priorityLabel } from '@lobechat/prompts';
import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AssigneeAvatar from '@/features/AgentTasks/features/AssigneeAvatar';
import AssigneeUserAvatar from '@/features/AgentTasks/features/AssigneeUserAvatar';
import { useAgentDisplayMeta } from '@/features/AgentTasks/shared/useAgentDisplayMeta';
import { useUserDisplayMeta } from '@/features/AgentTasks/shared/useUserDisplayMeta';

import type { EditTaskParams, EditTaskState } from '../../../types';

const styles = stylex.create({
  change: { display: 'inline-flex', gap: '4px', alignItems: 'center' },
  value: {
    display: 'inline-flex',
    gap: '4px',
    alignItems: 'center',
    color: cssVar.colorTextSecondary,
  },
});

const AgentFigure = memo<{ agentId: string }>(({ agentId }) => {
  const { t } = useTranslation('chat');
  const agentMeta = useAgentDisplayMeta(agentId, { fallbackToDefault: false });

  return (
    <span {...stylex.props(styles.value)}>
      <AssigneeAvatar agentId={agentId} fallbackToDefault={false} size={14} />
      <span>{agentMeta?.title || t('untitledAgent')}</span>
    </span>
  );
});

AgentFigure.displayName = 'EditTaskAgentFigure';

const MemberFigure = memo<{ userId: string }>(({ userId }) => {
  const meta = useUserDisplayMeta(userId);

  return (
    <span {...stylex.props(styles.value)}>
      <AssigneeUserAvatar size={14} userId={userId} />
      <span>{meta?.title || userId}</span>
    </span>
  );
});

MemberFigure.displayName = 'EditTaskMemberFigure';

/** One changed field: what it is, then what it was set to. */
const Change = ({ children, label }: { children?: ReactNode; label: ReactNode }) => (
  <span {...stylex.props(styles.change)}>
    <span>{label}</span>
    {children !== undefined && <span {...stylex.props(styles.value)}>{children}</span>}
  </span>
);

export const EditTaskInspector = memo<BuiltinInspectorProps<EditTaskParams, EditTaskState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    const params = args || partialArgs || ({} as Partial<EditTaskParams>);
    const changes: ReactNode[] = [];

    if (params.assigneeAgentId || params.assigneeUserId) {
      // Executing agent and human owner are independent sides that can change
      // (and be set) together, so both are named when both are set.
      changes.push(
        <Change key="assignee" label={t('builtins.lobe-task.edit.assign')}>
          {params.assigneeAgentId && <AgentFigure agentId={params.assigneeAgentId} />}
          {params.assigneeUserId && <MemberFigure userId={params.assigneeUserId} />}
        </Change>,
      );
    } else if (params.assigneeAgentId !== undefined || params.assigneeUserId !== undefined) {
      changes.push(<Change key="assignee" label={t('builtins.lobe-task.edit.unassign')} />);
    }
    if (params.name !== undefined) {
      changes.push(
        <Change key="name" label={t('builtins.lobe-task.edit.rename')}>
          {params.name}
        </Change>,
      );
    }
    if (params.priority !== undefined) {
      changes.push(
        <Change key="priority" label={t('builtins.lobe-task.edit.priority')}>
          {priorityLabel(params.priority)}
        </Change>,
      );
    }
    if (params.instruction !== undefined) {
      changes.push(<Change key="instruction" label={t('builtins.lobe-task.edit.instruction')} />);
    }
    if (params.description !== undefined) {
      changes.push(<Change key="description" label={t('builtins.lobe-task.edit.description')} />);
    }
    if (params.parentIdentifier === null) {
      changes.push(<Change key="parent" label={t('builtins.lobe-task.edit.parentClear')} />);
    } else if (params.parentIdentifier !== undefined) {
      changes.push(
        <Change key="parent" label={t('builtins.lobe-task.edit.parent')}>
          {params.parentIdentifier}
        </Change>,
      );
    }
    if (params.addDependencies?.length) {
      changes.push(
        <Change key="addDeps" label={t('builtins.lobe-task.edit.blocksOn')}>
          {params.addDependencies.join(', ')}
        </Change>,
      );
    }
    if (params.removeDependencies?.length) {
      changes.push(
        <Change key="removeDeps" label={t('builtins.lobe-task.edit.unblocks')}>
          {params.removeDependencies.join(', ')}
        </Change>,
      );
    }

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        meta={changes}
        subject={pluginState?.identifier ?? params.identifier}
        title={t('builtins.lobe-task.apiName.editTask')}
      />
    );
  },
);

EditTaskInspector.displayName = 'EditTaskInspector';

export default EditTaskInspector;
