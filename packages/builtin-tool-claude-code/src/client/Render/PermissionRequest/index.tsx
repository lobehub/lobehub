'use client';

import {
  CLAUDE_CODE_PERMISSION_NOTE_KEY,
  type ClaudeCodePermissionInterventionArgs,
  type ClaudeCodePermissionOptionId,
} from '@lobechat/heterogeneous-agents/claudeCodePermission/shared';
import {
  type AskUserQuestionResultState,
  resolveAskUserAnswers,
} from '@lobechat/shared-tool-ui/ask-user';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Flexbox, Icon, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Check, CircleSlash, ClipboardList, X } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import PlanView from './PlanView';

const styles = stylex.create({
  resultRow: { fontSize: '13px' },
});

const DENIALS = new Set<ClaudeCodePermissionOptionId>(['deny', 'keep_planning']);

/**
 * A Claude Code permission request after it was answered: what the user chose
 * (and the note sent with a denial), or that the run stopped first. The plan
 * stays readable above the answer, whichever it was.
 */
const PermissionRequestResult = memo<
  BuiltinRenderProps<ClaudeCodePermissionInterventionArgs, AskUserQuestionResultState, string>
>(({ args, content, pluginState }) => {
  const { t } = useTranslation('tool');
  const detail = args.claudeCodePermission;
  const answers = resolveAskUserAnswers(pluginState, content);
  const option = Object.entries(answers ?? {})
    .filter(([key]) => key !== CLAUDE_CODE_PERMISSION_NOTE_KEY)
    .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
    .find((value): value is ClaudeCodePermissionOptionId =>
      detail.options.includes(value as ClaudeCodePermissionOptionId),
    );
  const note = answers?.[CLAUDE_CODE_PERMISSION_NOTE_KEY];

  return (
    <Flexbox gap={8}>
      {detail.kind === 'exitPlan' && detail.plan && <PlanView plan={detail.plan} />}
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.resultRow).className}
        gap={8}
      >
        <Icon
          icon={
            !option
              ? CircleSlash
              : DENIALS.has(option)
                ? X
                : detail.kind === 'exitPlan'
                  ? ClipboardList
                  : Check
          }
        />
        <Text fontSize={13}>
          {t(`claudeCode.permission.result.${option ?? 'cancelled'}`)}
          {detail.kind === 'tool' ? ` · ${detail.displayName ?? detail.toolName}` : ''}
        </Text>
      </Flexbox>
      {typeof note === 'string' && note && (
        <Text fontSize={12} type={'secondary'}>
          {t('claudeCode.permission.result.note', { note })}
        </Text>
      )}
    </Flexbox>
  );
});

PermissionRequestResult.displayName = 'CCPermissionRequestResult';

export default PermissionRequestResult;
