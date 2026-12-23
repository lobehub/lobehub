import { runsExternalAgent } from '@lobechat/const';
import { RequestTrigger } from '@lobechat/types';

import { readLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { hasPriorAdmission } from '@/server/services/agentLoop/admission';
import { directCommandId } from '@/server/services/agentLoop/identity';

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
 * An existing topic names its engine, a new one takes the agent's default. An
 * external agent (Claude Code, Codex, …) decides its own steps, so there is no
 * loop to run for it: it always takes the previous engine's path, also on a
 * topic bound to the Go engine, whose binding stays for the agents that need it.
 */
export const resolveRunEngine = async (
  deps: ExecAgentTurnDeps,
  params: InternalExecAgentParams,
  stage: { runFacts: RunFacts; throwIfExecutionAborted: (stage: string) => Promise<void> },
): Promise<RunEngine> => {
  const agent = await resolveRunAgent(deps, params, stage);
  const { agentConfig, resolvedAgentId, shareGate } = agent;
  const topicId = params.appContext?.topicId;

  // Read an existing topic from the same user-scoped facts as its model pin.
  // A bound topic stays bound even if its deployment goes offline.
  const { model, topic } = await resolveRunStartingModel(deps, {
    agentConfig,
    modelOverride: params.model,
    providerOverride: params.provider,
    resolvedAgentId,
    runFacts: stage.runFacts,
    topicId,
  });
  const external = runsExternalAgent({ agencyConfig: agentConfig.agencyConfig, model });
  const bound = topic?.metadata?.harness === 'go-v1';
  const opens = opensConversation(params);

  if (params.loopSource?.kind === 'child') return { agent, engine: 'go-v1', replayOnly: false };
  if (
    !external &&
    (bound || (!topic && opens && agentConfig.chatConfig?.newTopicHarness === 'go-v1'))
  )
    return { agent, engine: 'go-v1', replayOnly: false };

  // A lost reply must not turn the original Go command into a second send, also
  // after the default or the agent's kind changed. This check applies without
  // client-provided topic ids. A topic of the previous engine never ran one.
  const retryKey =
    opens && (bound || !topic) ? directCommandId(params, resolvedAgentId, shareGate) : undefined;
  const replayOnly = retryKey
    ? await hasPriorAdmission(deps, retryKey, readLoopDeployment()?.LOOP_DEPLOYMENT_ID)
    : false;
  return { agent, engine: replayOnly ? 'go-v1' : 'legacy', replayOnly };
};
