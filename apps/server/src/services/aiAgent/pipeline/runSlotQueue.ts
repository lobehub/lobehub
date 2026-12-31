import type { LobeChatDatabase } from '@lobechat/database';
import type { ExecAgentResult, RunEngineNote, WaitingRunSlotRun } from '@lobechat/types';
import { ChatErrorType, parseTopicScheduledRun, RequestTrigger } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';

import { MessageModel } from '@/database/models/message';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import type { AgentConfigWithId } from '@/server/services/agent';
import {
  acquireAgentRunSlot,
  type AgentRunSlotOwner,
  cancelRunSlotWaiter,
  registerRunSlotWaiter,
  releaseAgentRunSlot,
} from '@/server/services/agentRuntime/runSlots';
import {
  topicQueueSlotHolder,
  WAITING_RUN_SLOT_RECHECK_MS,
  wakeQueuedRunTopic,
} from '@/server/services/agentRuntime/runSlotWake';
import { newTopicHarness } from '@/server/services/goAgentRuntime/start/support';
import { countNewTopic, type NewTopicOutcome } from '@/server/utils/agentRuntimeHostObservation';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import type { RunFacts } from '../runFacts';
import { resolveSentAt } from '../sentAt';
import type { InternalExecAgentParams } from '../types';
import type { ExecAgentTurnDeps } from './execTurn';
import { setupTurn } from './turnSetup';

const log = debug('lobe-server:ai-agent-service:run-slot-queue');

/**
 * Only a fresh interactive main-branch user send may park as a queued topic
 * waiting for a concurrency slot. Orchestrated runs (sub-agents, group
 * members, bots, cron, Channels, share visitors) and sub-thread turns (which
 * do not own the parent topic's `status` / `runningOperation` reconnect slot)
 * either ride their parent's slot or manage their own queue.
 */
export const isQueueableRunStart = (params: InternalExecAgentParams): boolean =>
  params.interactiveStart === true &&
  !params.shareGate &&
  !params.parentOperationId &&
  !params.reservedOperationId &&
  !params.topicStartOwnerOperationId &&
  !params.appContext?.isSubAgent &&
  !params.appContext?.threadId &&
  !params.appContext?.newThread &&
  params.appContext?.orchestrationRole !== 'member' &&
  !params.resume &&
  !params.resumeApproval &&
  !params.resumeApprovals?.length &&
  !params.resumeToolResult &&
  !params.steer &&
  !params.suppressUserMessage;

/**
 * Rejects a competing send into a topic that already has a `waiting_run_slot`
 * turn parked on it (exempting that queued turn's own scheduled replay), so a
 * second tab or workspace member cannot take an open slot, flip the topic out
 * of `scheduled`, and strand the earlier queued turn.
 */
export const assertTopicNotQueuedForRunSlot = (
  topic: { metadata?: { scheduledRun?: unknown } | null; status?: string | null } | undefined,
  params: Pick<InternalExecAgentParams, 'persistedUserMessageId'>,
): void => {
  if (topic?.status !== 'scheduled') return;
  const scheduledRun = parseTopicScheduledRun(topic.metadata?.scheduledRun);
  if (scheduledRun?.kind !== 'waiting_run_slot') return;
  if (params.persistedUserMessageId && params.persistedUserMessageId === scheduledRun.userMessageId)
    return;
  throw new TRPCError({
    code: 'TOO_MANY_REQUESTS',
    message: ChatErrorType.AgentConcurrencyLimitExceeded,
  });
};

export interface EnqueueRunForSlotContext {
  agentConfig: AgentConfigWithId;
  agentSlug?: string | null;
  conversationAgentId?: string;
  /** Why the send got its engine. What it drew is kept for the start, see `engineDecision`. */
  engineNote?: RunEngineNote;
  forGoEngine?: boolean;
  newTopic?: NewTopicOutcome;
  resolvedAgentId: string;
  reusedTopic?: Awaited<ReturnType<ExecAgentTurnDeps['topicModel']['findById']>>;
  runFacts: RunFacts;
  runOwner: AgentRunSlotOwner;
  throwIfExecutionAborted: (stage: string) => Promise<void>;
}

/**
 * Parks a fresh interactive send whose concurrency cap is full: persists the
 * topic (if new) and user message with full composer metadata, arms
 * `topic.metadata.scheduledRun = { kind: 'waiting_run_slot', ... }`, registers
 * the topic in Redis's FIFO waiter line, and schedules a fallback wakeup.
 *
 * Returns a `{ status: 'queued', success: true }` result so the client clears
 * the composer, navigates to the topic, and watches for the automatic start.
 */
export const enqueueRunForSlot = async (
  deps: ExecAgentTurnDeps,
  params: InternalExecAgentParams,
  ctx: EnqueueRunForSlotContext,
): Promise<ExecAgentResult> => {
  const {
    agentConfig,
    agentSlug,
    conversationAgentId = ctx.resolvedAgentId,
    engineNote,
    forGoEngine,
    newTopic,
    resolvedAgentId,
    reusedTopic,
    runFacts,
    runOwner,
    throwIfExecutionAborted,
  } = ctx;
  const {
    acceptsArtboardWorks,
    acceptsFileWorks,
    acceptsImageToolErrorCard,
    acceptsMemberRuntimeEnd,
    additionalContexts,
    appContext,
    clientCapabilities,
    clientIds,
    clientProtocol,
    createdThreadId,
    deviceId: requestedDeviceId,
    extensions,
    fileIds,
    files,
    llmExecutor,
    localDeviceId,
    maxLlmCalls,
    maxSteps,
    mentionedAgents,
    model,
    openedByTopicId,
    parentMessageId,
    prompt,
    provider,
    requireDevice,
    selectedSkillIds,
    selectedToolIds,
    sourceDeviceId,
    title,
    trigger,
    userInterventionConfig,
    userMessage,
  } = params;

  if (reusedTopic?.status === 'scheduled') {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: ChatErrorType.AgentConcurrencyLimitExceeded,
    });
  }

  const sentAt = resolveSentAt(() => runFacts.userSettings(), params.sentAt);

  const turn = await setupTurn(
    {
      db: deps.db,
      messageModel: deps.messageModel,
      ...(forGoEngine && {
        newTopicHarness: newTopicHarness(newTopic),
        operationId: 'go_queued_placeholder',
      }),
      runFacts,
      topicModel: deps.topicModel,
      userId: deps.userId,
      workspaceId: deps.workspaceId,
    },
    {
      agentConfig,
      agentSlug,
      appContext,
      assistantAgentId: resolvedAgentId,
      attachedFileIds: fileIds,
      clientIds,
      conversationAgentId,
      createdThreadId,
      extensions,
      files,
      modelOverride: model,
      openedByTopicId,
      parentMessageId,
      prompt,
      providerOverride: provider,
      requestedDeviceId,
      requireDevice,
      resolvedAgentId,
      resume: false,
      reusedTopic,
      runFromHistory: false,
      selectedSkillIds,
      selectedToolIds,
      sentAt,
      skipAssistantPlaceholder: true,
      sourceDeviceId,
      throwIfExecutionAborted,
      title,
      trigger,
      userMessage,
    },
  );
  if (turn.createdTopic) countNewTopic(newTopic);

  const userMessageId = turn.userMessageId;
  if (!userMessageId) {
    throw new Error('Failed to persist user message for queued run');
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const retryAtIso = new Date(now.getTime() + WAITING_RUN_SLOT_RECHECK_MS).toISOString();
  const queuedFileIds = turn.runAttachments.fileIds?.length ? turn.runAttachments.fileIds : fileIds;

  const persistedAppContext = appContext
    ? (() => {
        const { newThread: _materialized, ...rest } = appContext;
        return Object.keys(rest).length > 0
          ? (rest as unknown as Record<string, unknown>)
          : undefined;
      })()
    : undefined;

  // An existing topic says nothing of a hit before the round starts: a cancelled send moves none.
  const draw =
    engineNote?.share && (engineNote.by === 'draw_hit' || engineNote.by === 'draw_miss')
      ? { by: engineNote.by, percent: engineNote.percent, share: engineNote.share }
      : undefined;

  const scheduledRun: WaitingRunSlotRun = {
    ...(acceptsArtboardWorks !== undefined && { acceptsArtboardWorks }),
    ...(acceptsFileWorks !== undefined && { acceptsFileWorks }),
    ...(acceptsImageToolErrorCard !== undefined && { acceptsImageToolErrorCard }),
    ...(acceptsMemberRuntimeEnd !== undefined && { acceptsMemberRuntimeEnd }),
    ...(additionalContexts?.length && {
      additionalContexts: additionalContexts as unknown as Record<string, unknown>[],
    }),
    agentId: resolvedAgentId,
    ...(persistedAppContext && { appContext: persistedAppContext }),
    ...(clientCapabilities && {
      clientCapabilities: clientCapabilities as unknown as Record<string, unknown>,
    }),
    ...(clientProtocol !== undefined && { clientProtocol }),
    createdAt: nowIso,
    ...(draw && { engineDraw: draw }),
    ...(extensions && { extensions }),
    ...(queuedFileIds?.length && { fileIds: queuedFileIds }),
    kind: 'waiting_run_slot',
    ...(llmExecutor && { llmExecutor: llmExecutor as unknown as Record<string, unknown> }),
    ...(localDeviceId && { localDeviceId }),
    ...(maxLlmCalls !== undefined && { maxLlmCalls }),
    ...(maxSteps !== undefined && { maxSteps }),
    ...(mentionedAgents?.length && { mentionedAgents }),
    ...(model && { model }),
    ...(provider && { provider }),
    requestedByUserId: deps.userId,
    ...(requestedDeviceId && { requestedDeviceId }),
    ...(requireDevice !== undefined && { requireDevice }),
    runAt: retryAtIso,
    scope: runOwner.workspaceId ? 'workspace' : 'personal',
    ...(selectedSkillIds?.length && { selectedSkillIds }),
    ...(selectedToolIds?.length && { selectedToolIds }),
    ...(sourceDeviceId && { sourceDeviceId }),
    ...(appContext?.threadId && { threadId: appContext.threadId }),
    updatedAt: nowIso,
    ...(userInterventionConfig && {
      userInterventionConfig: userInterventionConfig as unknown as Record<string, unknown>,
    }),
    userMessageId,
  };

  const armed = await deps.topicModel.armScheduledRun(turn.topicId, scheduledRun, {
    ifNotScheduled: true,
  });
  if (armed === false) {
    await deps.messageModel.deleteMessage(userMessageId).catch(() => undefined);
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: ChatErrorType.AgentConcurrencyLimitExceeded,
    });
  }

  const holderId = topicQueueSlotHolder(turn.topicId);
  const waiter = await registerRunSlotWaiter(runOwner, holderId, now);
  // If a slot already freed between the initial check and registering the
  // waiter (e.g. inFlight dropped to 0), trigger an immediate wakeup; otherwise
  // the next slot release wakes us immediately and the 15s timer is the fallback.
  const wakeAt = waiter.status === 'registered' && waiter.inFlight === 0 ? undefined : retryAtIso;
  afterUnscoped(() =>
    wakeQueuedRunTopic(turn.topicId, wakeAt).catch((error) => {
      console.error('[runSlotQueue] wakeup failed', { error, topicId: turn.topicId });
    }),
  );

  log(
    'queued topic=%s userMessage=%s scope=%s holder=%s',
    turn.topicId,
    userMessageId,
    scheduledRun.scope,
    holderId,
  );

  return {
    agentId: resolvedAgentId,
    assistantMessageId: '',
    autoStarted: false,
    createdAt: nowIso,
    ...(createdThreadId && { createdThreadId }),
    message: 'Queued waiting for an available concurrency slot',
    operationId: '',
    status: 'queued',
    success: true,
    timestamp: nowIso,
    topicId: turn.topicId,
    userMessageId,
  };
};

export interface DispatchWaitingRunSlotResult {
  retryAt?: string;
  success: boolean;
}

/**
 * Attempts to take a concurrency slot for a queued `waiting_run_slot` topic and
 * start it via `AiAgentService.execAgent`.
 *
 * - Still full: refreshes the Redis FIFO waiter under `waitingSince = createdAt`
 *   and returns `retryAt` (+15s) so the topic stays queued and retries.
 * - Slot acquired: hands the held slot to `execAgent` via `runSlotHolderId` so
 *   `execTurn` / Go `acceptTurn` rebinds it to the operation id without
 *   double-counting. Releases the slot if `execAgent` fails before handoff.
 */
export const dispatchWaitingRunSlot = async (
  run: WaitingRunSlotRun,
  {
    db,
    topic,
    workspaceId,
  }: {
    db: LobeChatDatabase;
    topic: { agentId: string | null; groupId?: string | null; id: string; userId: string };
    workspaceId?: string;
  },
): Promise<DispatchWaitingRunSlotResult> => {
  const initialActorId = run.requestedByUserId ?? topic.userId;
  const targetAgentId = run.agentId ?? topic.agentId;
  const holderId = topicQueueSlotHolder(topic.id);

  if (!targetAgentId) {
    await cancelRunSlotWaiter({ userId: initialActorId, workspaceId }, holderId);
    return { success: false };
  }

  const messageModel = new MessageModel(db, initialActorId, workspaceId);
  const userMessage = await messageModel.findById(run.userMessageId);
  const actorUserId = run.requestedByUserId ?? userMessage?.userId ?? topic.userId;
  const owner: AgentRunSlotOwner = { userId: actorUserId, workspaceId };

  if (!userMessage || userMessage.topicId !== topic.id || userMessage.role !== 'user') {
    await cancelRunSlotWaiter(owner, holderId);
    return { success: false };
  }

  try {
    await assertCanUseWorkspaceAgent({
      agentId: targetAgentId,
      db,
      userId: actorUserId,
      workspaceId,
    });
  } catch (error) {
    console.error('[runSlotQueue] workspace agent permission changed', {
      error,
      topicId: topic.id,
    });
    await cancelRunSlotWaiter(owner, holderId);
    return { success: false };
  }

  const waitingSince = new Date(run.createdAt);
  const slot = await acquireAgentRunSlot({
    enforce: true,
    holderId,
    owner,
    waitingSince: Number.isNaN(waitingSince.getTime()) ? new Date() : waitingSince,
  });

  if (!slot.acquired) {
    const retryAt = new Date(Date.now() + WAITING_RUN_SLOT_RECHECK_MS).toISOString();
    log('slot still full for topic=%s, retrying at %s', topic.id, retryAt);
    return { retryAt, success: false };
  }

  try {
    const [{ AiAgentService }, { createTaskRunHooks }, { TopicRunService }] = await Promise.all([
      import('@/server/services/aiAgent'),
      import('@/server/services/task/runHooks'),
      import('@/server/services/task/topicRun'),
    ]);
    const aiAgentService = new AiAgentService(db, actorUserId, { workspaceId });
    const topicRunService = new TopicRunService(db, actorUserId, workspaceId);
    const topicRun = await topicRunService.resolveOwnableRun(topic.id, {
      isStopRequested: (operationId) => aiAgentService.isOperationInterrupted(operationId),
      supersedeLiveRun: true,
      threadId: run.threadId,
    });
    let reopenOutcome: 'already-running' | 'refused' | 'reopened' | undefined;

    const result = await aiAgentService.execAgent({
      ...(run.acceptsArtboardWorks !== undefined && {
        acceptsArtboardWorks: run.acceptsArtboardWorks,
      }),
      ...(run.acceptsFileWorks !== undefined && { acceptsFileWorks: run.acceptsFileWorks }),
      ...(run.acceptsImageToolErrorCard !== undefined && {
        acceptsImageToolErrorCard: run.acceptsImageToolErrorCard,
      }),
      ...(run.acceptsMemberRuntimeEnd !== undefined && {
        acceptsMemberRuntimeEnd: run.acceptsMemberRuntimeEnd,
      }),
      ...(run.additionalContexts?.length && {
        additionalContexts:
          run.additionalContexts as unknown as InternalExecAgentParams['additionalContexts'],
      }),
      agentId: targetAgentId,
      appContext: {
        ...(run.appContext as InternalExecAgentParams['appContext']),
        ...(topic.groupId ? { groupId: topic.groupId, orchestrationRole: 'supervisor' } : {}),
        ...(run.threadId ? { threadId: run.threadId } : {}),
        topicId: topic.id,
      },
      autoStart: true,
      ...(run.clientCapabilities && {
        clientCapabilities:
          run.clientCapabilities as unknown as InternalExecAgentParams['clientCapabilities'],
      }),
      ...(run.clientProtocol !== undefined && {
        clientProtocol: run.clientProtocol as InternalExecAgentParams['clientProtocol'],
      }),
      deviceId: run.requestedDeviceId,
      // The same round as the send, so it does not draw again.
      engineDecision: { note: run.engineDraw },
      extensions: run.extensions,
      fileIds: run.fileIds,
      ...(run.llmExecutor && {
        llmExecutor: run.llmExecutor as unknown as InternalExecAgentParams['llmExecutor'],
      }),
      ...(run.localDeviceId && { localDeviceId: run.localDeviceId }),
      markTopicRunning: !run.threadId,
      ...(run.maxLlmCalls !== undefined && { maxLlmCalls: run.maxLlmCalls }),
      ...(run.maxSteps !== undefined && { maxSteps: run.maxSteps }),
      ...(topicRun && {
        hooks: createTaskRunHooks({
          db,
          taskId: topicRun.taskId,
          taskIdentifier: topicRun.taskIdentifier,
          trigger: 'manual',
          userId: topicRun.ownerUserId,
          workspaceId,
        }),
        onOperationCreated: async (operationId) => {
          reopenOutcome = await topicRunService
            .reopen({ link: topicRun, operationId })
            .catch((error) => {
              console.error('[runSlotQueue] failed to reopen the task run: %O', error);
              return 'refused' as const;
            });
        },
      }),
      ...(run.mentionedAgents?.length && { mentionedAgents: run.mentionedAgents }),
      model: run.model,
      parentMessageId: userMessage.id,
      persistedUserMessageId: userMessage.id,
      prompt: userMessage.content ?? '',
      provider: run.provider,
      requireDevice: run.requireDevice,
      runSlotHolderId: holderId,
      selectedSkillIds: run.selectedSkillIds,
      selectedToolIds: run.selectedToolIds,
      ...(run.sourceDeviceId && { sourceDeviceId: run.sourceDeviceId }),
      suppressUserMessage: true,
      trigger: RequestTrigger.Chat,
      turnSource: { kind: 'scheduled', sourceId: userMessage.id },
      userInterventionConfig:
        run.userInterventionConfig as InternalExecAgentParams['userInterventionConfig'],
    });
    if (reopenOutcome === 'refused' || reopenOutcome === 'already-running') {
      if (result.operationId) {
        await aiAgentService
          .interruptTask({ operationId: result.operationId })
          .catch((error) =>
            console.error('[runSlotQueue] failed to stop orphaned task run: %O', error),
          );
      } else {
        await releaseAgentRunSlot(owner, holderId);
      }
      return { success: false };
    }
    if (!result.success) {
      await releaseAgentRunSlot(owner, holderId);
      return { success: false };
    }
    return { success: true };
  } catch (error) {
    await releaseAgentRunSlot(owner, holderId);
    throw error;
  }
};
