'use client';

import { ToolResult, ToolResultCode, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Skeleton } from '@lobehub/ui';
import path from 'path-browserify-esm';
import { memo } from 'react';

interface WriteArgs {
  content?: string;
  file_path?: string;
}

const Write = memo<BuiltinRenderProps<WriteArgs>>(({ args }) => {
  if (!args) return <Skeleton.Text rows={4} />;

  const filePath = args.file_path || '';
  const ext = filePath ? path.extname(filePath).slice(1).toLowerCase() : '';

  if (!args.content) return null;

  return (
    <ToolResult>
      {ext === 'md' || ext === 'mdx' ? (
        <ToolResultText>{args.content}</ToolResultText>
      ) : (
        <ToolResultCode language={ext || undefined}>{args.content}</ToolResultCode>
      )}
    </ToolResult>
  );
});

Write.displayName = 'ClaudeCodeWrite';

export default Write;
