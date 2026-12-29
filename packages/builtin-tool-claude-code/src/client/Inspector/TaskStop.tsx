'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ClaudeCodeApiName, type TaskStopArgs } from '../../types';

/**
 * CC's tool for terminating a background task. Falls back to the legacy
 * `shell_id` field when `task_id` is absent — older CC builds emitted that.
 */
export const TaskStopInspector = memo<BuiltinInspectorProps<TaskStopArgs>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');
    const label = t(ClaudeCodeApiName.TaskStop as any);
    const source = args ?? partialArgs;
    const taskId = (source?.task_id ?? source?.shell_id)?.trim();

    const isShiny = isArgumentsStreaming || isLoading;

    return <InspectorRow active={isShiny} code={true} subject={taskId} title={label} />;
  },
);

TaskStopInspector.displayName = 'ClaudeCodeTaskStopInspector';
