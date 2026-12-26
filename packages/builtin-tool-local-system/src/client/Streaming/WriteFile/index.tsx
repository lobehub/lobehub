'use client';

import type { WriteLocalFileParams } from '@lobechat/electron-client-ipc';
import { ToolResult, ToolResultCode, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import path from 'path-browserify-esm';
import { memo } from 'react';

type WriteFileArgs = WriteLocalFileParams & {
  file_path?: string;
  filePath?: string;
};

export const WriteFileStreaming = memo<BuiltinStreamingProps<WriteFileArgs>>(({ args }) => {
  const content = args?.content;
  const filePath = args?.path || args?.filePath || args?.file_path;

  // Don't render if no content yet
  if (!content) return null;

  const ext = path
    .extname(filePath || '')
    .slice(1)
    .toLowerCase();

  return (
    <ToolResult>
      {ext === 'md' || ext === 'mdx' ? (
        <ToolResultText animated maxHeight={false}>
          {content}
        </ToolResultText>
      ) : (
        <ToolResultCode animated language={ext || undefined} maxHeight={false}>
          {content}
        </ToolResultCode>
      )}
    </ToolResult>
  );
});

WriteFileStreaming.displayName = 'WriteFileStreaming';
