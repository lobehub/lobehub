'use client';

import {
  ToolResult,
  ToolResultSteps,
  type ToolResultStepStatus,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { TaskUpdateArgs } from '../../../types';

interface TaskPluginState {
  todos?: {
    items?: { id?: string; status: ToolResultStepStatus; text: string }[];
    updatedAt?: string;
  };
}

/**
 * Panel render for CC 2.1.143+ task tools (TaskCreate / TaskUpdate / TaskList).
 *
 * Reads the **adapter-synthesized** `pluginState.todos.items` snapshot — the
 * same source consumed by `selectTodosFromMessages`. Each per-call args
 * carries only a delta, so the panel can't be built from args alone; the
 * accumulator's snapshot is the source of truth. What this call changed is in
 * the title row.
 *
 * Returns `null` when the snapshot is absent or empty (typical for a fresh
 * TaskList before any creates, or a TaskUpdate that failed).
 */
const Task = memo<BuiltinRenderProps<TaskUpdateArgs | undefined, TaskPluginState>>(
  ({ pluginState }) => {
    const items = pluginState?.todos?.items;

    if (!items || items.length === 0) return null;

    return (
      <ToolResult>
        <ToolResultSteps items={items} />
      </ToolResult>
    );
  },
);

Task.displayName = 'ClaudeCodeTask';

export default Task;
