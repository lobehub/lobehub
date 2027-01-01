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
  ({ args, content, pluginError, pluginState }) => {
    if (!args?.code) return null;

    const stdout = pluginState?.stdout?.trim();
    const stderr = pluginState?.stderr?.trim();
    const failure =
      pluginState && !pluginState.success && !stderr
        ? (!stdout && typeof content === 'string' && content.trim()) ||
          (typeof pluginError?.message === 'string' ? pluginError.message.trim() : undefined)
        : undefined;

    return (
      <ToolResult>
        <ToolResultCode language={args.language || 'python'}>{args.code}</ToolResultCode>
        {stdout && <ToolResultOutput>{stdout}</ToolResultOutput>}
        {stderr && <ToolResultOutput error={!pluginState?.success}>{stderr}</ToolResultOutput>}
        {failure && <ToolResultOutput error>{failure}</ToolResultOutput>}
        {!stdout && !stderr && !failure && pluginState && <ToolResultNoOutput />}
      </ToolResult>
    );
  },
);

ExecuteCode.displayName = 'ExecuteCode';

export default ExecuteCode;
