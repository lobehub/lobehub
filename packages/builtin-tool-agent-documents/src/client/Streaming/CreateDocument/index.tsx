'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinStreamingProps } from '@lobechat/types';
import { memo } from 'react';

import type { CreateDocumentArgs } from '../../../types';

export const CreateDocumentStreaming = memo<BuiltinStreamingProps<CreateDocumentArgs>>(
  ({ args }) =>
    args?.content ? (
      <ToolResult>
        <ToolResultText animated follow>
          {args.content}
        </ToolResultText>
      </ToolResult>
    ) : null,
);

CreateDocumentStreaming.displayName = 'CreateDocumentStreaming';

export default CreateDocumentStreaming;
