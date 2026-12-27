'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import type { UpdatePromptParams } from '../../../types';

export const UpdatePromptStreaming = memo<BuiltinStreamingProps<UpdatePromptParams>>(({ args }) => {
  const { prompt } = args || {};

  if (!prompt) return null;

  return (
    <ToolResult>
      <ToolResultText animated maxHeight={false}>
        {prompt}
      </ToolResultText>
    </ToolResult>
  );
});

UpdatePromptStreaming.displayName = 'UpdatePromptStreaming';

export default UpdatePromptStreaming;
