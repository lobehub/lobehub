'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import {
  ToolResult,
  ToolResultFields,
  ToolResultList,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Flexbox, Tag } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import TaskPriorityTag from '@/features/AgentTasks/features/TaskPriorityTag';

import { resolveTaskOpenTarget } from '../../../taskRef';
import type { EditTaskParams, EditTaskState } from '../../../types';
import { AssigneeInline, MemberAssigneeInline, TaskRow } from '../shared';

const TaskNumbers = memo<{ identifiers?: string[] }>(({ identifiers = [] }) => (
  <Flexbox horizontal gap={4} wrap={'wrap'}>
    {identifiers.map((identifier) => (
      <Tag key={identifier}>{identifier}</Tag>
    ))}
  </Flexbox>
));

TaskNumbers.displayName = 'TaskNumbers';

/** The task, then what the call set. Fields it left alone do not show. */
export const EditTaskRender = memo<BuiltinRenderProps<EditTaskParams, EditTaskState>>(
  ({ args, pluginState }) => {
    const { t } = useTranslation('plugin');
    const params = args ?? ({} as Partial<EditTaskParams>);
    const { assigneeAgentId, assigneeUserId } = params;
    const hasAssignee = assigneeAgentId !== undefined || assigneeUserId !== undefined;

    return (
      <ToolResult>
        <ToolResultList>
          <TaskRow
            identifier={pluginState?.identifier ?? params.identifier}
            name={params.name}
            target={resolveTaskOpenTarget(pluginState, params)}
          />
        </ToolResultList>
        <ToolResultFields
          items={[
            {
              label: t('builtins.lobe-task.field.priority'),
              value: params.priority !== undefined && (
                <TaskPriorityTag disableDropdown priority={params.priority} size={ICON_SIZE.xs} />
              ),
            },
            {
              label: t('builtins.lobe-task.field.assignee'),
              value:
                hasAssignee &&
                (assigneeAgentId || assigneeUserId ? (
                  <Flexbox horizontal gap={12} wrap={'wrap'}>
                    {assigneeAgentId && <AssigneeInline agentId={assigneeAgentId} />}
                    {assigneeUserId && <MemberAssigneeInline userId={assigneeUserId} />}
                  </Flexbox>
                ) : (
                  t('builtins.lobe-task.field.unassigned')
                )),
            },
            {
              label: t('builtins.lobe-task.field.parentTask'),
              value:
                params.parentIdentifier === null
                  ? t('builtins.lobe-task.field.topLevel')
                  : params.parentIdentifier,
            },
            {
              label: t('builtins.lobe-task.field.blocksOn'),
              value: !!params.addDependencies?.length && (
                <TaskNumbers identifiers={params.addDependencies} />
              ),
            },
            {
              label: t('builtins.lobe-task.field.unblocks'),
              value: !!params.removeDependencies?.length && (
                <TaskNumbers identifiers={params.removeDependencies} />
              ),
            },
          ]}
        />
        {params.description && (
          <ToolResultText label={t('builtins.lobe-task.field.description')}>
            {params.description}
          </ToolResultText>
        )}
        {params.instruction && (
          <ToolResultText label={t('builtins.lobe-task.field.instruction')}>
            {params.instruction}
          </ToolResultText>
        )}
      </ToolResult>
    );
  },
);

EditTaskRender.displayName = 'EditTaskRender';

export default EditTaskRender;
