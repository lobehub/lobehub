import { runsExternalAgent } from '@lobechat/const';
import { RequestTrigger } from '@lobechat/types';

import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { directCommandId } from '@/server/services/goAgentRuntime/identity';
import { wasAccepted } from '@/server/services/goAgentRuntime/start/command';
import {
  newTopicOutcome,
  unsupportedRequest,
  visitorTopicOutcome,
} from '@/server/services/goAgentRuntime/start/support';
import type { NewTopicOutcome } from '@/server/utils/agentRuntimeHostObservation';

import type { RunFacts } from '../runFacts';
import type { InternalExecAgentParams } from '../types';
import type { ExecAgentTurnDeps } from './execTurn';
import { resolveRunAgent, type RunAgent } from './runInit';
import { resolveRunStartingModel } from './topicModelPin';

export interface RunEngine {
  agent: RunAgent;
  engine: 'go-v1' | 'legacy';
  /** What to count once the run has opened a topic, see `countNewTopic`. */
  newTopic?: NewTopicOutcome;
  /** The command was admitted before; only its first result may be returned. */
  replayOnly: boolean;
}

/** Runs that work for LobeHub itself. Nobody writes to the agent in them. */
const internalTriggers = new Set<string | undefined>([
  RequestTrigger.AgentSignal,
  RequestTrigger.Eval,
  RequestTrigger.Goal,
  RequestTrigger.Memory,
  RequestTrigger.Verify,
]);

/**
 * Whether a run opens a conversation with the agent, whichever way it came in. A
 * child, an evaluator or an internal supervision run does not, so an agent's
 * engine preference does not apply.
 */
const opensConversation = (params: InternalExecAgentParams) =>
  params.interactiveStart !== undefined ||
  params.batchStart ||
  !!params.shareGate ||
  !!params.turnSource ||
  (!params.parentOperationId &&
    !params.appContext?.isSubAgent &&
    !params.evalContext &&
    !params.evalRuntime &&
    !internalTriggers.has(params.trigger));

/**
 * Resolve the agent of a run and the engine that executes it.
 *
 * An existing topic names its engine, a new one takes the agent's default. A
 * server without the Go engine runs all of them on the previous one. An
 * external agent (Claude Code, Codex, …) decides its own steps, so there is no
 * loop to run for it: it always takes the previous engine's path, also on a
 * topic bound to the Go engine, whose binding stays for the agents that need it.
 * So does a turn isolated from the context of its owner: only that engine keeps
 * everything of the owner out of it. And so does one that its visitor pays for:
 * the Go engine takes the models, files and fees of a run from its owner.
 *
 * What the Go engine cannot run (see `unsupportedRequest`) starts on the previous
 * engine in a new topic. A bound topic cannot go there, and its turn is refused,
 * unless nothing has been said in it: then it was only created ahead of this turn.
 */
export const resolveRunEngine = async (
  deps: ExecAgentTurnDeps,
  params: InternalExecAgentParams,
  stage: { runFacts: RunFacts; throwIfExecutionAborted: (stage: string) => Promise<void> },
): Promise<RunEngine> => {
  const agent = await resolveRunAgent(deps, params, stage);
  const { agentConfig, resolvedAgentId, shareGate } = agent;
  const topicId = params.appContext?.topicId;
  const opens = opensConversation(params);
  if (params.isolatedVisitorUserId || shareGate?.visitorScope)
    return {
      agent,
      engine: 'legacy',
      newTopic: opens && !topicId ? visitorTopicOutcome(agentConfig) : undefined,
      replayOnly: false,
    };

  // Read an existing topic from the same user-scoped facts as its model pin.
  // Without the Go engine, a topic that is bound to it goes on with the previous one.
  const { model, provider, topic } = await resolveRunStartingModel(deps, {
    agentConfig,
    modelOverride: params.model,
    providerOverride: params.provider,
    resolvedAgentId,
    runFacts: stage.runFacts,
    topicId,
  });
  const external = runsExternalAgent({ agencyConfig: agentConfig.agencyConfig, model });
  const bound = topic?.metadata?.harness === 'go-v1' && !!readGoAgentRuntimeDeployment();

  // A child has the engine of its parent, and was looked up before it got here.
  if (params.turnSource?.kind === 'child')
    return { agent, engine: external ? 'legacy' : 'go-v1', replayOnly: false };
  const { db, userId, workspaceId } = deps;
  const owner = { db, userId, workspaceId };
  if (bound && topicId && !external && unsupportedRequest(params, agentConfig)) {
    const [released] = await deps.topicModel.releaseUnusedHarness(topicId);
    if (released) {
      stage.runFacts.invalidateTopic(topicId);
      return { agent, engine: 'legacy', replayOnly: false };
    }
  }
  const newTopic =
    !topic && opens
      ? await newTopicOutcome(owner, {
          agentConfig,
          groupId: params.appContext?.groupId,
          request: params,
          shareGate,
          starting: { model, provider },
        })
      : undefined;
  if ((bound && !external) || newTopic === 'chosen')
    return { agent, engine: 'go-v1', newTopic, replayOnly: false };

  // A lost reply must not turn the original Go command into a second send, also
  // after the default or the agent's kind changed. This check applies without
  // client-provided topic ids. A topic of the previous engine never ran one, and
  // neither did a server without the Go engine.
  const retryKey =
    opens && (bound || !topic) && readGoAgentRuntimeDeployment()
      ? directCommandId(params, resolvedAgentId, shareGate)
      : undefined;
  const replayOnly = retryKey ? await wasAccepted(owner, retryKey) : false;
  return { agent, engine: replayOnly ? 'go-v1' : 'legacy', newTopic, replayOnly };
};
