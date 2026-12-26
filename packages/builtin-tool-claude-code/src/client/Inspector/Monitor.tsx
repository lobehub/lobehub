'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import { getCommandFailure } from '@lobechat/shared-tool-ui/run-command';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ClaudeCodeApiName, type MonitorArgs } from '../../types';

const formatTimeout = (ms: number | undefined): string | undefined => {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return undefined;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60) {
    return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
};

/**
 * Dedicated inspector for CC's long-running `Monitor` tool: what it watches,
 * then its timeout. Falls back to `command`, set as code, when the model omits
 * `description`.
 */
export const MonitorInspector = memo<BuiltinInspectorProps<MonitorArgs>>(
  ({ args, partialArgs, isArgumentsStreaming, pluginState, isLoading, result }) => {
    const { t } = useTranslation('plugin');
    const label = t(ClaudeCodeApiName.Monitor as any);

    const source = args ?? partialArgs;
    const description = source?.description?.trim();
    const command = source?.command?.trim();
    const timeoutLabel = formatTimeout(source?.timeout_ms);

    const isShiny = isArgumentsStreaming || isLoading;

    return (
      <InspectorRow
        active={isShiny}
        code={!description}
        meta={timeoutLabel}
        subject={description || command}
        title={label}
        error={
          isShiny
            ? undefined
            : getCommandFailure(
                pluginState as { exitCode?: number; success?: boolean } | undefined,
                result?.error,
              )
        }
      />
    );
  },
);

MonitorInspector.displayName = 'ClaudeCodeMonitorInspector';
