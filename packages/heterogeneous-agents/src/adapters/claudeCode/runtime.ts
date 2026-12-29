import { formatServerDefaultHeterogeneousModel } from '@lobechat/types';

import type { AgentPromptInput } from '../../protocol/types';
import { prepareClaudeCodeLobeHubCli } from '../../spawn/lobeHubCliPlugin';
import type {
  HarnessConversationInputParams,
  HarnessLaunchArgsParams,
  HarnessRuntime,
  PrepareProviderBindingContext,
  PrepareServerDefaultBindingContext,
  ProviderBindingPlan,
} from '../runtimeTypes';
import {
  buildClaudeCodeDirectEnv,
  sanitizeClaudeCodeDirectArgs,
  sanitizeClaudeCodeDirectEnv,
} from './directEnv';
import { CLAUDE_CODE_DISALLOWED_TOOLS } from './disallowedTools';
import { buildClaudeCodePermissionArgs } from './permission';

/**
 * Invariant Claude Code CLI flags. Partial deltas, live input and permission
 * flags vary by host and run, so they are composed on top of this base.
 *
 * See `CLAUDE_CODE_DISALLOWED_TOOLS` for why each built-in tool is disabled.
 */
export const CLAUDE_CODE_BASE_ARGS = [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--disallowedTools',
  CLAUDE_CODE_DISALLOWED_TOOLS.join(','),
] as const;

export class ClaudeCodeRuntime implements HarnessRuntime {
  /**
   * Claude Code keeps its input open: it is the control channel (stop one
   * background task, deliver a steer) and what keeps background tasks alive
   * past the turn.
   */
  readonly supportsLiveInput = true;

  buildArgs({
    extraArgs,
    includePartialMessages,
    inputArgs,
    liveInput,
    mcpConfigPath,
    permissionMode,
    permissionPrompts,
    resumeSessionId,
  }: HarnessLaunchArgsParams): string[] {
    return [
      ...CLAUDE_CODE_BASE_ARGS,
      ...(includePartialMessages ? ['--include-partial-messages'] : []),
      // No mode: every action allowed. With a mode the host answers prompts over stdio.
      ...buildClaudeCodePermissionArgs({ hostPrompts: permissionPrompts, mode: permissionMode }),
      // Path-based: Claude Code does not accept inline JSON for `--mcp-config`.
      ...(mcpConfigPath ? ['--mcp-config', mcpConfigPath] : []),
      ...(resumeSessionId ? ['--resume', resumeSessionId] : []),
      // A live session replays each message it reads: how a delivered message
      // is known to be picked up.
      ...(liveInput ? ['--replay-user-messages'] : []),
      ...inputArgs,
      ...extraArgs,
    ];
  }

  /** The `lh` guide rides along as a skill, not as text in the user's turn. */
  prepareConversationInput<P extends AgentPromptInput | Promise<AgentPromptInput>>(
    prompt: P,
    { extraArgs, resumed, version }: HarnessConversationInputParams,
  ) {
    return prepareClaudeCodeLobeHubCli(prompt, [...extraArgs], { resumed, version });
  }

  prepareProviderBinding({
    args,
    env,
    profileDir,
    resolution,
  }: PrepareProviderBindingContext): ProviderBindingPlan {
    if (resolution.protocol !== 'anthropic-messages') {
      throw new Error(`Claude Code cannot use ${resolution.protocol}.`);
    }

    const direct = buildClaudeCodeDirectEnv({
      keyVaults: resolution.runtimeConfig.keyVaults,
      model: resolution.apiConfig.model,
      sdkType: resolution.runtimeConfig.settings.sdkType,
      smallFastModel: resolution.apiConfig.smallFastModel,
    });
    if (direct.error) throw new Error(direct.error);

    return {
      args: [...sanitizeClaudeCodeDirectArgs(args), '--model', resolution.apiConfig.model],
      env: {
        ...sanitizeClaudeCodeDirectEnv(env),
        ...direct.env,
        CLAUDE_CONFIG_DIR: profileDir,
      },
    };
  }

  prepareServerDefaultBinding({
    args,
    endpoint,
    env,
    model,
    profileDir,
  }: PrepareServerDefaultBindingContext): ProviderBindingPlan {
    const requestModel = formatServerDefaultHeterogeneousModel(model);
    return {
      args: [...sanitizeClaudeCodeDirectArgs(args), '--model', requestModel],
      env: {
        ...sanitizeClaudeCodeDirectEnv(env),
        ANTHROPIC_BASE_URL: `${endpoint}/api/v1/anthropic`,
        ANTHROPIC_MODEL: requestModel,
        ANTHROPIC_SMALL_FAST_MODEL: requestModel,
        CLAUDE_CODE_SUBAGENT_MODEL: requestModel,
        CLAUDE_CONFIG_DIR: profileDir,
      },
      operationTokenEnvKey: 'ANTHROPIC_AUTH_TOKEN',
    };
  }
}
