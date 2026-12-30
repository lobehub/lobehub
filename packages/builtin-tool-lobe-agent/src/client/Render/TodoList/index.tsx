'use client';

import { ToolResult, ToolResultSteps } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { TodoItem, TodoList as TodoListType } from '../../../types';
import { normalizeTodoItems } from '../../components/todoSummary';

export interface TodoListRenderState {
  todos?: TodoListType;
}

interface TodoListUIProps {
  items: TodoItem[];
}

/** Read-only plan. The current step and the count are in the title row. */
const TodoListUI = memo<TodoListUIProps>(({ items }) => {
  if (items.length === 0) return null;

  return (
    <ToolResult>
      <ToolResultSteps items={items} />
    </ToolResult>
  );
});

TodoListUI.displayName = 'TodoListUI';

const TodoListRender = memo<BuiltinRenderProps<unknown, TodoListRenderState>>(({ pluginState }) => (
  <TodoListUI items={normalizeTodoItems(pluginState?.todos)} />
));

TodoListRender.displayName = 'TodoListRender';

export default TodoListRender;
export { TodoListUI };
