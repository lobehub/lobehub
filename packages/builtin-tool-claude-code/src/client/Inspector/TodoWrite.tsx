'use client';

import { InspectorRow, TodoInspectorSummary } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { type TodoWriteArgs } from '../../types';
import { computeTodoSummary, TODO_SUMMARY_LABEL_KEYS } from '../todoSummary';

export const TodoWriteInspector = memo<BuiltinInspectorProps<TodoWriteArgs>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');

    const summary = useMemo(() => computeTodoSummary(args || partialArgs), [args, partialArgs]);
    const label = t(TODO_SUMMARY_LABEL_KEYS[summary.state]);

    if (isArgumentsStreaming && summary.total === 0) return <InspectorRow active title={label} />;

    return (
      <TodoInspectorSummary
        label={label}
        shiny={isArgumentsStreaming || isLoading}
        summary={summary}
      />
    );
  },
);

TodoWriteInspector.displayName = 'ClaudeCodeTodoWriteInspector';
