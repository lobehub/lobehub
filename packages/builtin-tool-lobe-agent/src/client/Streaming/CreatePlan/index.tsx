'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import type { CreatePlanParams } from '../../../types';

export const CreatePlanStreaming = memo<BuiltinStreamingProps<CreatePlanParams>>(({ args }) => {
  const text = [args?.description, args?.context].filter(Boolean).join('\n\n');
  if (!text) return null;

  return (
    <ToolResult>
      <ToolResultText animated follow>
        {text}
      </ToolResultText>
    </ToolResult>
  );
});

CreatePlanStreaming.displayName = 'CreatePlanStreaming';

export default CreatePlanStreaming;
