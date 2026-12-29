'use client';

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

import type { AskUserQuestionArgs } from '../../../types';

export const AskUserQuestionInspector = memo<
  BuiltinInspectorProps<AskUserQuestionArgs, AskUserQuestionResultState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState, result }) => {
  const { t } = useTranslation('plugin');
  const label = t('builtins.builtin-user-interaction.apiName.askUserQuestion');
  const argsQuestions = normalizeAskUserQuestions(args);
  const questions = argsQuestions.length ? argsQuestions : normalizeAskUserQuestions(partialArgs);
  const firstQuestion = questions[0];
  const firstSummary = firstQuestion?.header || firstQuestion?.question;
  const answerSummary = summarizeAskUserAnswers(
    questions,
    resolveAskUserAnswers(pluginState, result?.content),
  );
  const questionSummary =
    questions.length > 1 && firstSummary
      ? `${firstSummary} +${questions.length - 1}`
      : firstSummary;
  const summary = answerSummary ?? questionSummary;

  return (
    <InspectorRow active={isArgumentsStreaming || isLoading} subject={summary} title={label} />
  );
});

AskUserQuestionInspector.displayName = 'AskUserQuestionInspector';

export default AskUserQuestionInspector;
