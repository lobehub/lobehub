import { runsExternalAgent } from '@lobechat/const';

import type { LobeChatDatabase } from '@/database/type';
import { isGoLlmRelayReady } from '@/server/modules/AgentRuntime/llmRelay/deployment';
import { GO_LLM_RELAY_CAPABILITY } from '@/server/modules/AgentRuntime/llmRelay/protocol';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { newTopicsClosed } from '@/server/modules/GoAgentRuntime/admission';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import type { RunAgent } from '@/server/services/aiAgent/pipeline/runInit';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import type { NewTopicOutcome } from '@/server/utils/agentRuntimeHostObservation';

import { clientUpgradeMessage } from '../admissionError';

type EngineRequest = Pick<
  InternalExecAgentParams,
  | 'autoStart'
  | 'clientCapabilities'
  | 'functionTools'
  | 'interactiveStart'
  | 'llmExecutor'
  | 'turnSource'
>;
type EngineAgent = Pick<RunAgent['agentConfig'], 'agencyConfig' | 'chatConfig'>;

/** The first thing the Go engine cannot do for a request, and what to tell whoever sent it. */
function refusal(
  request: EngineRequest,
  { agencyConfig, chatConfig }: EngineAgent,
): { message: string; reason: NewTopicOutcome } | undefined {
  // Every accepted turn is handed over. There is no second call to start one.
  if (request.autoStart === false)
    return {
      message: 'This conversation does not support the request.',
      reason: 'no_auto_start',
    };
  // Nothing hands a tool call back to the caller who brought the tool.
  if (request.functionTools?.length)
    return {
      message: 'Tools of the caller cannot run in this conversation. Start a new one.',
      reason: 'caller_tools',
    };
  if (
    request.interactiveStart &&
    !request.turnSource &&
    !request.clientCapabilities?.includes('go-v1')
  )
    return { message: clientUpgradeMessage, reason: 'old_client' };

  const legacy = chatConfig as { enableGraphMode?: boolean; graph?: unknown } | undefined;
  if (
    (agencyConfig?.enableGraphMode ?? legacy?.enableGraphMode) === true &&
    (agencyConfig?.graph ?? legacy?.graph)
  )
    return { message: 'Graph agents cannot run in this conversation.', reason: 'graph_agent' };
}

/**
 * Why the Go engine has no turn for a request, however often it is sent. A new topic takes the
 * previous engine then. A topic that is bound to this one cannot, and the request is refused.
 */
export const unsupportedRequest = (request: EngineRequest, agent: EngineAgent) =>
  refusal(request, agent)?.message;

interface Owner {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/**
 * Whether a device can run the models of this engine: clients follow it through a gateway that
 * hands the calls over, and the one that asks knows them. The previous engine serves the others.
 */
function relaysFor({ llmExecutor }: EngineRequest) {
  const deployment = readGoAgentRuntimeDeployment();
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

const prefersGo = ({ chatConfig }: EngineAgent) => chatConfig?.newTopicHarness === 'go-v1';

/** The same as `newTopicOutcome` for a visitor, whose topic never starts on the Go engine. */
export function visitorTopicOutcome(agentConfig: EngineAgent): NewTopicOutcome | undefined {
  if (prefersGo(agentConfig)) return readGoAgentRuntimeDeployment() ? 'visitor' : 'not_deployed';
}

/**
 * Whether a new topic starts on the Go engine: `chosen` when its agent is set to it and it can run
 * there, and otherwise why not. Anything it cannot run starts on the previous engine, because
 * whoever sends did not necessarily choose this one. Undefined for an agent that is not set to it,
 * which is asked first, so that no other agent pays for the rest.
 *
 * Whoever creates the topic gives this to `countNewTopic` afterwards. A repeated request is
 * decided again, but opens no second topic.
 */
export async function newTopicOutcome(
  owner: Owner,
  { agentConfig, groupId, request = {}, shareGate, starting }: NewTopic,
): Promise<NewTopicOutcome | undefined> {
  if (!prefersGo(agentConfig)) return;
  if (!readGoAgentRuntimeDeployment()) return 'not_deployed';
  // The supervisor of a group only exists on the previous engine.
  if (groupId) return 'group';
  const { model, provider } = starting;
  if (!model || !provider) return 'no_model';
  if (runsExternalAgent({ agencyConfig: agentConfig.agencyConfig, model })) return 'external_agent';
  const blocked = refusal(request, agentConfig)?.reason ?? (await newTopicsClosed());
  if (blocked) return blocked;
  // A visitor uses what this server reaches.
  if (shareGate || !(await resolveProviderRelay({ ...owner, provider }))) return 'chosen';
  return relaysFor(request) ? 'chosen' : 'client_relay';
}
