import { runsExternalAgent } from '@lobechat/const';
import type { AgentHarnessSetting, RolloutShare } from '@lobechat/const/harness';
import { chooseTopicHarness, isUndecidedTopic } from '@lobechat/const/harness';
import { isGoOperation } from '@lobechat/const/operationId';
import { RequestTrigger, type RunEngineNote } from '@lobechat/types';

import type { RoundHarness } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { branchHead, hasGoHistory } from '@/database/utils/turnBranch';
import { newTopicsClosed, openRollout } from '@/server/modules/GoAgentRuntime/admission';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { directCommandId } from '@/server/services/goAgentRuntime/identity';
import {
  concernsGo,
  drawRound,
  hadRound,
  nextEngineOf,
  readHarnessSetting,
  type TopicEngineFacts,
} from '@/server/services/goAgentRuntime/nextEngine';
import { wasAccepted } from '@/server/services/goAgentRuntime/start/command';
import {
  newTopicOutcome,
  rolloutObstacle,
  startsOnGo,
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
  /** A round of the previous engine in a topic the Go engine knows, see `leaveGo` of `TopicModel`. */
  leavesGo?: boolean;
  /** What to count once the run has opened a topic, see `countNewTopic`. */
  newTopic?: NewTopicOutcome;
  /**
   * Why the run has its engine, for its log line. A promise where finding out may need the database:
   * the run does not wait for that.
   */
  note?: Promise<RunEngineNote | undefined> | RunEngineNote;
  /** The command was admitted before; only its first result may be returned. */
  replayOnly: boolean;
  /** The share that brings an existing topic to the Go engine with this round. */
  rollout?: RolloutShare;
  /** What a round of the previous engine records in its topic. */
  round?: RoundHarness;
  /** What the agent of an existing topic says about engines. The topic is judged again once locked. */
  setting?: AgentHarnessSetting | null;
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

/** Whether a run carries the user's answer to calls of an earlier one. */
const isAnswer = (params: InternalExecAgentParams) =>
  !!(params.resumeApproval || params.resumeApprovals?.length || params.resumeToolResult);

/**
 * The round a run begins, as far as the rollout goes. None for a run that goes on with an earlier
 * one: an answer, another attempt at a reply, a message that steers a run or waited for its end, and
 * what LobeHub starts because a tool, a task or a check of that round is done. Nor for a round whose
 * engine was settled as it was sent, see `engineDecision`. A webhook, a schedule or a bot begins one
 * like a person does.
 */
export const newRoundOf = (
  params: InternalExecAgentParams,
  { anonymousId }: Pick<RunFacts, 'anonymousId'>,
) => {
  if (!opensConversation(params) || isAnswer(params) || params.resume) return;
  if (params.engineDecision) return;
  if (params.steer || params.legacySteerDelivery) return;
  // Everything that has no message of its own answers an earlier round, but for a deferred send.
  if (params.suppressUserMessage && params.turnSource?.kind !== 'scheduled') return;
  const { commandId, turnSource } = params;
  const userMessageId = params.clientIds?.userMessageId ?? params.persistedUserMessageId;
  // A child has no ID of its own, and begins none.
  const sourceId = turnSource && 'sourceId' in turnSource && turnSource.sourceId;
  return {
    key: sourceId || commandId || userMessageId || anonymousId(),
    userMessageId,
  };
};

/**
 * Whether a run belongs to one of the previous engine that is not over: it goes on with an answer,
 * works for its parent, or starts an operation that was reserved there. What was a matter of the Go
 * engine did not get here. A run with a source of its own is another round, such as the repair of
 * what its parent delivered.
 */
const goesOnWithLegacy = (params: InternalExecAgentParams) =>
  isAnswer(params) ||
  [params.turnSource ? undefined : params.parentOperationId, params.reservedOperationId].some(
    (id) => id && !isGoOperation(id),
  );

/** Whether a run starts an operation that was reserved on the Go engine, which this server has. */
const startsReservedOnGo = ({
  reservedOperationId,
}: Pick<InternalExecAgentParams, 'reservedOperationId'>) =>
  !!reservedOperationId && isGoOperation(reservedOperationId) && !!readGoAgentRuntimeDeployment();

/** Whether `resolveRunEngine` has to say which engine a run in an existing topic gets. */
export const mayRunOnGo = async (
  db: LobeChatDatabase,
  topic: TopicEngineFacts,
  params: InternalExecAgentParams,
  runFacts: RunFacts,
) =>
  startsReservedOnGo(params) ||
  params.engineDecision?.note?.by === 'draw_hit' ||
  (await concernsGo(db, topic, newRoundOf(params, runFacts)));

/**
 * Resolve the agent of a run and the engine that executes it.
 *
 * For an existing topic its agent and the topic itself say which engine it is, see
 * `chooseTopicHarness`, and the server whether it can have it, see `engineJudge`. A new one takes
 * the agent's default. An external agent (Claude Code, Codex, …) decides its own steps, so there is
 * no loop to run for it: it always takes the previous engine's path, also on a topic of the Go
 * engine, whose binding stays for the agents that need it. So does a turn isolated from the context
 * of its owner: only that engine keeps everything of the owner out of it. And so does one that its
 * visitor pays for: the Go engine takes the models, files and fees of a run from its owner. A round
 * that is not over keeps its engine, whatever was chosen since.
 *
 * What the Go engine cannot run (see `unsupportedRequest`) starts on the previous engine in a new
 * topic, and stays there in one that only its agent wants to move. A topic that is on the Go engine
 * does not go back by itself, and its turn is refused, unless nothing has been said in it: then it
 * was only created ahead of this turn.
 *
 * Where nobody chose an engine, topics draw for the Go engine: once as they are created, and then as
 * each later round begins, until a share brings them. A round of such a topic that the Go engine
 * cannot run takes the previous one, and the next goes back, because nobody asked for the engine that
 * cannot.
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
  const { model, provider, topic } = await resolveRunStartingModel(deps, {
    agentConfig,
    modelOverride: params.model,
    providerOverride: params.provider,
    resolvedAgentId,
    runFacts: stage.runFacts,
    topicId,
  });
  const external = runsExternalAgent({ agencyConfig: agentConfig.agencyConfig, model });

  // A child has the engine of its parent, and was looked up before it got here.
  if (params.turnSource?.kind === 'child')
    return { agent, engine: external ? 'legacy' : 'go-v1', replayOnly: false };
  const { db, userId, workspaceId } = deps;
  const owner = { db, userId, workspaceId };
  const asked = {
    agentConfig,
    groupId: params.appContext?.groupId,
    request: params,
    shareGate,
    starting: { model, provider },
  };
  const judged = (drawnAs?: string) => newTopicOutcome(owner, { ...asked, drawnAs });
  /** The run does not wait for this. A round the Go engine could not have had is none to compare. */
  const missed = (share: RolloutShare, percent: number, isDue = Promise.resolve(true)) =>
    Promise.all([isDue, rolloutObstacle(owner, asked)]).then(
      ([drew, reason]): RunEngineNote | undefined =>
        drew && !reason ? { by: 'draw_miss', percent, share } : undefined,
      () => undefined,
    );

  if (topic && topicId && !external) {
    const leavesGo = hasGoHistory(topic.metadata);
    // Without the Go engine there is nothing to choose, only something to forget once.
    if (!leavesGo && !readGoAgentRuntimeDeployment())
      return { agent, engine: 'legacy', leavesGo, replayOnly: false };

    const { threadId } = params.appContext ?? {};
    const setting =
      !topic.agentId || topic.agentId === resolvedAgentId
        ? (agentConfig.chatConfig ?? null)
        : ((await readHarnessSetting(db, topic.agentId)) ?? null);
    const brought = topic.metadata?.harnessUpgrade;
    const decided = params.engineDecision?.note;
    const onGo: RunEngine = {
      agent,
      engine: 'go-v1',
      // The topic keeps saying that a share brought it, also after its agent asked for the engine.
      note:
        chooseTopicHarness(setting, topic).by === 'rollout'
          ? (decided ?? { by: 'rollout', share: brought?.by as RolloutShare })
          : { by: 'chosen' },
      replayOnly: false,
      setting,
    };
    // So does a round that was given to the Go engine and waited for its device or its Channel.
    if (startsReservedOnGo(params)) return { ...onGo, note: decided ?? onGo.note };
    if (goesOnWithLegacy(params))
      return { agent, engine: 'legacy', leavesGo, note: decided, replayOnly: false };

    const begins = newRoundOf(params, stage.runFacts);
    const draw = begins && (await drawRound({ ...topic, id: topicId }, setting, begins));
    // A send that drew and then waited for a slot wrote nothing about it in the topic.
    const waitedAfterHit = decided?.by === 'draw_hit' && isUndecidedTopic(setting, topic);
    const isHit = waitedAfterHit
      ? !(await newTopicsClosed())
      : !!draw?.hit && (await hadRound(db, topicId, begins!));
    if (isHit && !(await rolloutObstacle(owner, asked)))
      return {
        ...onGo,
        note: decided ?? { by: 'draw_hit', percent: draw!.percent, share: 'existing-topics' },
        rollout: 'existing-topics',
      };
    const next = await nextEngineOf(db, topic, {
      setting,
      threadRanOnGo:
        threadId && leavesGo
          ? !!(await branchHead(db, { userId, workspaceId }, topicId, threadId))
          : undefined,
    });
    const byRollout = next.choice.by === 'rollout';
    if (next.engine === 'go-v1' && byRollout) {
      const fallback = await rolloutObstacle(owner, asked);
      if (!fallback) return onGo;
      if (leavesGo && (await wasTaken(params))) return { ...onGo, replayOnly: true };
      const [released] = await deps.topicModel.releaseUnusedHarness(topicId);
      if (released) {
        stage.runFacts.invalidateTopic(topicId);
        return { agent, engine: 'legacy', replayOnly: false };
      }
      return {
        agent,
        engine: 'legacy',
        leavesGo,
        note: {
          by: 'rollout_fallback',
          fallback,
          share: brought?.by as RolloutShare,
        },
        replayOnly: false,
      };
    }
    if (next.engine === 'go-v1') {
      const isMovedByAgent = next.choice.by === 'agent' && topic.metadata?.harness !== 'go-v1';
      if (isMovedByAgent) {
        if ((await judged()) === 'chosen') return onGo;
        return { agent, engine: 'legacy', leavesGo, replayOnly: false };
      }
      if (!unsupportedRequest(params, agentConfig)) return onGo;
      const [released] = await deps.topicModel.releaseUnusedHarness(topicId);
      if (!released) return onGo;
      stage.runFacts.invalidateTopic(topicId);
      return { agent, engine: 'legacy', replayOnly: false };
    }
    const replayOnly = leavesGo && (await wasTaken(params));
    return {
      agent,
      engine: replayOnly ? 'go-v1' : 'legacy',
      leavesGo,
      note:
        byRollout && next.kept
          ? {
              by: 'rollout_fallback',
              fallback: next.kept,
              share: brought?.by as RolloutShare,
            }
          : draw && !draw.hit
            ? missed('existing-topics', draw.percent, hadRound(db, topicId, begins!))
            : decided?.by === 'draw_miss'
              ? decided
              : undefined,
      replayOnly,
      round: next.round,
    };
  }

  const percent = !topic && opens ? (await openRollout())['new-topics'] : 0;
  // Repeated requests name the same topic, or are the same command.
  const newTopic =
    !topic && opens
      ? await judged(
          params.clientIds?.topicId ??
            newRoundOf(params, stage.runFacts)?.key ??
            stage.runFacts.anonymousId(),
        )
      : undefined;
  if (startsOnGo(newTopic))
    return {
      agent,
      engine: 'go-v1',
      newTopic,
      note:
        newTopic === 'rollout'
          ? { by: 'draw_hit', percent, share: 'new-topics' }
          : { by: 'chosen' },
      replayOnly: false,
    };
  const replayOnly = (!topic || hasGoHistory(topic.metadata)) && (await wasTaken(params));
  return {
    agent,
    engine: replayOnly ? 'go-v1' : 'legacy',
    newTopic,
    note:
      percent > 0 && !newTopic && isUndecidedTopic(agentConfig.chatConfig, asked)
        ? missed('new-topics', percent)
        : undefined,
    replayOnly,
  };

  // A lost reply must not turn the original Go command into a second send, also
  // after the default, the topic or the agent's kind changed. This check applies without
  // client-provided topic ids. A topic that never was on the Go engine has no such command, and
  // neither has a server without it.
  async function wasTaken(run: InternalExecAgentParams) {
    const retryKey =
      opens && readGoAgentRuntimeDeployment()
        ? directCommandId(run, resolvedAgentId, shareGate)
        : undefined;
    return retryKey ? wasAccepted(owner, retryKey) : false;
  }
};
