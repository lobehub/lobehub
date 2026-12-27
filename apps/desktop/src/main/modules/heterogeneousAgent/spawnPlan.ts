import { getHarnessArgsBuilder, getHarnessRuntime } from '@lobechat/heterogeneous-agents/spawn';

import type { HeterogeneousAgentBuildPlan, HeterogeneousAgentBuildPlanParams } from './types';

/**
 * Desktop's one-shot CLI launch. The argv comes from the harness runtime that
 * `lh hetero exec` also reads; Desktop only fixes its own host choices here.
 */
export const buildHeterogeneousSpawnPlan = async (
  agentType: string,
  {
    args,
    cliVersion,
    cwd,
    helpers,
    mcpConfigPath,
    permissionMode,
    permissionPrompts,
    promptInput,
    resumeSessionId,
  }: HeterogeneousAgentBuildPlanParams,
): Promise<HeterogeneousAgentBuildPlan> => {
  const runtime = getHarnessRuntime(agentType);
  const buildArgs = getHarnessArgsBuilder(agentType);
  // Every Desktop run answers a LobeHub conversation, so the `lh` guide always rides along.
  const conversation = runtime.prepareConversationInput
    ? await runtime.prepareConversationInput(promptInput, {
        extraArgs: args,
        resumed: Boolean(resumeSessionId),
        version: cliVersion,
      })
    : { args: [], prompt: promptInput };
  const inputPlan = await helpers.buildAgentInput(agentType, conversation.prompt);
  // Desktop always keeps Claude Code's input open: it is the control channel
  // (stop one background task, deliver a steer) and keeps background tasks
  // alive past the turn. Whether queued messages are written mid-run is the
  // Follow-up mode's call, not this.
  const liveInput = runtime.supportsLiveInput === true;

  return {
    args: buildArgs({
      cwd,
      extraArgs: args,
      includePartialMessages: true,
      inputArgs: [...conversation.args, ...inputPlan.args],
      liveInput,
      mcpConfigPath,
      permissionMode,
      permissionPrompts: permissionPrompts ?? true,
      resumeSessionId,
    }),
    ...(liveInput && { liveInput }),
    stdinPayload: inputPlan.stdin,
  };
};
