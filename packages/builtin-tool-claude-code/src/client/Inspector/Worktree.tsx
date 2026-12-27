'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { EnterWorktreeArgs, ExitWorktreeArgs } from '../../types';

type InspectorPhase = 'completed' | 'failed' | 'idle' | 'loading';

const CREATE_LABEL_KEYS = {
  completed: 'builtins.lobe-claude-code.worktree.create.completed',
  failed: 'builtins.lobe-claude-code.worktree.create.failed',
  idle: 'builtins.lobe-claude-code.worktree.create.idle',
  loading: 'builtins.lobe-claude-code.worktree.create.loading',
} as const;

const ENTER_LABEL_KEYS = {
  completed: 'builtins.lobe-claude-code.worktree.enter.completed',
  failed: 'builtins.lobe-claude-code.worktree.enter.failed',
  idle: 'builtins.lobe-claude-code.worktree.enter.idle',
  loading: 'builtins.lobe-claude-code.worktree.enter.loading',
} as const;

const EXIT_LABEL_KEYS = {
  completed: 'builtins.lobe-claude-code.worktree.exit.completed',
  failed: 'builtins.lobe-claude-code.worktree.exit.failed',
  idle: 'builtins.lobe-claude-code.worktree.exit.idle',
  loading: 'builtins.lobe-claude-code.worktree.exit.loading',
} as const;

const REMOVE_LABEL_KEYS = {
  completed: 'builtins.lobe-claude-code.worktree.remove.completed',
  failed: 'builtins.lobe-claude-code.worktree.remove.failed',
  idle: 'builtins.lobe-claude-code.worktree.remove.idle',
  loading: 'builtins.lobe-claude-code.worktree.remove.loading',
} as const;

const resolvePhase = (
  isArgumentsStreaming: boolean | undefined,
  isLoading: boolean | undefined,
  hasError: boolean,
  hasResult: boolean,
): InspectorPhase => {
  if (isArgumentsStreaming || isLoading) return 'loading';
  if (hasError) return 'failed';
  if (hasResult) return 'completed';
  return 'idle';
};

export const EnterWorktreeInspector = memo<BuiltinInspectorProps<EnterWorktreeArgs>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, result }) => {
    const { t } = useTranslation('plugin');
    const name = args?.name?.trim() || partialArgs?.name?.trim();
    const path = args?.path?.trim() || partialArgs?.path?.trim();
    const target = name || path;
    const phase = resolvePhase(
      isArgumentsStreaming,
      isLoading,
      Boolean(result?.error),
      Boolean(result),
    );
    const label = t((path ? ENTER_LABEL_KEYS : CREATE_LABEL_KEYS)[phase]);

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        code={true}
        subject={target}
        title={label}
      />
    );
  },
);

EnterWorktreeInspector.displayName = 'ClaudeCodeEnterWorktreeInspector';

export const ExitWorktreeInspector = memo<BuiltinInspectorProps<ExitWorktreeArgs>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, result }) => {
    const { t } = useTranslation('plugin');
    const action = args?.action || partialArgs?.action;
    const discardChanges = args?.discard_changes ?? partialArgs?.discard_changes;
    const phase = resolvePhase(
      isArgumentsStreaming,
      isLoading,
      Boolean(result?.error),
      Boolean(result),
    );
    const label = t((action === 'remove' ? REMOVE_LABEL_KEYS : EXIT_LABEL_KEYS)[phase]);

    return (
      <InspectorRow
        active={isArgumentsStreaming || isLoading}
        title={label}
        meta={
          action === 'remove' &&
          discardChanges &&
          t('builtins.lobe-claude-code.worktree.discardChanges')
        }
      />
    );
  },
);

ExitWorktreeInspector.displayName = 'ClaudeCodeExitWorktreeInspector';
