'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ToolResult, ToolResultList, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import TaskPriorityTag from '@/features/AgentTasks/features/TaskPriorityTag';

import { resolveTaskOpenTarget } from '../../../taskRef';
import type { CreateTaskParams, CreateTaskState } from '../../../types';
import { TaskRow } from '../shared';

export const CreateTaskRender = memo<BuiltinRenderProps<CreateTaskParams, CreateTaskState>>(
  ({ args, pluginState }) => {
    // Auto-expanding the freshly created task's detail portal is driven by the
    // executor's `onAfterCall` hook (gateway `tool_end`), not a render effect —
    // see `client/executor`. The row itself only handles the manual toggle.
    const identifier = pluginState?.identifier;
    const name = pluginState?.name ?? args?.name;
    if (!name && !identifier) return null;

    const priority = pluginState?.priority;
    const text = pluginState?.description || args?.instruction;

    return (
      <ToolResult>
        <ToolResultList>
          <TaskRow
            identifier={identifier}
            name={name}
            status={pluginState?.status}
            target={resolveTaskOpenTarget(pluginState)}
            tags={
              !!priority && (
                <TaskPriorityTag disableDropdown priority={priority} size={ICON_SIZE.xs} />
              )
            }
          />
        </ToolResultList>
        {text && <ToolResultText>{text}</ToolResultText>}
      </ToolResult>
    );
  },
);

CreateTaskRender.displayName = 'CreateTaskRender';

export default CreateTaskRender;
