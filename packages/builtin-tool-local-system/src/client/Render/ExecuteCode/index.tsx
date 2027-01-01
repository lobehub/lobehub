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
  language?: 'javascript' | 'python';
}

const ExecuteCode = memo<BuiltinRenderProps<ExecuteCodeParams, ExecuteCodeState>>(
  ({ args, pluginState }) => {
    if (!args?.code) return null;

    const stdout = pluginState?.stdout?.trim();
    const stderr = pluginState?.stderr?.trim();

    return (
      <ToolResult>
        <ToolResultCode language={args.language || 'python'}>{args.code}</ToolResultCode>
        {stdout && <ToolResultOutput>{stdout}</ToolResultOutput>}
        {stderr && <ToolResultOutput error={!pluginState?.success}>{stderr}</ToolResultOutput>}
        {!stdout && !stderr && pluginState && <ToolResultNoOutput />}
      </ToolResult>
    );
  },
);

ExecuteCode.displayName = 'ExecuteCode';

export default ExecuteCode;
