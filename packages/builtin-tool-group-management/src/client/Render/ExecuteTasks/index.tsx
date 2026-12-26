'use client';

import {
  TOOL_RESULT_FOLD_MAX_HEIGHT,
  ToolResult,
  ToolResultList,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ExecuteTasksParams } from '../../../types';
import { useMemberAnchors } from '../../MemberProgress';
import { shouldShowGroupResult } from '../../MemberProgress/memberAnchor';
import { MemberTaskRow } from '../../MemberTaskRow';

/**
 * One row per member, with its live status when the server runs the call. A row
 * unfolds to the instruction and to what that member did in its own thread.
 */
const ExecuteTasksRender = memo<BuiltinRenderProps<ExecuteTasksParams, unknown, string>>(
  ({ args, content, pluginState, toolCallId }) => {
    const { t } = useTranslation('tool');
    const tasks = args?.tasks ?? [];
    const resultContent = typeof content === 'string' ? content.trim() : '';
    const anchors = useMemberAnchors(toolCallId);
    const showResult = shouldShowGroupResult(resultContent, anchors, pluginState);

    if (tasks.length === 0 && !showResult) return null;

    return (
      <ToolResult>
        {tasks.length > 0 && (
          <ToolResultList maxHeight={TOOL_RESULT_FOLD_MAX_HEIGHT}>
            {tasks.map((task, index) => (
              <MemberTaskRow anchor={anchors[index]} key={index} task={task} />
            ))}
          </ToolResultList>
        )}
        {showResult && (
          <ToolResultText label={t('agentGroupManagement.executeTasks.results')}>
            {resultContent}
          </ToolResultText>
        )}
      </ToolResult>
    );
  },
);

ExecuteTasksRender.displayName = 'ExecuteTasksRender';

export default ExecuteTasksRender;
