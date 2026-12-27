'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import type { SpeakParams } from '../../../types';

export const SpeakStreaming = memo<BuiltinStreamingProps<SpeakParams>>(({ args }) => {
  const { instruction } = args || {};

  if (!instruction) return null;

  return (
    <ToolResult>
      <ToolResultText animated>{instruction}</ToolResultText>
    </ToolResult>
  );
});

SpeakStreaming.displayName = 'SpeakStreaming';

export default SpeakStreaming;
