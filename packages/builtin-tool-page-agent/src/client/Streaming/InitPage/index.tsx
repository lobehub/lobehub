'use client';

import type { InitDocumentArgs } from '@lobechat/editor-runtime';
import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

/** The page as it is being written. The title row counts its lines and characters. */
export const InitPageStreaming = memo<BuiltinStreamingProps<InitDocumentArgs>>(({ args }) =>
  args?.markdown ? (
    <ToolResult>
      <ToolResultText animated follow>
        {args.markdown}
      </ToolResultText>
    </ToolResult>
  ) : null,
);

InitPageStreaming.displayName = 'InitPageStreaming';

export default InitPageStreaming;
