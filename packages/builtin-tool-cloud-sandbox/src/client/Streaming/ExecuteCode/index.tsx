'use client';

import { ToolResult, ToolResultCode } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

interface ExecuteCodeParams {
  code?: string;
  description?: string;
  language?: 'javascript' | 'python' | 'typescript';
}

export const ExecuteCodeStreaming = memo<BuiltinStreamingProps<ExecuteCodeParams>>(({ args }) => {
  const { code, language = 'python' } = args || {};

  // Don't render if no code yet
  if (!code) return null;

  return (
    <ToolResult>
      <ToolResultCode animated language={language}>
        {code}
      </ToolResultCode>
    </ToolResult>
  );
});

ExecuteCodeStreaming.displayName = 'ExecuteCodeStreaming';
