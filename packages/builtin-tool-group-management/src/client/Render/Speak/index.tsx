'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { SpeakParams } from '../../../types';

export const SpeakRender = memo<BuiltinRenderProps<SpeakParams>>(({ args }) => {
  const { instruction } = args || {};

  if (!instruction) return null;

  return (
    <ToolResult>
      <ToolResultText>{instruction}</ToolResultText>
    </ToolResult>
  );
});

SpeakRender.displayName = 'SpeakRender';

export default SpeakRender;
