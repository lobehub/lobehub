'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { CallAgentParams } from '../../../types';

export const CallAgentRender = memo<BuiltinRenderProps<CallAgentParams>>(({ args }) => {
  const { instruction } = args || {};

  if (!instruction) return null;

  return (
    <ToolResult>
      <ToolResultText>{instruction}</ToolResultText>
    </ToolResult>
  );
});

CallAgentRender.displayName = 'CallAgentRender';

export default CallAgentRender;
