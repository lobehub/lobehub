'use client';

import {
  TOOL_RESULT_FOLD_MAX_HEIGHT,
  ToolResult,
  ToolResultList,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import type { ExecuteTasksParams } from '../../../types';
import { useMemberAnchors } from '../../MemberProgress';
import { MemberTaskRow } from '../../MemberTaskRow';

export const ExecuteTasksStreaming = memo<BuiltinStreamingProps<ExecuteTasksParams>>(
  ({ args, toolCallId }) => {
    // Once the server parks on the call, each member's live status rides on its anchor.
    const anchors = useMemberAnchors(toolCallId);
    const tasks = args?.tasks;

    if (!tasks?.length) return null;

    return (
      <ToolResult>
        <ToolResultList maxHeight={TOOL_RESULT_FOLD_MAX_HEIGHT}>
          {tasks.map((task, index) => (
            <MemberTaskRow animated anchor={anchors[index]} key={index} task={task} />
          ))}
        </ToolResultList>
      </ToolResult>
    );
  },
);

ExecuteTasksStreaming.displayName = 'ExecuteTasksStreaming';

export default ExecuteTasksStreaming;
