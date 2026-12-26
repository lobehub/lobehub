'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ClaudeCodeApiName, type TaskOutputArgs } from '../../types';

/**
 * CC's tool for reading output from a background task. The only user-relevant
 * arg is `task_id` — `block`/`timeout` are plumbing and live in the expanded
 * args view.
 */
export const TaskOutputInspector = memo<BuiltinInspectorProps<TaskOutputArgs>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
    const { t } = useTranslation('plugin');
    const label = t(ClaudeCodeApiName.TaskOutput as any);
    const taskId = (args?.task_id ?? partialArgs?.task_id)?.trim();

    const isShiny = isArgumentsStreaming || isLoading;

    return <InspectorRow active={isShiny} code={true} subject={taskId} title={label} />;
  },
);

TaskOutputInspector.displayName = 'ClaudeCodeTaskOutputInspector';
