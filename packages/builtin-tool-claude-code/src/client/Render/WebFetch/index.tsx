'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { WebFetchArgs } from '../../../types';

const WebFetch = memo<BuiltinRenderProps<WebFetchArgs>>(({ content }) => {
  if (!content) return null;

  return (
    <ToolResult>
      <ToolResultText>{content}</ToolResultText>
    </ToolResult>
  );
});

WebFetch.displayName = 'ClaudeCodeWebFetch';

export default WebFetch;
