import { runsExternalAgent } from '@lobechat/const';

import type { LobeChatDatabase } from '@/database/type';
import { admitsNewTopics } from '@/server/modules/AgentLoop/admission';
import { readLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { isGoLlmRelayReady } from '@/server/modules/AgentRuntime/llmRelay/deployment';
import { GO_LLM_RELAY_CAPABILITY } from '@/server/modules/AgentRuntime/llmRelay/protocol';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import type { RunAgent } from '@/server/services/aiAgent/pipeline/runInit';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import { clientUpgradeMessage } from '../admissionError';

type EngineRequest = Pick<
  InternalExecAgentParams,
  | 'autoStart'
  | 'clientCapabilities'
  | 'functionTools'
  | 'interactiveStart'
  | 'llmExecutor'
  | 'loopSource'
>;
type EngineAgent = Pick<RunAgent['agentConfig'], 'agencyConfig' | 'chatConfig'>;

/**
 * Why the Go engine has no turn for a request, however often it is sent. A new topic takes the
 * previous engine then. A topic that is bound to this one cannot, and the request is refused.
 */
export function unsupportedRequest(
  request: EngineRequest,
  { agencyConfig, chatConfig }: EngineAgent,
): string | undefined {
  // Every accepted turn is handed over. There is no second call to start one.
  if (request.autoStart === false) return 'This conversation does not support the request.';
  // Nothing hands a tool call back to the caller who brought the tool.
  if (request.functionTools?.length)
    return 'Tools of the caller cannot run in this conversation. Start a new one.';
  if (
    request.interactiveStart &&
    !request.loopSource &&
    !request.clientCapabilities?.includes('go-v1')
  )
    return clientUpgradeMessage;

  const legacy = chatConfig as { enableGraphMode?: boolean; graph?: unknown } | undefined;
  if (
    (agencyConfig?.enableGraphMode ?? legacy?.enableGraphMode) === true &&
    (agencyConfig?.graph ?? legacy?.graph)
  )
    return 'Graph agents cannot run in this conversation.';
}

/**
 * Whether a device can run the models of this engine: clients follow it through a gateway that
 * hands the calls over, and the one that asks knows them. The previous engine serves the others.
 */
function relaysFor({ llmExecutor }: EngineRequest) {
  const deployment = readLoopDeployment();
  if (!deployment || !isGoLlmRelayReady(deployment)) return false;
  return !llmExecutor || llmExecutor.capabilities.includes(GO_LLM_RELAY_CAPABILITY);
}

interface NewTopic {
  agentConfig: EngineAgent;
  groupId?: string | null;
  /** What the first turn asks for, as far as it is known. */
  request?: EngineRequest;
  shareGate?: RunAgent['shareGate'];
  starting: { model?: string | null; provider?: string | null };
}

/**
 * Whether a new topic starts on the Go engine: its agent is set to it, and it can run there.
 * Anything it cannot run starts on the previous engine, because whoever sends did not
 * necessarily choose this one. The agent is asked first, so that no other agent pays for it.
 */
export async function startsOnGo(
  owner: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  { agentConfig, groupId, request = {}, shareGate, starting }: NewTopic,
) {
  if (agentConfig.chatConfig?.newTopicHarness !== 'go-v1') return false;
  const { model, provider } = starting;
  // The supervisor of a group only exists on the previous engine.
  if (groupId || !model || !provider) return false;
  if (runsExternalAgent({ agencyConfig: agentConfig.agencyConfig, model })) return false;
  if (unsupportedRequest(request, agentConfig) || !(await admitsNewTopics())) return false;
  // A visitor uses what this server reaches.
  if (shareGate || !(await resolveProviderRelay({ ...owner, provider }))) return true;
  return relaysFor(request);
}
