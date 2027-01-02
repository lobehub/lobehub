import { runsExternalAgent } from '@lobechat/const';
import {
  type AgentHarnessSetting,
  rolloutChange,
  type RolloutShare,
} from '@lobechat/const/harness';
import { buildSentAt } from '@lobechat/prompts';
import type { ExecAgentResult, RunEngineNote } from '@lobechat/types';
import { shareSpendOrigin } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { TRPCError } from '@trpc/server';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { isFirstRequestLeftToAgentRuntime } from '@/business/server/agent-run/agentRuntimeFirstRequest';
import { areHostKeysInAgentRuntimeRedis } from '@/business/server/agent-run/agentRuntimeHostStore';
import {
  agentRuntimeSourceCheck,
  type SourceCheckBy,
} from '@/business/server/agent-run/agentRuntimeSourceCheck';
import { startAgentRunMeter } from '@/business/server/agent-run/runMeter';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { sourceBinding } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import { type BranchHead, branchHead, initialBranch } from '@/database/utils/turnBranch';
import {
  type GoAgentRuntimeDeployment,
  requireGoAgentRuntimeDeployment,
} from '@/server/modules/GoAgentRuntime/configuration';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import { toRunMeterStart } from '@/server/services/agentRuntime/CompletionLifecycle/runMeter';
import { parseSerializedHooks } from '@/server/services/agentRuntime/hooks';
import { signalRunMeter } from '@/server/services/agentRuntime/runMeterReport';
import { shouldUseAgentS3Tracing } from '@/server/services/agentRuntime/snapshotStore';
import type { ExecAgentTurnDeps } from '@/server/services/aiAgent/pipeline/execTurn';
import {
  bindRunFee,
  claimRunFee,
  type RunFeeClaim,
  shouldHoldRunFee,
} from '@/server/services/aiAgent/pipeline/runFee';
import type { RunAgent } from '@/server/services/aiAgent/pipeline/runInit';
import {
  bindRunSlot,
  claimRunSlot,
  resolveRunSlotPolicy,
  type RunSlotClaim,
} from '@/server/services/aiAgent/pipeline/runSlot';
import {
  assertTopicNotQueuedForRunSlot,
  enqueueRunForSlot,
  isQueueableRunStart,
} from '@/server/services/aiAgent/pipeline/runSlotQueue';
import { resolveRunStartingModel } from '@/server/services/aiAgent/pipeline/topicModelPin';
import { setupTurn } from '@/server/services/aiAgent/pipeline/turnSetup';
import type { RunFacts } from '@/server/services/aiAgent/runFacts';
import { resolveSentAt } from '@/server/services/aiAgent/sentAt';
import { assertAgentRelayHop } from '@/server/services/aiAgent/sourceAttribution';
import { whileTopicBusy } from '@/server/services/aiAgent/topicStartReservation';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { announceRunChange } from '@/server/services/realtime/runNotices';
import { redisService } from '@/server/services/redis';
import { ENGINE_REDIS, hasEngineRedis } from '@/server/services/redis/agentRuntimeHost';
import { countNewTopic, type NewTopicOutcome } from '@/server/utils/agentRuntimeHostObservation';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';
import { timePart } from '@/server/utils/workTimings';

import { GoAgentRuntimeRefusedError } from '../admissionError';
import { verifyFiles } from '../attachments';
import type { HostOperation } from '../host/operation';
import { registerLocalHooks } from '../hostHooks';
import { namedRows } from '../identity';
import { requestFields } from '../operationFields';
import { logWhenSlow, slowAcceptMs } from '../slowWork';
import { allowedParent, createTurnThread, readThread } from '../threadScope';
import { archiveRoot } from '../traceDestination';
import { isTurn } from '../turn/identity';
import { turnServices } from '../turn/services';
import { endUnstarted } from '../turn/unstarted';
import { planVerification } from '../verificationPlan';
import { requireWakeSource } from '../webhook';
import { askOf, sealAsk } from './ask';
import { requireHistory, reserveBranch } from './branch';
import type { RunSource } from './collect';
import { type Command, commandOf, forgetName, nameTurn, startedTurn } from './command';
import { followUpSettingsOf } from './followUpSettings';
import { type AcceptedTurn, acceptedTurn, launch } from './launch';
import { lockTopic, requireFreeThread } from './occupancy';
import { callerHooks } from './request';
import { mayUseOwnComputers } from './shareVisitor';
import { newTopicHarness, unsupportedRequest } from './support';

export interface AcceptInput {
  agent: RunAgent;
  deployment?: GoAgentRuntimeDeployment;
  /** What to count if the turn opens a topic, see `countNewTopic`. */
  newTopic?: NewTopicOutcome;
  /** Why this engine has the turn. Only logged. */
  note?: RunEngineNote;
  operationTaskId?: string;
  /** Only the first result of this command may be returned. */
  replayOnly?: boolean;
  /** The share that brings an existing topic here with this turn. */
  rollout?: RolloutShare;
  runFacts: RunFacts;
  runFee: RunFeeClaim;
  runSlot: RunSlotClaim;
  /** What the agent of an existing topic says about engines. */
  setting?: AgentHarnessSetting | null;
  throwIfExecutionAborted: (stage: string) => Promise<void>;
}

interface Accepted {
  createdThreadId?: string;
  openedTopic?: boolean;
  operation: HostOperation;
  /** Missing for a turn that was accepted before. */
  source?: RunSource;
}

const threadFenceWaitMs = 3000;

function unsupported(message = 'This conversation does not support the request.'): never {
  throw new GoAgentRuntimeRefusedError(message);
}

function conflict(
  message = 'The command or conversation is already owned by another turn.',
): never {
  throw new TRPCError({ code: 'CONFLICT', message });
}

/** Requests the engine has no turn for. They are refused before anything is written. */
function requireSupported(params: InternalExecAgentParams, agent: RunAgent) {
  const { appContext, commandId, historyRev, turnSource, reservedOperationId } = params;
  // The answer to a card goes to the turn that asked.
  if (
    params.approvalResolutionRequestId ||
    params.resumeApproval ||
    params.resumeApprovals?.length ||
    params.resumeToolResult
  )
    unsupported('This answer belongs to a turn that is not running any more.');
  const reason = unsupportedRequest(params, agent.agentConfig);
  if (reason) unsupported(reason);
  if (
    (commandId?.length ?? 0) > 512 ||
    (historyRev !== undefined && (!Number.isSafeInteger(historyRev) || historyRev < 0)) ||
    (reservedOperationId && !isTurn(reservedOperationId)) ||
    (turnSource && !turnSource.sourceId) ||
    (appContext?.threadId && !appContext.topicId)
  )
    unsupported();
  if (turnSource?.kind === 'webhook') requireWakeSource(turnSource, params);
}

const readOperation = async (db: LobeChatDatabase, turnId: string) => {
  const [operation] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
  return operation as HostOperation | undefined;
};

/** Self-learning runs work for the agent they review, not for the one that runs. */
const rowAgentOf = ({ appContext }: InternalExecAgentParams, { resolvedAgentId }: RunAgent) =>
  appContext?.agentSignal?.agentId ?? resolvedAgentId;

/** The first result of a repeated command. */
function replay(
  operation: HostOperation,
  owner: { userId: string; workspaceId?: string },
  params: InternalExecAgentParams,
  agent: RunAgent,
  command: Command,
): Accepted {
  const { appContext } = params;
  if (
    operation.userId !== owner.userId ||
    (operation.workspaceId ?? undefined) !== owner.workspaceId ||
    operation.agentId !== rowAgentOf(params, agent) ||
    !operation.topicId ||
    acceptedTurn(operation)?.commandDigest !== command.digest
  )
    conflict();
  const createdThreadId =
    !appContext?.threadId && appContext?.newThread ? operation.threadId : undefined;
  return { createdThreadId: createdThreadId ?? undefined, operation };
}

/**
 * An idle row a server entry point wrote for exactly this turn. What the run is
 * recorded as is only known now: a channel answers with a shared agent as a share.
 */
function requireReservation(
  reserved: HostOperation | undefined,
  { userId, workspaceId }: { userId: string; workspaceId?: string },
  params: InternalExecAgentParams,
  agentId: string,
) {
  if (
    reserved?.status !== 'idle' ||
    reserved.userId !== userId ||
    reserved.agentId !== agentId ||
    reserved.topicId !== params.appContext?.topicId ||
    (reserved.workspaceId ?? undefined) !== workspaceId
  )
    conflict();
  return reserved;
}

/** A message a client names has to be part of the conversation it is sent to. */
async function verifyParent(
  db: LobeChatDatabase,
  { userId, workspaceId }: { userId: string; workspaceId?: string },
  { appContext, parentMessageId }: InternalExecAgentParams,
) {
  if (!parentMessageId) return;
  if (!appContext?.topicId) unsupported();
  const thread = appContext.threadId
    ? await readThread(db, { userId, workspaceId }, appContext.topicId, appContext.threadId)
    : undefined;
  const [parent] = await db
    .select({ id: messages.id, threadId: messages.threadId })
    .from(messages)
    .where(
      and(
        eq(messages.id, parentMessageId),
        notTrashed(messages.isDeleted),
        eq(messages.topicId, appContext.topicId),
        workspaceId
          ? eq(messages.workspaceId, workspaceId)
          : and(eq(messages.userId, userId), isNull(messages.workspaceId)),
      ),
    );
  if (!parent || !allowedParent(parent, appContext.threadId, thread)) unsupported();
}

/** The run is measured from here on. That must never keep it from running. */
const startMeter = (
  { id, metadata, provider, trigger, userId, workspaceId, ...row }: HostOperation,
  continuesOperationId: string | undefined,
) =>
  startAgentRunMeter(
    toRunMeterStart(
      {
        agentId: row.agentId,
        continuesOperationId,
        metadata: metadata ?? undefined,
        model: row.model,
        operationId: id,
        parentOperationId: row.parentOperationId,
        provider: provider ?? undefined,
        taskId: row.taskId,
        topicId: row.topicId,
        trigger: trigger ?? undefined,
      },
      { userId, workspaceId: workspaceId ?? undefined },
    ),
  ).catch((error) => {
    turnLog.error('The start of a turn could not be metered', { error, operationId: id });
  });

/** Takes a turn over: its rows are written, and the engine gets it afterwards. */
export const acceptTurn = (
  deps: ExecAgentTurnDeps,
  asked: InternalExecAgentParams,
  input: AcceptInput,
): Promise<ExecAgentResult> =>
  logWhenSlow(
    'A turn was accepted slowly',
    slowAcceptMs,
    () => accept(deps, asked, input),
    (result) => ({ operationId: result?.operationId }),
  );

async function accept(
  deps: ExecAgentTurnDeps,
  asked: InternalExecAgentParams,
  input: AcceptInput,
): Promise<ExecAgentResult> {
  const { db, userId, workspaceId } = deps;
  const owner = { userId, workspaceId };
  const { agent, runFacts, runFee, runSlot } = input;
  const { agentConfig, resolvedAgentId } = agent;
  // A child has the models of a device run by the client of its parent.
  const llmExecutor = await timePart('llmExecutor', () =>
    deps.agentRuntimeService.resolveLlmExecutor(asked.llmExecutor, asked.parentOperationId),
  );
  const params = { ...asked, llmExecutor };
  requireSupported(params, agent);
  const deployment = requireGoAgentRuntimeDeployment(input.deployment);
  const command = commandOf(owner, params, resolvedAgentId, input.operationTaskId);

  const earlier = await timePart('earlierTurn', () => startedTurn(db, command));
  if (earlier && acceptedTurn(earlier))
    return resultOf(replay(earlier, owner, params, agent, command));
  if (input.replayOnly) conflict();

  const topicId = params.appContext?.topicId;
  const readStart = () =>
    timePart('startingModel', () =>
      resolveRunStartingModel(deps, {
        agentConfig,
        modelOverride: params.model,
        providerOverride: params.provider,
        resolvedAgentId,
        runFacts,
        topicId,
      }),
    );
  const { model, provider } = await readStart();
  if (!model || !provider || runsExternalAgent({ agencyConfig: agentConfig.agencyConfig, model }))
    unsupported();
  const agentSender =
    params.agentSender ??
    (await timePart('sourceAgent', () =>
      deps.resolveSourceAgentSnapshot(resolvedAgentId, params.sourceOperationId),
    ));
  assertAgentRelayHop(agentSender);

  // First, because the run it takes over from holds a slot as well.
  const { appContext, historyRev } = params;
  let tookOver = false;
  let repeated: HostOperation | undefined;
  await timePart('liveRun', () =>
    deps.retireLiveRun(params, runFacts, async (running) => {
      // The same request got here first, and what runs is its own turn.
      const own = await startedTurn(db, command);
      if (own && acceptedTurn(own)) repeated = own;
      if (repeated) return false;
      const head =
        topicId && (appContext?.threadId || !appContext?.newThread)
          ? await branchHead(db, owner, topicId, appContext?.threadId)
          : undefined;
      requireHistory(head ?? initialBranch(), { historyRev, tookOver });
      tookOver ||= head?.activeTurnId === running;
      return true;
    }),
  );
  if (repeated) return resultOf(replay(repeated, owner, params, agent, command));
  // Which may have changed the topic.
  const { topic } = await readStart();
  assertTopicNotQueuedForRunSlot(topic, params);
  // Before the turn writes any row: a refused send leaves nothing behind.
  const slotOutcome = await timePart('runSlot', () =>
    claimRunSlot(runSlot, {
      allowQueue: isQueueableRunStart(params),
      heldBy: params.runSlotHolderId,
      owner: { userId, workspaceId },
      policy: resolveRunSlotPolicy(params, { agentConfig, workspaceId }),
    }),
  );
  if (slotOutcome === 'queue') {
    let queuedParams = params;
    if (!params.appContext?.threadId && params.appContext?.newThread) {
      const createdThreadId = await createTurnThread(db, owner, params);
      queuedParams = {
        ...params,
        appContext: { ...params.appContext, threadId: createdThreadId },
        createdThreadId,
      };
    }
    return enqueueRunForSlot(deps, queuedParams, {
      agentConfig,
      agentSlug: agent.agentSlug,
      conversationAgentId: agent.conversationAgentId,
      engineNote: input.note,
      forGoEngine: true,
      newTopic: input.newTopic,
      resolvedAgentId,
      reusedTopic: topic,
      runFacts,
      runOwner: { userId, workspaceId },
      throwIfExecutionAborted: input.throwIfExecutionAborted,
    });
  }
  await timePart('runFee', () =>
    claimRunFee(runFee, {
      ...(agent.shareGate && shareSpendOrigin(agent.shareGate)),
      hold: shouldHoldRunFee(params, { workspaceId }),
      model,
      provider,
      userId,
    }),
  );
  const threadId = params.appContext?.threadId;
  // The previous engine starts a run on a thread only while it holds this.
  const fence = `turn-start-${nanoid()}`;
  const fenced =
    threadId && params.turnSource?.kind !== 'child' && !params.threadStartFenceHeld
      ? await timePart('threadFence', () =>
          redisService.threadStartFence.acquire(threadId, fence, threadFenceWaitMs),
        )
      : undefined;
  if (fenced === 'busy') conflict('Another run is starting in this thread.');

  // The transaction asks for them again, when a pool of one has no connection left.
  await timePart('userSettings', () => runFacts.userSettings(agent.shareGate?.visitorUserId)).catch(
    () => {},
  );

  const engineBuildsFirst = await isFirstRequestLeftToAgentRuntime();
  const sourceCheckBy = await agentRuntimeSourceCheck();
  const keysInEngineRedis = hasEngineRedis() && (await areHostKeysInAgentRuntimeRedis());

  let afterCommit: (() => unknown)[] = [];
  let accepted: Accepted | undefined;
  let named: Awaited<ReturnType<typeof nameTurn>> | undefined;
  // Which turn it is comes before where it has its keys.
  const store = turnServices(db, deployment).stores.main;
  try {
    const turn = await timePart('name', () =>
      nameTurn(store, command, {
        agentId: resolvedAgentId,
        topicId: topicId ?? params.clientIds?.topicId,
      }),
    );
    named = turn;
    accepted = await timePart('write', () =>
      whileTopicBusy(() => {
        afterCommit = [];
        return write(deps, params, {
          ...input,
          afterCommit,
          agentSender,
          command,
          deployment,
          engineBuildsFirst,
          keysInEngineRedis,
          named: turn,
          sourceCheckBy,
          starting: { model, provider },
          tookOver,
          topic,
        });
      }),
    );
  } finally {
    // It expires by itself, and what became of the turn does not depend on it. A
    // request that failed leaves the name to the one it has it from.
    if (accepted || named?.isOwn)
      await forgetName(store, command).catch((error) =>
        console.error('[GoAgentRuntime] The name of a turn could not be given up', error),
      );
    if (fenced === 'held') await redisService.threadStartFence.release(threadId!, fence);
  }
  const { openedTopic, operation, source } = accepted;
  // Another request of the same command came first, and has its own fee and slot.
  if (!source) return resultOf(accepted);
  announceRunChange({ db, operationId: operation.id, userId, workspaceId });
  if (openedTopic) countNewTopic(input.newTopic);
  const turnId = operation.id;
  runSlot.handedOff = true;
  runFee.handedOff = true;

  // Awaited before anything can report a sign of life or the end.
  const metered = startMeter(operation, params.approvalSourceOperationId);

  const hooks = callerHooks(params);
  registerLocalHooks(turnId, hooks);
  try {
    await params.onOperationCreated?.(turnId);
  } catch (error) {
    await metered;
    await endUnstarted(db, turnId, turnServices(db, deployment).report, {
      failure: {
        message: error instanceof Error ? error.message : 'Unknown error starting agent',
      },
    });
    throw error;
  }
  // All rows are committed. The steps of the previous engine or an advance of a goal can start a
  // turn long before their request ends, and the turn does not wait for that.
  const startEarly = { startEarly: true };
  for (const work of afterCommit) afterUnscoped(work, startEarly);
  afterUnscoped(async () => {
    await metered;
    await signalRunMeter({ operationId: turnId, state: 'working', userId });
    // The plan has to be there before the turn can end.
    await planVerification(db, operation).catch((error) =>
      turnLog.error('The verification of a turn could not be planned', {
        error,
        operationId: turnId,
      }),
    );
    await launch(
      db,
      deployment,
      operation,
      source,
      hooks.map(({ type }) => type),
    );
  }, startEarly);
  return resultOf(accepted);
}

interface WriteInput extends AcceptInput {
  afterCommit: (() => unknown)[];
  agentSender: InternalExecAgentParams['agentSender'];
  command: Command;
  deployment: GoAgentRuntimeDeployment;
  /** See `AcceptedTurn.firstRequestBy`. */
  engineBuildsFirst: boolean;
  /** Of a turn without a parent. See `AcceptedTurn.hostStore`. */
  keysInEngineRedis: boolean;
  /** The turn, and the topic it opens when it has none yet. */
  named: Awaited<ReturnType<typeof nameTurn>>;
  /** See `AcceptedTurn.sourceCheckBy`. */
  sourceCheckBy: SourceCheckBy;
  starting: { model: string; provider: string };
  tookOver: boolean;
  topic: Awaited<ReturnType<typeof resolveRunStartingModel>>['topic'];
}

/** The messages, the operation and the mark on the conversation, all or nothing. */
const write = async (
  deps: ExecAgentTurnDeps,
  request: InternalExecAgentParams,
  input: WriteInput,
): Promise<Accepted> => {
  const { userId, workspaceId } = deps;
  const owner = { userId, workspaceId };
  const { agent, command, deployment, operationTaskId, runFee, runSlot, starting } = input;
  const { agentConfig, resolvedAgentId, shareGate } = agent;
  const { turnId } = input.named;
  const { evalContext, turnSource } = request;
  const child = turnSource?.kind === 'child' ? turnSource : undefined;
  // It speaks in the conversation of its supervisor, which waits for it.
  const supervisor = request.topicStartOwnerOperationId;

  return deps.db.transaction(async (tx) => {
    const db = tx as unknown as LobeChatDatabase;
    // Holds back the same command before there is a row to lock. Each request may
    // have an ID of its own in mind, so only the key of the command will do.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${command.key}, 0))`);
    const existing = await startedTurn(db, command, true);
    if (existing && acceptedTurn(existing)) return replay(existing, owner, request, agent, command);
    const reserved = request.reservedOperationId
      ? requireReservation(existing, owner, request, resolvedAgentId)
      : undefined;
    const parent = child && (await readOperation(db, child.parentTurn));
    // A child speaks for whom its parent speaks for.
    const { channelBinding } = (reserved ?? parent)?.appContext ?? {};

    // Again, on what is stored now.
    if (workspaceId)
      await assertCanUseWorkspaceAgent({
        agentId: resolvedAgentId,
        db,
        groupId: request.appContext?.groupId,
        userId,
        workspaceId,
      });
    const includeShareVisitor = deps.topicModel.includesShareVisitors;
    const topicModel = new TopicModel(db, userId, workspaceId, undefined, { includeShareVisitor });
    const messageModel = new MessageModel(db, userId, workspaceId, undefined, {
      includeShareVisitor,
    });
    const { runFacts } = input;

    let { appContext, createdThreadId } = request;
    const newThread = !appContext?.threadId && appContext?.newThread;
    if (appContext?.topicId)
      await lockTopic(db, owner, topicModel, request, {
        binding: channelBinding,
        mainSpine: !appContext.threadId && !newThread && !child && !supervisor,
        rollout: input.rollout,
        setting: input.setting,
      });
    if (newThread) {
      createdThreadId = await createTurnThread(db, owner, request);
      appContext = { ...appContext, threadId: createdThreadId };
    } else if (appContext?.threadId && !child)
      await requireFreeThread(db, owner, appContext.threadId, request);
    const params = { ...request, appContext, createdThreadId, shareGate };
    if (!child && !supervisor) await verifyParent(db, owner, params);
    await verifyFiles(db, { ...owner, agentShare: shareGate }, params.fileIds);

    const turn = await setupTurn(
      {
        afterCommit: (work) => input.afterCommit.push(work),
        db,
        messageModel,
        newTopicHarness: newTopicHarness(input.newTopic),
        operationId: turnId,
        queuedEntryIds: params.queuedEntryIds,
        runFacts,
        topicModel,
        userId,
        workspaceId,
      },
      {
        agentConfig,
        agentSender: input.agentSender,
        agentSlug: agent.agentSlug,
        appContext,
        assistantAgentId: agent.assistantAgentId,
        attachedFileIds: params.fileIds,
        botContext: params.botContext,
        botSender: params.botSender,
        clientIds: {
          ...namedRows(params),
          topicId: input.named.topicId,
        },
        continuationAssistantId: params.reservedAssistantMessageId,
        conversationAgentId: agent.conversationAgentId,
        createdThreadId,
        cronJobId: params.cronJobId,
        extensions: params.extensions,
        externalOrigin: params.externalOrigin,
        files: params.files,
        hasMentionedAgents: !appContext?.groupId && !!params.mentionedAgents?.length,
        modelOverride: params.model,
        openedByTopicId: params.openedByTopicId,
        operationTaskId,
        parentMessageId: params.parentMessageId,
        persistedUserMessageId:
          params.suppressUserMessage &&
          !params.resume &&
          params.persistedUserMessageId === params.parentMessageId
            ? params.persistedUserMessageId
            : undefined,
        prompt: params.prompt,
        providerOverride: params.provider,
        requestedDeviceId: params.deviceId,
        requireDevice: params.requireDevice,
        reservedOperationId: params.reservedOperationId,
        resolvedAgentId,
        resume: params.resume,
        reusedTopic: input.topic,
        runFromHistory: !!params.resume || !!params.suppressUserMessage,
        selectedSkillIds: params.selectedSkillIds,
        selectedToolIds: params.selectedToolIds,
        sentAt: evalContext?.sessionDate
          ? Promise.resolve(
              buildSentAt(new Date(evalContext.sessionDate), evalContext.timezone ?? 'UTC'),
            )
          : resolveSentAt(
              () => runFacts.userSettings(shareGate?.visitorUserId),
              params.sentAt ?? new Date(),
            ),
        shareGate,
        sourceDeviceId: params.sourceDeviceId,
        steer: params.steer,
        throwIfExecutionAborted: input.throwIfExecutionAborted,
        title: params.title,
        trigger: params.trigger,
        userMessage: params.userMessage,
        webhookThread: params.webhookThread,
      },
    );
    // The topic was switched to another model after the fee was held for this one.
    if (turn.isHeteroAgent || turn.model !== starting.model || turn.provider !== starting.provider)
      conflict('The model of the conversation changed. Retry this send.');
    const { topicId } = turn;
    const threadId = appContext?.threadId ?? undefined;
    const rowAgentId = rowAgentOf(params, agent);
    const startedAt = new Date();

    const running = {
      assistantMessageId: turn.assistantMessageId,
      operationId: turnId,
      scope: appContext?.scope ?? undefined,
      startedAt: startedAt.toISOString(),
    };
    let branch: BranchHead | null | undefined;
    if (supervisor) {
      const attached = await topicModel.appendRunningOperationChild(topicId, supervisor, {
        ...running,
        orchestrationRole: appContext?.orchestrationRole,
        threadId,
      });
      if (!attached) conflict('Group supervisor finished before this member could start.');
      branch = await branchHead(db, owner, topicId);
      if (!branch) conflict();
    } else
      branch = await reserveBranch(
        db,
        owner,
        topicId,
        turnId,
        threadId,
        { ...params, tookOver: input.tookOver },
        threadId
          ? undefined
          : async (next) => {
              // One write takes the branch and shows the topic as running.
              const [saved] = await topicModel.updateMetadata(
                topicId,
                {
                  runningOperation: {
                    ...running,
                    engine: 'go-v1',
                    generation: next.generation,
                    heteroType: null,
                    turnId,
                  },
                },
                { turnBranch: next, status: 'running' },
              );
              return !!saved;
            },
      );

    const source: RunSource = {
      agent,
      deps,
      inherited: child?.inherited,
      operationId: turnId,
      operationTaskId,
      params: { ...params, appContext: { ...appContext, topicId } },
      rootAgentId: child?.rootAgentId,
      runFacts: input.runFacts,
      throwIfExecutionAborted: input.throwIfExecutionAborted,
      turn,
    };
    const accepted: AcceptedTurn = {
      agentShare: shareGate && {
        agentId: shareGate.agentId,
        canUseDevice: mayUseOwnComputers(shareGate),
        shareId: shareGate.shareId,
        visitorUserId: shareGate.visitorUserId,
      },
      ask: await sealAsk(deployment, turnId, askOf(source)),
      assistantMessageId: turn.assistantMessageId,
      billingAgentId: child?.rootAgentId ?? resolvedAgentId,
      branchId: branch.id,
      causeId: command.id ?? turnId,
      commandDigest: command.digest,
      deploymentId: deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
      engineNote: input.note,
      ...(input.engineBuildsFirst && { firstRequestBy: 'engine' as const }),
      followUpSettings: followUpSettingsOf(params, !!shareGate),
      generation: branch.generation,
      historyRev: branch.historyRev,
      hostStore: child
        ? parent && acceptedTurn(parent)?.hostStore
        : input.keysInEngineRedis
          ? ENGINE_REDIS
          : undefined,
      parentDispatchId: child?.dispatchId,
      ...(input.sourceCheckBy !== 'host' && { sourceCheckBy: input.sourceCheckBy }),
      stopAtMs: child?.stopAtMs,
      tracePolicy: shouldUseAgentS3Tracing() ? 'full' : 'off',
      traceRef: archiveRoot(JSON.stringify([workspaceId ?? null, userId]), turnId),
      trigger: params.trigger,
    };
    const { timeLimitMs } = params;
    const hooks = parseSerializedHooks(
      callerHooks(params).flatMap(({ id, matcher, type, webhook }) =>
        webhook ? [{ id, matcher, type, webhook }] : [],
      ),
    );
    const memberBridge = params.hooks?.find(({ id }) => id === 'group-member-bridge')?.webhook
      ?.body;
    const fields = requestFields(params, turnId, turn.topicEditingGroupId);
    const values = {
      agentId: rowAgentId,
      appContext: {
        ...fields.appContext,
        ...(channelBinding && { channelBinding }),
        editingAgentId: appContext?.scope === 'agent_builder' ? turn.editingAgentId : undefined,
        sourceBinding: sourceBinding({ ...owner, agentId: rowAgentId, threadId, topicId }),
        sourceMessageId: turn.userMessageId ?? params.parentMessageId,
      },
      chatGroupId: appContext?.groupId,
      id: turnId,
      llmCalls: 0,
      maxSteps: fields.maxSteps,
      metadata: {
        ...reserved?.metadata,
        ...fields.metadata,
        ...(hooks.length > 0 && { _hooks: hooks }),
        ...(memberBridge && { groupMemberBridge: memberBridge }),
        // Where the request came from, for those who judge the spending of the turn.
        clientIp: params.clientIp,
        userAgent: params.userAgent,
        lineage: {
          isSubAgent: appContext?.isSubAgent,
          orchestrationRole: appContext?.orchestrationRole,
          parentOperationId: params.parentOperationId,
          progressAnchor: appContext?.subAgentProgress,
          rootAgentId: params.parentOperationId ? child?.rootAgentId : resolvedAgentId,
        },
        turn: accepted,
        ...(timeLimitMs &&
          timeLimitMs > 0 && {
            timeLimit: {
              deadline: new Date(startedAt.getTime() + timeLimitMs).toISOString(),
              timeoutMs: timeLimitMs,
            },
          }),
      },
      model: turn.model,
      modelRuntimeConfig: { model: turn.model, provider: turn.provider },
      parentOperationId: params.parentOperationId,
      provider: turn.provider,
      startedAt,
      status: 'running' as const,
      stepCount: 0,
      taskId: operationTaskId,
      threadId,
      toolCalls: 0,
      topicId,
      trigger: params.trigger,
      userId,
      workspaceId,
    };
    // The lock on the reserved row keeps it from being given up meanwhile.
    const [operation] = await (reserved
      ? tx.update(agentOperations).set(values).where(eq(agentOperations.id, turnId)).returning()
      : tx.insert(agentOperations).values(values).returning());
    if (turnSource?.kind === 'webhook')
      await turnSource.accept(db, turnId, { ...owner, agentId: resolvedAgentId, topicId });

    await bindRunSlot(runSlot, turnId);
    await bindRunFee(runFee, turnId);
    return {
      createdThreadId,
      openedTopic: turn.createdTopic,
      operation: operation as HostOperation,
      source,
    };
  });
};

function resultOf({ createdThreadId, operation }: Accepted): ExecAgentResult {
  const { appContext, createdAt, id, topicId } = operation;
  const { assistantMessageId, engineNote, generation, historyRev } = acceptedTurn(operation)!;
  return {
    agentId: operation.agentId!,
    assistantMessageId,
    autoStarted: true,
    createdAt: createdAt.toISOString(),
    ...(createdThreadId && { createdThreadId }),
    engine: 'go-v1',
    generation,
    // Whoever shows the topic does not know yet what the turn recorded in it.
    ...(engineNote?.by === 'draw_hit' &&
      engineNote.share && { harnessUpgrade: rolloutChange(engineNote.share, createdAt) }),
    heteroType: null,
    historyRev,
    message: 'Operation accepted',
    operationId: id,
    status: 'created',
    success: true,
    timestamp: createdAt.toISOString(),
    topicId: topicId!,
    turnId: id,
    userMessageId: appContext?.sourceMessageId ?? '',
  };
}
