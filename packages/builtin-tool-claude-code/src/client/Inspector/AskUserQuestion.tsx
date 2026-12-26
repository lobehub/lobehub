'use client';

import type { ClaudeCodePermissionInterventionArgs } from '@lobechat/heterogeneous-agents/claudeCodePermission/shared';
import {
  type AskUserQuestionResultState,
  normalizeAskUserQuestions,
  resolveAskUserAnswers,
  summarizeAskUserAnswers,
} from '@lobechat/shared-tool-ui/ask-user';
import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { AskUserQuestionArgs } from '../../types';

/** Fewer, fully legible headers say more than all of them ellipsized. */
const MAX_HEADERS = 2;

export const AskUserQuestionInspector = memo<
  BuiltinInspectorProps<AskUserQuestionArgs, AskUserQuestionResultState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState, result }) => {
  const { t } = useTranslation(['plugin', 'tool']);
  // A Claude Code permission request rides the same card: say what it asks.
  const permission = (args as Partial<ClaudeCodePermissionInterventionArgs> | undefined)
    ?.claudeCodePermission;
  const label = permission
    ? t(
        permission.kind === 'exitPlan'
          ? 'tool:claudeCode.permission.inspector.plan'
          : 'tool:claudeCode.permission.inspector.permission',
      )
    : t('builtins.claude-code.apiName.askUserQuestion');
  const argsQuestions = normalizeAskUserQuestions(args);
  const questions = argsQuestions.length ? argsQuestions : normalizeAskUserQuestions(partialArgs);

  // Every question's header, so the row still says *what* was asked. The
  // old `header +N` named only the first and turned the rest into a count.
  const answerSummary = permission
    ? undefined
    : summarizeAskUserAnswers(questions, resolveAskUserAnswers(pluginState, result?.content));
  const headers = permission
    ? permission.kind === 'tool'
      ? [permission.displayName ?? permission.toolName]
      : []
    : answerSummary
      ? [answerSummary]
      : questions.map((q) => q.header || q.question).filter((header): header is string => !!header);
  const shown = headers.slice(0, MAX_HEADERS);
  const rest = headers.length - shown.length;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      meta={rest > 0 && `+${rest}`}
      subject={shown.join(', ')}
      title={label}
    />
  );
});

AskUserQuestionInspector.displayName = 'ClaudeCodeAskUserQuestionInspector';
