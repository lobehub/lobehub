'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { BroadcastParams } from '../../../types';

export const BroadcastRender = memo<BuiltinRenderProps<BroadcastParams>>(({ args }) => {
  const { instruction } = args || {};

  if (!instruction) return null;

  return (
    <ToolResult>
      <ToolResultText>{instruction}</ToolResultText>
    </ToolResult>
  );
});

BroadcastRender.displayName = 'BroadcastRender';

export default BroadcastRender;
