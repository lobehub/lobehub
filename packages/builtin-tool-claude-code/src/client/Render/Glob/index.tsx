'use client';

import { ToolResult, ToolResultOutput } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

interface GlobArgs {
  path?: string;
  pattern?: string;
}

const Glob = memo<BuiltinRenderProps<GlobArgs>>(({ content }) => {
  if (!content) return null;

  return (
    <ToolResult>
      <ToolResultOutput>{content}</ToolResultOutput>
    </ToolResult>
  );
});

Glob.displayName = 'ClaudeCodeGlob';

export default Glob;
