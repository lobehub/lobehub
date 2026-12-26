'use client';

import {
  ToolResult,
  ToolResultCode,
  ToolResultNoOutput,
  ToolResultOutput,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { ExecuteCodeState } from '../../../types';

interface ExecuteCodeParams {
  code: string;
  language?: 'javascript' | 'python' | 'typescript';
}

const ExecuteCode = memo<BuiltinRenderProps<ExecuteCodeParams, ExecuteCodeState>>(
  ({ args, pluginState }) => {
    if (!args?.code) return null;

    const output = pluginState?.output?.trim();
    const stderr = pluginState?.stderr?.trim();

    return (
      <ToolResult>
        <ToolResultCode language={args.language || 'python'}>{args.code}</ToolResultCode>
        {output && output !== stderr && <ToolResultOutput>{output}</ToolResultOutput>}
        {stderr && <ToolResultOutput error={!pluginState?.success}>{stderr}</ToolResultOutput>}
        {!output && !stderr && pluginState && <ToolResultNoOutput />}
      </ToolResult>
    );
  },
);

ExecuteCode.displayName = 'ExecuteCode';

export default ExecuteCode;
