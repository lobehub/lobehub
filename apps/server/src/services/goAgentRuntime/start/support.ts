import { runsExternalAgent } from '@lobechat/const';
import { isUndecidedTopic, rolloutChange, rolloutDraw } from '@lobechat/const/harness';
import type { ChatTopicMetadata } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import { isGoLlmRelayReady } from '@/server/modules/AgentRuntime/llmRelay/deployment';
import { GO_LLM_RELAY_CAPABILITY } from '@/server/modules/AgentRuntime/llmRelay/protocol';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { newTopicsClosed, openRollout } from '@/server/modules/GoAgentRuntime/admission';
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
  { anyClient }: { anyClient?: boolean } = {},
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
    !anyClient &&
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

interface Round {
  agentConfig: EngineAgent;
  groupId?: string | null;
  /** What the first turn asks for, as far as it is known. */
  request?: EngineRequest;
  shareGate?: RunAgent['shareGate'];
  starting: { model?: string | null; provider?: string | null };
}

interface NewTopic extends Round {
  /**
   * Names the draw of the topic: its id, if that is known, or the request that opens it. Without
   * one the topic does not draw.
   */
  drawnAs?: string;
}

type RoundMetadata = Pick<ChatTopicMetadata, 'harness' | 'harnessUpgrade'>;

/** Whether a new topic with this outcome starts on the Go engine. */
export const startsOnGo = (outcome: NewTopicOutcome | undefined) =>
  outcome === 'chosen' || outcome === 'rollout';

const prefersGo = ({ chatConfig }: EngineAgent) => chatConfig?.newTopicHarness === 'go-v1';

/** The same as `newTopicOutcome` for a visitor, whose topic never starts on the Go engine. */
export function visitorTopicOutcome(agentConfig: EngineAgent): NewTopicOutcome | undefined {
  if (prefersGo(agentConfig)) return readGoAgentRuntimeDeployment() ? 'visitor' : 'not_deployed';
}

/** What keeps the Go engine from a round, whoever asks for it. */
async function obstacle(
  owner: Owner,
  { agentConfig, groupId, request = {}, shareGate, starting: { model, provider } }: Round,
  anyClient: boolean,
): Promise<NewTopicOutcome | undefined> {
  // The supervisor of a group only exists on the previous engine.
  if (groupId) return 'group';
  if (!model || !provider) return 'no_model';
  if (runsExternalAgent({ agencyConfig: agentConfig.agencyConfig, model })) return 'external_agent';
  const refused = refusal(request, agentConfig, { anyClient })?.reason;
  if (refused) return refused;
  // A visitor uses what this server reaches. The last question may need the database.
  if (shareGate || relaysFor(anyClient ? {} : request)) return;
  return (await resolveProviderRelay({ ...owner, provider })) && 'client_relay';
}

/**
 * Why the Go engine cannot take a round of a topic that nobody chose it for. The client says
 * nothing about that: once a share brought a topic, every client gets the same engine. Such a round
 * runs on the previous engine, because nobody should lose a message over a choice they never made.
 */
export const rolloutObstacle = (owner: Owner, round: Round) => obstacle(owner, round, true);

/**
 * Whether a new topic starts on the Go engine: `chosen` when its agent is set to it and it can run
 * there, and otherwise why not. Anything it cannot run starts on the previous engine, because
 * whoever sends did not necessarily choose this one. `rollout` when nobody chose and the share of
 * new topics brings it. Undefined for the others.
 *
 * Whoever creates the topic gives this to `countNewTopic` afterwards. A repeated request is
 * decided again, but opens no second topic.
 */
export async function newTopicOutcome(
  owner: Owner,
  { drawnAs, ...round }: NewTopic,
): Promise<NewTopicOutcome | undefined> {
  if (!prefersGo(round.agentConfig)) {
    if (!drawnAs || !isUndecidedTopic(round.agentConfig.chatConfig, round)) return;
    const isHit = rolloutDraw(drawnAs) < (await openRollout())['new-topics'];
    return isHit && !(await rolloutObstacle(owner, round)) ? 'rollout' : undefined;
  }
  if (!readGoAgentRuntimeDeployment()) return 'not_deployed';
  const reason = await obstacle(owner, round, false);
  // The switch comes before the models of a device, see `newTopicOutcomes`.
  return reason === 'client_relay' || !reason
    ? ((await newTopicsClosed()) ?? reason ?? 'chosen')
    : reason;
}

/** What a new topic records about its engine, by its outcome. */
export const newTopicHarness = (outcome: NewTopicOutcome | undefined): Partial<RoundMetadata> => {
  if (outcome === 'chosen') return { harness: 'go-v1' };
  if (outcome === 'rollout')
    return { harness: 'go-v1', harnessUpgrade: rolloutChange('new-topics') };
  return {};
};
