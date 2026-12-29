'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CreateTasksParams, CreateTasksState } from '../../../types';

export const CreateTasksInspector = memo<
  BuiltinInspectorProps<CreateTasksParams, CreateTasksState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const tasks = args?.tasks || partialArgs?.tasks || [];
  const results = pluginState?.results || [];
  const count = results.length || tasks.length;
  const previewName = tasks[0]?.name || results[0]?.name;
  const remaining = count - 1;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={previewName || (count > 0 && t('builtins.lobe-task.createTasks.count', { count }))}
      title={t('builtins.lobe-task.apiName.createTasks')}
      meta={
        !!previewName &&
        remaining > 0 &&
        t('builtins.lobe-task.createTasks.more', { count: remaining })
      }
    />
  );
});

CreateTasksInspector.displayName = 'CreateTasksInspector';

export default CreateTasksInspector;
