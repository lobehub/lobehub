'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import type { ExecuteTaskParams } from '../../../types';

export const ExecuteTaskStreaming = memo<BuiltinStreamingProps<ExecuteTaskParams>>(({ args }) =>
  args?.instruction ? (
    <ToolResult>
      <ToolResultText animated follow>
        {args.instruction}
      </ToolResultText>
    </ToolResult>
  ) : null,
);

ExecuteTaskStreaming.displayName = 'ExecuteTaskStreaming';

export default ExecuteTaskStreaming;
