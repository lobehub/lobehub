'use client';

import { isCommandFinished } from '@lobechat/shared-tool-ui/run-command';
import {
  ToolResult,
  ToolResultCode,
  ToolResultNoOutput,
  ToolResultOutput,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo, useMemo } from 'react';

import {
  getGithubOutput,
  type GithubRunCommandArgs,
  type GithubRunCommandState,
  normalizeGhCommand,
  tryParseJson,
} from './utils';

const GithubRunCommandRender = memo<
  BuiltinRenderProps<GithubRunCommandArgs, GithubRunCommandState>
>(({ args, content, pluginState }) => {
  const rawCommand = args?.command || '';
  const normalized = normalizeGhCommand(rawCommand);

  const output = getGithubOutput(pluginState, content);
  const stderr = pluginState?.stderr || '';
  const failed = pluginState?.success === false || !!pluginState?.exitCode;

  const { language: outputLanguage, body: outputBody } = useMemo(() => {
    const parsed = tryParseJson(output);
    if (parsed !== undefined) {
      return { body: JSON.stringify(parsed, null, 2), language: 'json' as const };
    }
    return { body: output, language: 'text' as const };
  }, [output]);

  if (!normalized && !output && !stderr) return null;

  return (
    <ToolResult>
      {normalized && <ToolResultCode language={'sh'}>{`gh ${normalized}`}</ToolResultCode>}
      {outputBody && (
        <ToolResultCode language={outputLanguage} maxHeight={360}>
          {outputBody}
        </ToolResultCode>
      )}
      {stderr && <ToolResultOutput error={failed}>{stderr}</ToolResultOutput>}
      {!outputBody && !stderr && isCommandFinished(pluginState) && <ToolResultNoOutput />}
    </ToolResult>
  );
});

GithubRunCommandRender.displayName = 'GithubRunCommandRender';

export default GithubRunCommandRender;
