import type { AgentState } from '@lobechat/agent-runtime';
import type { LobeChatDatabase } from '@lobechat/database';
import { isExternalAgentType, isLocalHeterogeneousType } from '@lobechat/heterogeneous-agents';
import type { FollowUpBehavior } from '@lobechat/types';
import { isAgentOperationInFlight, ThreadStatus } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';
import debug from 'debug';

import {
  deriveAgentInterventionQueueDeduplicationId,
  matchesAgentInterventionContinuationProvenance,
} from '@/business/server/agent-run/agentInterventionIdentity';
import { settleAgentRunFee } from '@/business/server/agent-run/runFee';
import type { AgentOperationModel } from '@/database/models/agentOperation';
import type { MessageModel } from '@/database/models/message';
import { HumanApprovalAlreadyResolvedError } from '@/database/models/message';
import type { ThreadModel } from '@/database/models/thread';
import type { TopicModel } from '@/database/models/topic';
import { stopOwnedTurn } from '@/server/services/agentLoop/inbox';
import { sendDecisions } from '@/server/services/agentLoop/turn/decisions';
import { isTurn } from '@/server/services/agentLoop/turn/identity';
import { turnServices } from '@/server/services/agentLoop/turn/services';
import type { AgentRuntimeService } from '@/server/services/agentRuntime';
import { deviceGateway } from '@/server/services/deviceGateway';
import { settleHeteroTrace } from '@/server/services/heterogeneousAgent/finalizeTrace';

import { endRunMeter } from '../../agentRuntime/runMeterReport';
import { STOPPED_TOOL_CONTENT } from '../helpers/agentFactory';
import { readHeteroDeviceRoute } from '../pipeline/heteroDispatch/deviceRoute';
import { releaseHeteroSteers } from '../steerQueue/hetero';
import {
  InterventionContinuationTopicConflictError,
  StopPendingApprovalRejectedError,
} from './errors';

const log = debug('lobe-server:ai-agent-service');

/**
 * What a device CLI released before the process-table lookup answers when it
 * tracks no process for the operation (and what a Windows device still
 * answers). Matched on the device's own `state`, so a gateway failure or an
 * offline device — which carries no such state — never reads as one.
 */
const LEGACY_NOT_FOUND_MESSAGE_PREFIX = 'No task found with taskId:';

const isLegacyNotFoundAnswer = (state: unknown): boolean =>
  isRecord(state) &&
  state.success === false &&
  state.exited === undefined &&
  typeof state.message === 'string' &&
  state.message.startsWith(LEGACY_NOT_FOUND_MESSAGE_PREFIX);

interface InterventionControllerDeps {
  agentOperationModel: AgentOperationModel;
  agentRuntimeService: AgentRuntimeService;
  db: LobeChatDatabase;
  messageModel: MessageModel;
  resolveDeviceWorkspaceId: (deviceId: string | undefined) => Promise<string | undefined>;
  threadModel: ThreadModel;
  topicModel: TopicModel;
  userId: string;
  workspaceId?: string;
}

/**
 * Owner-scoped collaborator for run interruption and human-approval lifecycle:
 * interrupt a live run (coordinating device-hosted process shutdown), settle
 * parked approval batches, retire superseded operations, and repair
 * intervention continuation anchors.
 */
export class InterventionController {
  private readonly deps: InterventionControllerDeps;

  constructor(deps: InterventionControllerDeps) {
    this.deps = deps;
  }

  /**
   * Charges or gives back the fee of a device run the user stopped, by the same
   * rule as any interrupted run: charged once it ran long enough, else returned.
   * A billing failure must not fail the stop the user asked for.
   */
  private async settleInterruptedRunFee(operationId: string): Promise<void> {
    try {
      const operation = await this.deps.agentOperationModel.findById(operationId);
      const startedAt = operation?.startedAt ?? operation?.createdAt;
      const endedAt = operation?.completedAt ?? new Date();
      await settleAgentRunFee({
        durationMs: startedAt ? endedAt.getTime() - startedAt.getTime() : undefined,
        operationId,
        reason: 'interrupted',
        userId: this.deps.userId,
      });
    } catch (error) {
      console.error('[InterventionController] settleAgentRunFee failed', { error, operationId });
    }
  }

  /**
   * Mirrors whether the composer still holds user messages queued behind a
   * run, so the run hands its turn back at the next step boundary.
   *
   * Returns:
   * - `success: false` when the operation is unknown or not owned by this user.
   */
  async setQueuedMessages(params: {
    followUpMode?: FollowUpBehavior;
    operationId: string;
    pending: boolean;
  }): Promise<{ success: boolean }> {
    const { followUpMode, operationId, pending } = params;
    if (operationId.startsWith('op_go_')) return { success: false };
    const success = await this.deps.agentRuntimeService.setQueuedMessages(
      operationId,
      pending,
      followUpMode,
    );
    log('setQueuedMessages: operationId=%s, pending=%s, success=%s', operationId, pending, success);

    return { success };
  }

  /**
   * Interrupts a running task and coordinates any device-hosted process shutdown.
   *
   * Call stack:
   *
   * execAgent (replacement path)
   *   -> {@link AiAgentService.interruptTask}
   *     -> deviceGateway.executeToolCall(cancelHeteroTask)
   *       -> HeterogeneousAgentCtr.cancelLhHeteroExec
   *
   * Use when:
   * - A user stops an agent runtime by thread or operation id.
   * - A replacement run must wait for a device-hosted native writer to exit.
   *
   * Expects:
   * - At least one of `threadId` or `operationId` resolves to an owned operation.
   *
   * Returns:
   * - Runtime cancellation status and, for local device agents, whether process exit was confirmed.
   */
  async interruptTask(params: {
    operationId?: string;
    threadId?: string;
    topicId?: string;
  }): Promise<{
    deviceCancellationConfirmed?: boolean;
    operationId?: string;
    success: boolean;
    threadId?: string;
  }> {
    const { threadId, operationId, topicId } = params;

    log('interruptTask: threadId=%s, operationId=%s', threadId, operationId);

    // 1. Get operationId and thread
    let resolvedOperationId = operationId;
    let thread;
    let deviceCancellationConfirmed: boolean | undefined;

    if (threadId) {
      thread = await this.deps.threadModel.findById(threadId);
      if (!thread) {
        throw new Error('Thread not found');
      }
      resolvedOperationId = resolvedOperationId || thread.metadata?.operationId;
    }

    if (!resolvedOperationId) {
      throw new Error('Operation ID not found');
    }

    // Thread-only cancellation obtains the same durable identity here as a
    // direct stop. No legacy process or device fallback may receive this id.
    if (resolvedOperationId.startsWith('op_go_')) {
      const { db, userId, workspaceId } = this.deps;
      return stopOwnedTurn(db, resolvedOperationId, { userId, workspaceId }, params);
    }

    // Not every cancellation entry point knows the topic (reconnect, task,
    // bot/messenger stop). Recover it from the owner-scoped operation row so
    // device cancellation is symmetric across every caller.
    let resolvedTopicId = topicId;
    let operationRow: Awaited<ReturnType<AgentOperationModel['findById']>> | undefined;
    // Best-effort: without the row there is just no topic or device route to use.
    const readOperationRow = async () => {
      operationRow ??= await this.deps.agentOperationModel
        .findById(resolvedOperationId!)
        .catch((error: unknown) => {
          log('interruptTask: reading operation %s failed: %O', resolvedOperationId, error);
          return undefined;
        });
      return operationRow;
    };
    if (!resolvedTopicId) {
      resolvedTopicId = (await readOperationRow())?.topicId ?? undefined;
    }

    // 2. Cancel a device-hosted hetero process if applicable.
    // Check topic.metadata.runningOperation for device + heteroType info seeded by execAgent.
    // This runs regardless of whether interruptOperation succeeds — the remote process
    // is independent of the local operation registry.
    if (resolvedTopicId) {
      const topic = await this.deps.topicModel.findById(resolvedTopicId);
      const runningOp = (topic?.metadata as any)?.runningOperation as
        | {
            deviceId?: string;
            deviceUserId?: string;
            deviceWorkspaceId?: string;
            heteroType?: string;
            operationId?: string;
            childOperations?: Array<{
              deviceId?: string;
              deviceUserId?: string;
              deviceWorkspaceId?: string;
              heteroType?: string;
              operationId?: string;
            }>;
          }
        | undefined;
      // A background sub-agent outlives its parent's marker entry; its own
      // operation row keeps the device route.
      const targetOperation =
        (runningOp?.operationId === resolvedOperationId
          ? runningOp
          : runningOp?.childOperations?.find(
              (child) => child.operationId === resolvedOperationId,
            )) ?? readHeteroDeviceRoute((await readOperationRow())?.metadata);

      if (
        targetOperation?.deviceId &&
        targetOperation.heteroType &&
        (isExternalAgentType(targetOperation.heteroType) ||
          isLocalHeterogeneousType(targetOperation.heteroType))
      ) {
        const taskId = targetOperation.operationId ?? resolvedOperationId;
        log(
          'interruptTask: cancelling device hetero process heteroType=%s deviceId=%s taskId=%s',
          targetOperation.heteroType,
          targetOperation.deviceId,
          taskId,
        );
        const cancelWorkspaceId =
          targetOperation.deviceWorkspaceId ??
          (await this.deps.resolveDeviceWorkspaceId(targetOperation.deviceId));
        const cancelResult = await deviceGateway.executeToolCall(
          {
            deviceId: targetOperation.deviceId,
            userId: targetOperation.deviceUserId ?? this.deps.userId,
            workspaceId: cancelWorkspaceId,
          },
          {
            apiName: 'cancelHeteroTask',
            // The type lets the device prove a run it no longer tracks gone.
            arguments: JSON.stringify({
              heteroType: targetOperation.heteroType,
              signal: 'SIGINT',
              taskId,
            }),
            identifier: 'cancelHeteroTask',
          },
          // The device first gives the wrapper/native CLI 2s to stop
          // cooperatively, then escalates and drains its terminal callback.
          10_000,
        );

        // A device on an older CLI answers "not found" for an operation it no
        // longer tracks, without checking for a detached survivor. That is an
        // exit only once the run has already ended on this side — a previous
        // stop or its terminal callback settled the row; while the row is
        // still in flight the process may be orphaned and stays unconfirmed.
        const settledRunNotFound =
          isLegacyNotFoundAnswer(cancelResult.state) &&
          (await readOperationRow().then((row) => !!row && !isAgentOperationInFlight(row.status)));
        const deviceConfirmed =
          (cancelResult.success &&
            isRecord(cancelResult.state) &&
            cancelResult.state.exited === true) ||
          settledRunNotFound;

        if (isLocalHeterogeneousType(targetOperation.heteroType)) {
          deviceCancellationConfirmed = deviceConfirmed;
        }

        if (
          (!cancelResult.success && !settledRunNotFound) ||
          deviceCancellationConfirmed === false
        ) {
          log(
            'interruptTask: device cancellation unconfirmed taskId=%s success=%s state=%O error=%s',
            taskId,
            cancelResult.success,
            cancelResult.state,
            cancelResult.error,
          );
          // Preserve the runtime and topic's device identity until the writer
          // actually exits, so a retry can still address the same process.
          return {
            deviceCancellationConfirmed,
            operationId: resolvedOperationId,
            success: false,
            threadId: thread?.id,
          };
        }
      }
    }

    // 3. Interrupt the runtime operation first. Only mark the thread cancelled
    // after the runtime acknowledges the interrupt to avoid unlocking a live task.
    const interrupted = await this.deps.agentRuntimeService.interruptOperation(resolvedOperationId);
    log(
      'interruptTask: interruptOperation=%s for operationId=%s',
      interrupted,
      resolvedOperationId,
    );

    // Device CLI runs have no native AgentRuntime state to interrupt. Their
    // acknowledged process exit is authoritative; settle only the owned old
    // operation and its matching marker, preserving any newer run/outcome.
    if (deviceCancellationConfirmed === true) {
      const settled = await this.deps.agentOperationModel.settleRunning(
        resolvedOperationId,
        'interrupted',
      );
      // The device run never reaches CompletionLifecycle (heteroFinish skips a
      // cancelled run), so the stop that ends it also settles its run fee.
      // Only the stop that actually retired the row settles, so a retry or a
      // racing terminal callback cannot settle the fee twice.
      if (settled) {
        await this.settleInterruptedRunFee(resolvedOperationId);
        const row = await readOperationRow();
        await endRunMeter({
          operationId: resolvedOperationId,
          reason: 'interrupted',
          userId: row?.userId ?? this.deps.userId,
        });
        await settleHeteroTrace({
          db: this.deps.db,
          keepSources: true,
          operationId: resolvedOperationId,
          params: { completionReason: 'interrupted', topicId: resolvedTopicId },
          userId: row?.userId ?? this.deps.userId,
          workspaceId: row?.workspaceId ?? undefined,
        });
      }
      if (resolvedTopicId) {
        await this.deps.topicModel.settleRunningOperation(
          resolvedTopicId,
          resolvedOperationId,
          'active',
        );
      }
      // For the same reason, nothing else returns the follow-ups this run had
      // typed into its session but the agent never picked up. Left alone, they
      // stay "being delivered" until their lease lapses: a "Send now" of one
      // is refused as already sent, and every new message queues behind it
      // with no run left to take it. The process has exited, and the device
      // confirms an exit only after draining its terminal callback, so none of
      // them can still be picked up; put them back in the queue now.
      await releaseHeteroSteers(resolvedOperationId).catch((error) => {
        console.error('[InterventionController] releaseHeteroSteers failed', {
          error,
          operationId: resolvedOperationId,
        });
      });
    }

    if (!interrupted && deviceCancellationConfirmed !== true) {
      const alreadyCancelled = thread?.status === ThreadStatus.Cancel;

      return {
        deviceCancellationConfirmed,
        operationId: resolvedOperationId,
        success: alreadyCancelled,
        threadId: thread?.id,
      };
    }

    // 4. Update Thread status to cancel
    if (thread) {
      await this.deps.threadModel.update(thread.id, {
        metadata: {
          ...thread.metadata,
          completedAt: new Date().toISOString(),
        },
        status: ThreadStatus.Cancel,
      });
    }

    return {
      deviceCancellationConfirmed,
      operationId: resolvedOperationId,
      success: true,
      threadId: thread?.id,
    };
  }

  /**


   * tool rows and terminate the operation, WITHOUT executing anything and
   * without continuing the model.
   *
   * This is the "from this step on, don't go any further" action. It is not the
   * same as rejecting a tool — a rejection resumes the model so it can respond
   * to the refusal, whereas stopping ends the turn outright.
   *
   * Why it can't reuse the ordinary cancel path: when the runtime parks it
   * emits a stream-terminal `waiting_for_human`, so the client marks its own
   * operation `completed` and prunes it ~30s later. The pending tool rows retain
   * the authoritative operation and sealed-batch identity; callers must send
   * that exact correlation and this service verifies it against both the
   * operation record and every batch member before claiming anything.
   *
   * The tool rows are settled IN PLACE (the approval pause already created one
   * row per pending call). Inserting fresh aborted rows would duplicate every
   * tool in the turn and leave the originals `pending`, which is exactly what
   * keeps the approval cards on screen after a stop.
   */
  async stopPendingApproval(params: {
    approvalResolutionRequestId?: string;
    batchId: string;
    operationId: string;
    toolMessageIds: string[];
    topicId: string;
  }): Promise<{
    operationId: string;
    settledToolMessageIds: string[];
    success: boolean;
  }> {
    const { approvalResolutionRequestId, batchId, operationId, toolMessageIds, topicId } = params;

    const operation = await this.deps.agentOperationModel.findById(operationId);
    if (
      !operation ||
      (!isTurn(operationId) && !!operation.metadata?.loop) ||
      operation.topicId !== topicId ||
      (operation.status !== 'waiting_for_human' && operation.status !== 'interrupted')
    ) {
      throw new StopPendingApprovalRejectedError(
        'not_parked_owner',
        'stopPendingApproval: operation is not the parked owner of this topic',
      );
    }

    // Validate identity and complete sealed-batch membership before the atomic
    // claim. The caller cannot stop a hand-picked subset or a stale batch from
    // another parked operation.
    const targets: { alreadyClaimed: boolean; id: string }[] = [];
    for (const toolMessageId of toolMessageIds) {
      const message = await this.deps.messageModel.findById(toolMessageId);
      if (!message) {
        throw new StopPendingApprovalRejectedError(
          'tool_message_not_found',
          `stopPendingApproval: tool message not found: ${toolMessageId}`,
        );
      }
      if (message.role !== 'tool') {
        throw new StopPendingApprovalRejectedError(
          'not_tool_message',
          `stopPendingApproval.toolMessageIds must point at role='tool' messages, got role='${message.role}'`,
        );
      }
      if (message.topicId !== topicId) {
        throw new StopPendingApprovalRejectedError(
          'topic_mismatch',
          'stopPendingApproval: topicId does not match the target tool message',
        );
      }
      const plugin = await this.deps.messageModel.findMessagePlugin(toolMessageId);
      const intervention = plugin?.intervention;
      if (
        !intervention ||
        intervention.operationId !== operationId ||
        intervention.batchId !== batchId
      ) {
        throw new StopPendingApprovalRejectedError(
          'not_in_batch',
          'stopPendingApproval: target is not in the requested batch',
        );
      }
      const alreadyClaimed =
        intervention.status === 'aborted' &&
        Boolean(approvalResolutionRequestId) &&
        intervention.resolutionRequestId === approvalResolutionRequestId;
      if (intervention.status !== 'pending' && !alreadyClaimed) {
        throw new HumanApprovalAlreadyResolvedError(toolMessageId);
      }
      targets.push({ alreadyClaimed, id: toolMessageId });
    }

    const fullBatchIds = (await this.deps.messageModel.listMessagePluginsByTopic(topicId))
      .filter(
        (plugin) =>
          plugin.intervention?.operationId === operationId &&
          plugin.intervention?.batchId === batchId,
      )
      .map(({ id }) => id)
      .sort();
    const requestedIds = targets.map(({ id }) => id).sort();
    if (
      fullBatchIds.length !== requestedIds.length ||
      fullBatchIds.some((id, index) => id !== requestedIds[index])
    ) {
      throw new StopPendingApprovalRejectedError(
        'incomplete_batch',
        'stopPendingApproval: targets must cover the complete sealed batch',
      );
    }

    const alreadyClaimedCount = targets.filter(({ alreadyClaimed }) => alreadyClaimed).length;
    // The batch is claimed in one transaction, so a partial claim is corrupted
    // state rather than a race the caller lost: it stays a server fault.
    if (alreadyClaimedCount !== 0 && alreadyClaimedCount !== targets.length) {
      throw new Error('stopPendingApproval: batch has a partial resolution claim');
    }
    if (operation.status === 'interrupted' && alreadyClaimedCount !== targets.length) {
      throw new StopPendingApprovalRejectedError(
        'unsettled_batch_members',
        'stopPendingApproval: interrupted operation has unsettled batch members',
      );
    }

    if (isTurn(operationId)) {
      await sendDecisions(turnServices(this.deps.db), {
        action: { terminalStatus: 'stopped', type: 'stop' },
        actorId: this.deps.userId,
        operation,
        resolutionId: approvalResolutionRequestId ?? operationId,
      });
      return { operationId, settledToolMessageIds: toolMessageIds, success: true };
    }

    await this.deps.messageModel.resolveHumanApproval(
      targets.map((target) => ({
        content: STOPPED_TOOL_CONTENT,
        id: target.id,
        intervention: {
          ...(approvalResolutionRequestId && {
            resolutionRequestId: approvalResolutionRequestId,
          }),
          status: 'aborted',
        },
      })),
      { publishResult: true },
    );

    // Read before the interrupt retires the runtime snapshot.
    const groupMember = await this.deps.agentRuntimeService.loadGroupMemberBridge(operationId);

    if (operation.status !== 'interrupted') {
      await this.deps.agentRuntimeService.interruptOperation(operationId);
      await this.deps.agentOperationModel.recordCompletion(operationId, {
        completedAt: new Date(),
        completionReason: 'interrupted',
        status: 'interrupted',
      });
    }
    await endRunMeter({ operationId, reason: 'interrupted', userId: operation.userId });

    // A group member stopped on its approval never reaches its own completion,
    // so its bridge never fires and the supervisor stays parked on the member
    // barrier. Report the stop through the bridge (idempotent: backfills and the
    // supervisor resume are CAS-guarded, so a retried stop is safe).
    if (groupMember) {
      await this.deps.agentRuntimeService.completeGroupActionMember({
        ...groupMember.bridge,
        operationId,
        reason: 'interrupted',
      });
    }

    log(
      'stopPendingApproval: settled %d tool message(s), retired operation %s',
      targets.length,
      operationId,
    );

    return {
      operationId,
      settledToolMessageIds: targets.map((t) => t.id),
      success: true,
    };
  }

  /**
   * Retire the operation segment that parked on an approval after its
   * replacement continuation has been scheduled. The Redis state is stopped
   * first; the durable row then converges waiting_for_human -> done. Repeating
   * this call is safe, including after Cloud supersession won the race.


    );

    return {
      operationId,
      settledToolMessageIds: targets.map((t) => t.id),
      success: true,
    };
  }

  /**
   * Retire the operation segment that parked on an approval after its
   * replacement continuation has been scheduled. The Redis state is stopped
   * first; the durable row then converges waiting_for_human -> done. Repeating
   * this call is safe, including after Cloud supersession won the race.
   */
  async retirePendingApprovalOperation(operationId: string): Promise<void> {
    const operation = await this.deps.agentOperationModel.findById(operationId);
    if (operationId.startsWith('op_go_') || operation?.metadata?.loop)
      throw new Error('Cannot retire a Go operation through a legacy approval');
    await this.deps.agentRuntimeService.interruptOperation(operationId);
    if (!operation) {
      throw new Error(`retirePendingApprovalOperation: operation not found: ${operationId}`);
    }
    if (operation.status === 'done' || operation.status === 'interrupted') return;
    if (operation.status !== 'waiting_for_human') {
      throw new Error(
        `retirePendingApprovalOperation: expected waiting_for_human, got ${operation.status}`,
      );
    }

    const completed = await this.deps.agentOperationModel.recordCompletion(operationId, {
      completedAt: new Date(),
      completionReason: 'done',
      status: 'done',
    });
    if (!completed) {
      const latest = await this.deps.agentOperationModel.findById(operationId);
      if (latest?.status !== 'done' && latest?.status !== 'interrupted') {
        throw new Error(`retirePendingApprovalOperation: failed to settle ${operationId}`);
      }
    }
  }

  /** Owner-scoped runtime state used by the v2 router's crash-safe retry probe. */
  async loadInterventionContinuationState(operationId: string): Promise<AgentState | null> {
    return this.deps.agentRuntimeService.loadInterventionContinuationState(operationId);
  }

  /** Requeue an idle deterministic continuation without rebuilding its assistant turn. */
  async ensureInterventionContinuationStarted(
    operationId: string,
  ): Promise<'already_started' | 'missing' | 'scheduled'> {
    return this.deps.agentRuntimeService.ensureInterventionContinuationStarted(operationId);
  }

  /**
   * Repair the topic reconnect marker and release the exact start reservation
   * after a durable queue ACK. A foreign newer running operation (or foreign
   * reservation) fails closed with {@link InterventionContinuationTopicConflictError}.
   */
  async repairInterventionContinuationTopicAnchor(params: {
    assistantMessageId: string;
    continuationOperationId: string;
    resolutionRequestId: string;
    scope?: string | null;
    sourceOperationId: string;
    sourceToolMessageIds: string[];
    threadId?: string | null;
    topicId: string;
  }): Promise<void> {
    const operation = await this.deps.agentOperationModel.findById(params.continuationOperationId);
    const expectedProvenance = {
      resolutionRequestId: params.resolutionRequestId,
      sourceOperationId: params.sourceOperationId,
      sourceToolMessageIds: [...params.sourceToolMessageIds].sort(),
    };
    const assistant = await this.deps.messageModel.findById(params.assistantMessageId);
    const dispatchMarker = operation?.metadata?.agentInterventionDispatch as
      | {
          deduplicationId?: unknown;
          resolutionRequestId?: unknown;
          state?: unknown;
        }
      | undefined;
    const expectedDeduplicationId = deriveAgentInterventionQueueDeduplicationId(
      params.continuationOperationId,
      0,
    );
    if (
      !operation ||
      operation.topicId !== params.topicId ||
      !matchesAgentInterventionContinuationProvenance(
        operation.metadata?.agentInterventionContinuation,
        expectedProvenance,
      ) ||
      dispatchMarker?.state !== 'scheduled' ||
      dispatchMarker.resolutionRequestId !== params.resolutionRequestId ||
      dispatchMarker.deduplicationId !== expectedDeduplicationId ||
      assistant?.role !== 'assistant' ||
      assistant.topicId !== params.topicId
    ) {
      throw new Error('Intervention continuation topic repair provenance conflict');
    }

    // Thread continuations use the deterministic topic reservation only as a
    // short single-initializer fence. They never own the topic's main
    // runningOperation anchor, so ACK recovery must release exactly their
    // reservation without promoting the thread into the main conversation
    // spine. A foreign reservation is intentionally left untouched.
    if (params.threadId) {
      const released = await this.deps.topicModel.releaseTaskCallbackReservation(
        params.topicId,
        params.continuationOperationId,
      );
      if (released === 'foreign') {
        throw new InterventionContinuationTopicConflictError(
          'Intervention continuation topic repair found a foreign reservation',
        );
      }
      return;
    }

    const state = await this.deps.agentRuntimeService.loadInterventionContinuationState(
      params.continuationOperationId,
    );
    const runtimeTerminal =
      state?.status === 'done' || state?.status === 'error' || state?.status === 'interrupted';
    const durableTerminal =
      operation.status === 'done' ||
      operation.status === 'error' ||
      operation.status === 'interrupted' ||
      operation.status === 'abandoned';
    const result = await this.deps.topicModel.repairAgentInterventionContinuation({
      active: !runtimeTerminal && !durableTerminal,
      assistantMessageId: params.assistantMessageId,
      continuationOperationId: params.continuationOperationId,
      reservationId: params.continuationOperationId,
      scope: params.scope,
      sourceOperationId: params.sourceOperationId,
      startedAt: operation.startedAt?.toISOString() ?? new Date().toISOString(),
      threadId: params.threadId,
      topicId: params.topicId,
    });
    if (result === 'conflict') {
      throw new InterventionContinuationTopicConflictError(
        'Intervention continuation topic repair found a foreign running operation',
      );
    }
  }
}
