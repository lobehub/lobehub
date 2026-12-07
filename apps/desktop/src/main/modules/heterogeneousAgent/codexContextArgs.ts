import {
  buildCodexLobeHubContextArgs,
  buildCodexShellEnvSetArgs,
  LOBEHUB_JWT_FILE_ENV,
} from '@lobechat/heterogeneous-agents/spawn';

import { getEmbeddedCliPath, LOBEHUB_CLI_ENV } from '@/modules/cliEmbedding';

/**
 * Prefix a Codex session's args with `shell_environment_policy.set.*`
 * overrides for the LobeHub run context in its env (agent/operation/topic/
 * workspace ids), the bundled `lh` path and the app's sign-in file, so `lh`
 * inside Codex's shell sees them even when the user's config sets
 * `inherit = "core"`. Both the `codex exec` plan and the app-server thread
 * config (`buildCodexAppServerThreadParams`) read these args. Other agent types
 * are returned unchanged.
 */
export const withCodexContextArgs = (
  agentType: string,
  env: Record<string, string> | undefined,
  args: string[] = [],
): string[] =>
  agentType === 'codex' && env
    ? [
        ...buildCodexLobeHubContextArgs({ [LOBEHUB_CLI_ENV]: getEmbeddedCliPath(), ...env }),
        // Only the path: the token itself would be readable in argv.
        ...(env[LOBEHUB_JWT_FILE_ENV]
          ? buildCodexShellEnvSetArgs(LOBEHUB_JWT_FILE_ENV, env[LOBEHUB_JWT_FILE_ENV])
          : []),
        ...args,
      ]
    : args;
