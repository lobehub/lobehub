'use client';

import {
  ToolResult,
  ToolResultSteps,
  type ToolResultStepStatus,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { ClaudeCodeTodoItem, TodoWriteArgs } from '../../../types';

const STEP_STATUS: Record<ClaudeCodeTodoItem['status'], ToolResultStepStatus> = {
  completed: 'completed',
  in_progress: 'processing',
  pending: 'todo',
};

const TodoWrite = memo<BuiltinRenderProps<TodoWriteArgs>>(({ args }) => {
  const todos = args?.todos;

  if (!todos || todos.length === 0) return null;

  return (
    <ToolResult>
      <ToolResultSteps
        items={todos.map(({ activeForm, content, status }) => ({
          status: STEP_STATUS[status] ?? 'todo',
          text: status === 'in_progress' ? activeForm || content : content,
        }))}
      />
    </ToolResult>
  );
});

TodoWrite.displayName = 'ClaudeCodeTodoWrite';

export default TodoWrite;
