import type { HarnessLaunchArgsParams, HarnessRuntime } from '../runtimeTypes';

/**
 * Headless, private AMP execution flags. AMP's stream-json protocol reports
 * terminal failures as JSON even when the process exits with code 0, so the
 * dedicated adapter owns result validation.
 */
export const AMP_BASE_ARGS = [
  '--execute',
  '--stream-json-thinking',
  '--stream-json-input',
  '--visibility',
  'private',
  '--no-ide',
  '--no-notifications',
  '--no-archive-after-execute',
] as const;

export class AmpRuntime implements HarnessRuntime {
  buildArgs({ extraArgs, inputArgs, resumeSessionId }: HarnessLaunchArgsParams): string[] {
    const executionArgs = [...AMP_BASE_ARGS, ...inputArgs, ...extraArgs];

    return resumeSessionId
      ? ['threads', 'continue', resumeSessionId, ...executionArgs]
      : executionArgs;
  }
}
