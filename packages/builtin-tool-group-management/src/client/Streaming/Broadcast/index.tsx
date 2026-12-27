'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import type { BroadcastParams } from '../../../types';

export const BroadcastStreaming = memo<BuiltinStreamingProps<BroadcastParams>>(({ args }) => {
  const { instruction } = args || {};

  if (!instruction) return null;

  return (
    <ToolResult>
      <ToolResultText animated>{instruction}</ToolResultText>
    </ToolResult>
  );
});

BroadcastStreaming.displayName = 'BroadcastStreaming';

export default BroadcastStreaming;
