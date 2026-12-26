'use client';

import { LINEAR_TOOL_NAMES } from '@lobechat/shared-tool-ui/inspectors';
import { GitHubRender, LinearRender } from '@lobechat/shared-tool-ui/renders';
import { ToolResult, ToolResultCode, ToolResultOutput } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import type { ComponentType } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CodexMcpToolArgs, CodexMcpToolState } from './mcpToolUtils';
import {
  formatMcpInput,
  formatMcpOutput,
  getCodexGithubMcpApiName,
  getCodexLinearMcpApiName,
  getMcpErrorText,
  getMcpInput,
  getMcpInputRecord,
  getMcpResultText,
  getMcpServer,
  getMcpToolName,
} from './mcpToolUtils';

const LINEAR_TOOL_NAME_SET = new Set<string>([...LINEAR_TOOL_NAMES, 'fetch', 'search']);
const SharedLinearRender = LinearRender as ComponentType<
  BuiltinRenderProps<Record<string, unknown>, unknown, string>
>;
const SharedGitHubRender = GitHubRender as ComponentType<
  BuiltinRenderProps<Record<string, unknown>, unknown, string>
>;

const McpToolRender = memo<BuiltinRenderProps<CodexMcpToolArgs, CodexMcpToolState, string>>(
  ({ args, content, messageId, pluginState, toolCallId }) => {
    const { t } = useTranslation('plugin');
    const server = getMcpServer(args, pluginState);
    const toolName = getMcpToolName(args, pluginState);
    const inputRecord = getMcpInputRecord(args, pluginState);
    const resultText = getMcpResultText(content, pluginState, args);
    const error = getMcpErrorText(pluginState, args);
    const linearApiName = getCodexLinearMcpApiName({
      input: inputRecord,
      server,
      toolName,
    });
    const githubApiName = getCodexGithubMcpApiName({
      server,
      toolName,
    });

    if (LINEAR_TOOL_NAME_SET.has(linearApiName)) {
      return (
        <SharedLinearRender
          apiName={linearApiName}
          args={inputRecord || {}}
          content={resultText}
          identifier={'codex'}
          messageId={messageId}
          pluginError={error}
          pluginState={pluginState}
          toolCallId={toolCallId}
        />
      );
    }

    if (githubApiName) {
      return (
        <SharedGitHubRender
          apiName={githubApiName}
          args={inputRecord || {}}
          content={resultText}
          identifier={'codex'}
          messageId={messageId}
          pluginError={error}
          pluginState={pluginState}
          toolCallId={toolCallId}
        />
      );
    }

    const input = formatMcpInput(getMcpInput(args, pluginState), toolName);
    const output = formatMcpOutput(resultText, toolName);

    if (!input && !output && !error) return null;

    return (
      <ToolResult>
        {input && (
          <ToolResultCode label={t('builtins.codex.mcpTool.input')} language={input.language}>
            {input.text}
          </ToolResultCode>
        )}
        {output && (
          <ToolResultCode
            label={t('builtins.codex.mcpTool.result')}
            language={output.language}
            maxHeight={400}
          >
            {output.text}
          </ToolResultCode>
        )}
        {error && (
          <ToolResultOutput error label={t('builtins.codex.mcpTool.error')}>
            {error}
          </ToolResultOutput>
        )}
      </ToolResult>
    );
  },
);

McpToolRender.displayName = 'CodexMcpToolRender';

export default McpToolRender;
