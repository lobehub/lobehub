'use client';

import { ToolResult, ToolResultCode } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

interface RunCommandParams {
  command?: string;
  description?: string;
  timeout?: number;
}

export const RunCommandStreaming = memo<BuiltinStreamingProps<RunCommandParams>>(({ args }) => {
  const { command } = args || {};

  // Don't render if no command yet
  if (!command) return null;

  return (
    <ToolResult>
      <ToolResultCode animated language={'sh'}>
        {command}
      </ToolResultCode>
    </ToolResult>
  );
});

RunCommandStreaming.displayName = 'RunCommandStreaming';
