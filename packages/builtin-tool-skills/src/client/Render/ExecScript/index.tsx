'use client';

import { ToolResult, ToolResultCode, ToolResultOutput } from '@lobechat/shared-tool-ui/tool-result';
import { type BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { ExecScriptParams, ExecScriptState } from '../../../types';

const ExecScript = memo<BuiltinRenderProps<ExecScriptParams, ExecScriptState>>(
  ({ args, content, pluginState }) => {
    const command = args?.command || pluginState?.command;

    if (!command && !content) return null;

    return (
      <ToolResult>
        {command && <ToolResultCode language={'sh'}>{command}</ToolResultCode>}
        {content && <ToolResultOutput>{content}</ToolResultOutput>}
      </ToolResult>
    );
  },
);

export default ExecScript;
