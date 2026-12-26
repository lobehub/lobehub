'use client';

import { InspectorRow, TodoInspectorSummary } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UpdateTodosParams, UpdateTodosState } from '../../../types';
import {
  computeTodoSummary,
  normalizeTodoItems,
  TODO_SUMMARY_LABEL_KEYS,
} from '../../components/todoSummary';

export const UpdateTodosInspector = memo<
  BuiltinInspectorProps<UpdateTodosParams, UpdateTodosState>
>(({ isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  // The full todo list only exists after execution (pluginState.todos);
  // while arguments stream in we just show the tool name.
  const summary = useMemo(
    () => computeTodoSummary(normalizeTodoItems(pluginState?.todos)),
    [pluginState?.todos],
  );

  if (summary.total === 0)
    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        title={t('builtins.lobe-agent.apiName.updateTodos')}
      />
    );

  return (
    <TodoInspectorSummary
      label={t(TODO_SUMMARY_LABEL_KEYS[summary.state])}
      shiny={isArgumentsStreaming || isLoading}
      summary={summary}
    />
  );
});

UpdateTodosInspector.displayName = 'UpdateTodosInspector';

export default UpdateTodosInspector;
