import type { HarnessLaunchArgsParams, HarnessRuntime } from '../runtimeTypes';

/**
 * Interactive questions and background monitoring cannot be serviced reliably
 * by a one-shot print-mode process, so disable both tools.
 */
const CODEBUDDY_DISALLOWED_TOOLS = ['AskUserQuestion', 'Monitor'] as const;

export const CODEBUDDY_BASE_ARGS = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--disallowedTools',
  CODEBUDDY_DISALLOWED_TOOLS.join(','),
] as const;

export class CodeBuddyRuntime implements HarnessRuntime {
  buildArgs({
    extraArgs,
    includePartialMessages,
    inputArgs,
    mcpConfigPath,
    resumeSessionId,
  }: HarnessLaunchArgsParams): string[] {
    return [
      ...CODEBUDDY_BASE_ARGS,
      ...(includePartialMessages ? ['--include-partial-messages'] : []),
      '--permission-mode',
      'bypassPermissions',
      ...(mcpConfigPath ? ['--mcp-config', mcpConfigPath] : []),
      ...(resumeSessionId ? ['--resume', resumeSessionId] : []),
      ...inputArgs,
      ...extraArgs,
    ];
  }
}
