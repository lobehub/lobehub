import type { HarnessLaunchArgsParams, HarnessRuntime } from '../runtimeTypes';

export const QODER_BASE_ARGS = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--include-partial-messages',
  '--permission-mode',
  'bypass_permissions',
] as const;

export class QoderRuntime implements HarnessRuntime {
  buildArgs({
    extraArgs,
    inputArgs,
    mcpConfigPath,
    resumeSessionId,
  }: HarnessLaunchArgsParams): string[] {
    return [
      ...QODER_BASE_ARGS,
      ...(resumeSessionId ? ['--resume', resumeSessionId] : []),
      ...(mcpConfigPath ? ['--mcp-config', mcpConfigPath] : []),
      ...extraArgs,
      ...inputArgs,
    ];
  }
}
