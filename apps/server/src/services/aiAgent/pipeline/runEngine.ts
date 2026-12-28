import { runsExternalAgent } from '@lobechat/const';
import { RequestTrigger } from '@lobechat/types';

import { opensOnGo } from '@/database/utils/agentEngine';
import { readLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { directCommandId } from '@/server/services/agentLoop/identity';
import { wasAccepted } from '@/server/services/agentLoop/start/command';

import type { RunFacts } from '../runFacts';
import type { InternalExecAgentParams } from '../types';
import type { ExecAgentTurnDeps } from './execTurn';
import { resolveRunAgent, type RunAgent } from './runInit';
import { resolveRunStartingModel } from './topicModelPin';

export interface RunEngine {
  agent: RunAgent;
  engine: 'go-v1' | 'legacy';
  /** The command was admitted before; only its first result may be returned. */
  replayOnly: boolean;
}

/**
 * Whether a run is a new user chat. A child, an evaluator or an internal
 * supervision run is not, so an agent's engine preference does not apply.
 */
const opensConversation = (params: InternalExecAgentParams) =>
  params.interactiveStart !== undefined ||
  params.batchStart ||
  !!params.shareGate ||
  !!params.loopSource ||
  (!params.parentOperationId &&
    !params.appContext?.isSubAgent &&
    !params.evalContext &&
    !params.evalRuntime &&
    (params.trigger === undefined ||
      params.trigger === RequestTrigger.Chat ||
      params.trigger === RequestTrigger.Cli ||
      params.trigger === RequestTrigger.Api ||
      params.trigger === RequestTrigger.Openapi));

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
 * A caller that brings its own tools answers their calls itself, which only the
 * previous engine waits for. A new topic goes there. A bound topic cannot, and
 * its turn is refused.
 */
export const resolveRunEngine = async (
  deps: ExecAgentTurnDeps,
  params: InternalExecAgentParams,
  stage: { runFacts: RunFacts; throwIfExecutionAborted: (stage: string) => Promise<void> },
): Promise<RunEngine> => {
  const agent = await resolveRunAgent(deps, params, stage);
  const { agentConfig, resolvedAgentId, shareGate } = agent;
  const topicId = params.appContext?.topicId;
  if (params.isolatedVisitorUserId || shareGate?.visitorScope)
    return { agent, engine: 'legacy', replayOnly: false };

  // Read an existing topic from the same user-scoped facts as its model pin.
  // Without the Go engine, a topic that is bound to it goes on with the previous one.
  const { model, topic } = await resolveRunStartingModel(deps, {
    agentConfig,
    modelOverride: params.model,
    providerOverride: params.provider,
    resolvedAgentId,
    runFacts: stage.runFacts,
    topicId,
  });
  const external = runsExternalAgent({ agencyConfig: agentConfig.agencyConfig, model });
  const bound = topic?.metadata?.harness === 'go-v1' && !!readLoopDeployment();
  const opens = opensConversation(params);

  // A child has the engine of its parent, and was looked up before it got here.
  if (params.loopSource?.kind === 'child')
    return { agent, engine: external ? 'legacy' : 'go-v1', replayOnly: false };
  if (
    !external &&
    (bound ||
      (!topic &&
        opens &&
        opensOnGo(agentConfig) &&
        !params.functionTools?.length))
  )
    return { agent, engine: 'go-v1', replayOnly: false };

  // A lost reply must not turn the original Go command into a second send, also
  // after the default or the agent's kind changed. This check applies without
  // client-provided topic ids. A topic of the previous engine never ran one, and
  // neither did a server without the Go engine.
  const retryKey =
    opens && (bound || !topic) && readLoopDeployment()
      ? directCommandId(params, resolvedAgentId, shareGate) : undefined;
  const { db, userId, workspaceId } = deps;
  const replayOnly = retryKey ? await wasAccepted({ db, userId, workspaceId }, retryKey) : false;
  return { agent, engine: replayOnly ? 'go-v1' : 'legacy', replayOnly };
};
