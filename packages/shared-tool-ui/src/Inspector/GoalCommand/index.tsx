'use client';

import type { RunCommandState } from '@lobechat/tool-runtime';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { InspectorRow } from '../../components/InspectorRow';
import { type GoalCommand, isGoalCommandFailed } from '../../utils/goalCommand';

export interface GoalCommandInspectorProps extends BuiltinInspectorProps<
  { command?: string },
  RunCommandState
> {
  goalCommand: GoalCommand;
}

/**
 * A CLI agent's `lh goal create` / `lh goal plan` step, read as the goal step it
 * is rather than a raw shell command: while it runs the user sees the goal being
 * created, then planned, and the settled row keeps the goal's title.
 */
export const GoalCommandInspector = memo<GoalCommandInspectorProps>(
  ({ goalCommand, isArgumentsStreaming, isLoading, pluginState, result }) => {
    const { t } = useTranslation('plugin');

    const active = !!(isArgumentsStreaming || isLoading);
    const failed = !active && isGoalCommandFailed({ error: result?.error, state: pluginState });
    const status = active ? 'loading' : failed ? 'failed' : 'completed';

    return (
      <InspectorRow
        active={active}
        error={failed && !result?.error}
        subject={goalCommand.kind === 'create' ? goalCommand.title : undefined}
        title={t(`builtins.goalCommand.${goalCommand.kind}.${status}` as any)}
      />
    );
  },
);

GoalCommandInspector.displayName = 'GoalCommandInspector';
