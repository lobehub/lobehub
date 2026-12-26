'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import type { CallSubAgentParams } from '../../../types';

export const CallSubAgentStreaming = memo<BuiltinStreamingProps<CallSubAgentParams>>(({ args }) =>
  args?.instruction ? (
    <ToolResult>
      <ToolResultText animated follow>
        {args.instruction}
      </ToolResultText>
    </ToolResult>
  ) : null,
);

CallSubAgentStreaming.displayName = 'CallSubAgentStreaming';

export default CallSubAgentStreaming;
