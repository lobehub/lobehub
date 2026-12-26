'use client';

import { ToolResult, ToolResultOutput } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

interface GrepArgs {
  glob?: string;
  output_mode?: 'files_with_matches' | 'content' | 'count';
  path?: string;
  pattern?: string;
  type?: string;
}

const Grep = memo<BuiltinRenderProps<GrepArgs>>(({ content }) => {
  if (!content) return null;

  return (
    <ToolResult>
      <ToolResultOutput>{content}</ToolResultOutput>
    </ToolResult>
  );
});

Grep.displayName = 'ClaudeCodeGrep';

export default Grep;
