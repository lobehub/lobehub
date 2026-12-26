'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { RunTasksParams, RunTasksState } from '../../../types';

export const RunTasksInspector = memo<BuiltinInspectorProps<RunTasksParams, RunTasksState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    const identifiers = args?.identifiers || partialArgs?.identifiers || [];
    const results = pluginState?.results || [];
    const count = results.length || identifiers.length;
    const previewId = identifiers[0] || results[0]?.identifier;
    const remaining = count - 1;
    const failed = pluginState?.failed ?? 0;

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        error={failed > 0 && t('builtins.lobe-task.runTasks.failedCount', { count: failed })}
        meta={remaining > 0 && t('builtins.lobe-task.runTasks.more', { count: remaining })}
        subject={previewId}
        title={t('builtins.lobe-task.apiName.runTasks')}
      />
    );
  },
);

RunTasksInspector.displayName = 'RunTasksInspector';

export default RunTasksInspector;
