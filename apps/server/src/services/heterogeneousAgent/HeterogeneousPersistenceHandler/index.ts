import { type AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type {
  MainAgentIntent,
  MainAgentReduceCtx,
  MainAgentRunState,
  SubagentIntent,
} from '@lobechat/heterogeneous-agents';
import { getEventScope, reduceMainAgent } from '@lobechat/heterogeneous-agents';
import {
  isPermissionModeReport,
  permissionModeReportPatch,
} from '@lobechat/heterogeneous-agents/claudeCodePermission/shared';
import {
  collaborationModeReportPatch,
  isCollaborationModeReport,
} from '@lobechat/heterogeneous-agents/codexPlanMode';
import { isEchoedErrorText } from '@lobechat/heterogeneous-agents/errors';
import { isHeteroStatusGuideErrorData } from '@lobechat/heterogeneous-agents/processFailure';
import type { HeteroResyncChannel } from '@lobechat/heterogeneous-agents/textSnapshot';
import { ThreadType } from '@lobechat/types';
import { createNanoId } from '@lobechat/utils';
import debug from 'debug';

import { formatErrorForState } from '@/server/modules/AgentRuntime/formatErrorForState';
import { consumeHeteroSteer } from '@/server/services/aiAgent/steerQueue/hetero';

import { persistCodexTurnProvenance } from '../heteroProvenance';
import { applyMainIntent, applySubagentIntent } from './applyIntents';
import { eventKey, operationStates } from './operationState';
import {
  loadOrCreateState,
  recoverLastToolMessageFromDb,
  refreshMainStateFromDb,
  refreshSubagentRunsFromDb,
  refreshToolMessageIndex,
  syncAssistantPointerForAdvancedStep,
} from './stateSync';
import type { HeterogeneousPersistenceHandlerDeps, OperationState } from './types';

export { __resetOperationStatesForTesting, StaleHeteroOperationError } from './operationState';
export type { HeterogeneousPersistenceHandlerDeps } from './types';

const log = debug('lobe-server:hetero-agent:persistence');

/** What a batch asks of its producer. */
export interface HeterogeneousIngestOutcome {
  /** Channels the producer must resend whole: their `splice` started beyond the persisted text. */
  resyncSnapshots: HeteroResyncChannel[];
}

const generateThreadId = () => `thd_${createNanoId(16)()}`;

/** A `newStep` carrying `externalSignal` opens a signal turn (a background task's wake-up). */
const opensSignalTurn = (event: AgentStreamEvent): boolean =>
  event.type === 'stream_start' && !!event.data?.newStep && !!event.data?.externalSignal;

/** A `user_message` replay from Claude Code (see `consumeSteer`). */
const isSteerReplay = (
  event: AgentStreamEvent,
): event is AgentStreamEvent & { data: { uuid: string } } =>
  event.type === 'step_complete' &&
  event.data?.phase === 'user_message' &&
  typeof event.data?.uuid === 'string' &&
  getEventScope(event).kind === 'main';

/**
 * Whether `handleEvent` hands the event to the main-agent reducer; steer replays
 * and mode reports are consumed before it.
 */
const reachesMainReducer = (event: AgentStreamEvent): boolean =>
  !isSteerReplay(event) &&
  !(
    event.type === 'step_complete' &&
    (isPermissionModeReport(event.data) || isCollaborationModeReport(event.data))
  );

/**
 * Events whose reducers can read or mutate a tool row.
 *
 * Pure text/reasoning and metadata batches only need the assistant projection.
 * Tool-facing and terminal batches refresh the full index first so approval
 * writes, old-row edits and another replica's tool rows are always visible.
 */
const needsToolMessageIndex = (event: AgentStreamEvent): boolean => {
  if (event.type === 'stream_chunk') {
    return event.data?.chunkType === 'tool_state' || event.data?.chunkType === 'tools_calling';
  }

  return (
    event.type === 'tool_result' ||
    event.type === 'agent_intervention_request' ||
    event.type === 'agent_intervention_response' ||
    event.type === 'background_task' ||
    event.type === 'agent_runtime_end' ||
    event.type === 'error'
  );
};

/** Subagent turns live in their thread; only main-agent step boundaries name a main assistant. */
const isMainStreamStart = (event: AgentStreamEvent): boolean =>
  event.type === 'stream_start' && getEventScope(event).kind === 'main';

/** Events that need the latest durable main-chain parent before reduction. */
const needsSpineMessage = (event: AgentStreamEvent): boolean =>
  isSteerReplay(event) || (isMainStreamStart(event) && !!event.data?.newStep);

/** `parentToolCallId`s of the subagent runs a batch writes to. */
const subagentParentsOf = (events: AgentStreamEvent[]): Set<string> => {
  const parents = new Set<string>();
  for (const event of events) {
    const scope = getEventScope(event);
    if (scope.kind === 'subagent') parents.add(scope.ctx.parentToolCallId);
  }
  return parents;
};

/** The raw text a CLI would have echoed into the answer for this failure. */
const errorEchoText = (error: { body?: Record<string, unknown>; message?: string }): string => {
  const body = error.body ?? {};
  const candidate = [body.stderr, body.message, error.message].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );

  return candidate ?? '';
};

/**
 * Server-side persistence for `lh hetero exec` event streams. Mirrors the
 * desktop renderer's `executeHeterogeneousAgent` (1.8k lines) for the DB
 * concerns only — IPC, store dispatch, notifications, refresh hooks all
 * live host-side and are intentionally absent here.
 *
 * Phase 2b scope:
 *
 *   1. 3-phase tool persist (assistant.tools[] pre-register → tool message
 *      create → backfill `result_msg_id`)
 *   2. Subagent thread + per-turn assistant chaining + finalize on parent
 *      tool_result
 *   3. Step boundary handling (new assistant per `stream_start { newStep }`)
 *   4. Per-turn metadata persistence (`step_complete` w/ `phase=turn_metadata`)
 *   5. Final content / reasoning flush on `agent_runtime_end` / `error`
 *
 * Failure semantics (differs from the renderer's optimistic UI posture):
 *
 *   - DB writes propagate exceptions instead of swallowing them. A throw
 *     bubbles to `ingest`, leaving the offending event un-marked in
 *     `processedKeys` so the BatchIngester's outer retry replays it.
 *     Idempotent state updates (per-tool `persistedIds`, payload de-dup,
 *     `ThreadModel.onConflictDoNothing`) make replays safe.
 *   - Renderer-only "log + continue" no longer applies — the server is
 *     authoritative for cloud runs, so silent partial writes would diverge
 *     DB from what the WS subscribers see.
 *
 * Multi-replica caveat: state is per-Node-process. Cloud sandbox routing
 * must be sticky to a single replica per operationId, otherwise turn
 * boundaries on the second replica would lose the chain-parent and
 * pre-existing tool map. (Phase 3 sandbox owns the endpoint per-instance,
 * so this is not a problem in practice.)
 */
export class HeterogeneousPersistenceHandler {
  private readonly deps: HeterogeneousPersistenceHandlerDeps;

  constructor(deps: HeterogeneousPersistenceHandlerDeps) {
    this.deps = deps;
  }

  /**
   * Process a batch of events for an operation. Sequential within the batch.
   *
   * Idempotency contract: an event is marked `processed` ONLY after its
   * handler resolves cleanly. If a handler throws, the event stays unmarked
   * so a follow-up retry processes it again, and the throw bubbles to
   * `heteroIngest` → tRPC → BatchIngester so the producer re-sends. Events
   * that already succeeded earlier in the batch are skipped on retry via
   * the dedupe map, so the retry only re-runs the failed event onward.
   */
  async ingest(params: {
    assistantMessageId?: string;
    /**
     * Called once the batch is known to apply (no splice gap), before its first
     * side effect, so the caller can start its own side effects (the trace log
     * append) in parallel with the persistence below. Not called on a resync.
     */
    beforeApply?: () => void;
    events: AgentStreamEvent[];
    operationId: string;
    topicId: string;
  }): Promise<HeterogeneousIngestOutcome> {
    const refreshSpine = params.events.some(needsSpineMessage);
    const loaded = await loadOrCreateState(
      this.deps,
      params.operationId,
      params.topicId,
      params.assistantMessageId,
      { refreshSpine },
    );
    const state = loaded.state;
    let rehydratedAssistantId = loaded.rehydratedAssistantId;
    const batchMaxStepIndex = Math.max(...params.events.map((event) => event.stepIndex));

    // A different Lambda may have already processed `stream_start { newStep }`
    // and persisted `heteroCurrentMsgId` for this operation. Warm instances keep
    // their operation state in memory, so without an explicit resync they would
    // keep appending later-step chunks to the PREVIOUS assistant row. Only resync
    // when the incoming batch advances beyond the step this instance has seen.
    if (!this.deps.delegated && batchMaxStepIndex > state.lastStepIndex) {
      rehydratedAssistantId =
        (await syncAssistantPointerForAdvancedStep(this.deps, state, refreshSpine)) ??
        rehydratedAssistantId;
    }

    const subagentParents = subagentParentsOf(params.events);

    // Cold creation and an advanced-step pointer sync already restore both
    // projections. Warm text/reasoning batches only need the assistant row;
    // defer the topic-wide tool scan until a reducer can actually use it.
    if (rehydratedAssistantId !== state.main.currentAssistantId) {
      if (params.events.some(needsToolMessageIndex)) {
        await refreshToolMessageIndex(this.deps, state);
      }
      await refreshMainStateFromDb(this.deps, state, refreshSpine);
    }
    await refreshSubagentRunsFromDb(this.deps, state, subagentParents);
    // Only a batch that opens a signal turn needs the tool anchor; skip the
    // lookup for the rest. Re-read it even when warm: another replica may have
    // persisted a newer tool since this one last saw the run.
    if (params.events.some(opensSignalTurn)) {
      await recoverLastToolMessageFromDb(this.deps, state);
    }

    // All-or-nothing: a splice that would leave a gap against the restored text
    // means the producer's view is ahead of ours. Applying the rest of the batch
    // would lose the tail when the gapped splice is a message's last snapshot (or
    // the batch crosses a message boundary), so apply nothing and let the
    // producer resend the whole batch with those channels sent as `replace`.
    const gapped = this.findSnapshotGaps(state, params.events);
    if (gapped.length > 0) {
      // Structured and content-free: only the operation and which channels.
      console.warn(
        '[hetero-ingest] splice snapshot gap, requesting resync op=%s channels=%s',
        state.operationId,
        gapped.join(','),
      );
      return { resyncSnapshots: gapped };
    }
    params.beforeApply?.();
    state.main.resyncSnapshots = [];

    for (const event of params.events) {
      const key = eventKey(event);
      if (!this.deps.delegated && state.processedKeys.has(key)) {
        log('skip duplicate event %s op=%s', key, state.operationId);
        continue;
      }

      // NOTE: do NOT mark `processed` before the handler runs. Marking up
      // front would silently swallow event-level failures — the BatchIngester
      // would ack OK while DB state diverges from the renderer's view. Mark
      // only on success so a retry can complete the lost write.
      const spineBefore = state.main.lastSpineMessageId;
      await this.handleEvent(state, event);
      if (isMainStreamStart(event)) {
        state.streamStartAssistantIds.set(key, state.main.currentAssistantId);
        const steer = state.steerMessages.get(spineBefore);
        if (steer && state.main.lastSpineMessageId !== spineBefore) {
          state.streamStartParentMessages.set(key, steer);
        }
      }
      state.processedKeys.add(key);
      state.lastStepIndex = Math.max(state.lastStepIndex, event.stepIndex);
    }

    // Flush accumulated content after every batch so a subsequent replica
    // picking up this operation always sees the latest content in the DB,
    // even if it never processes a step boundary or terminal event.
    await this.flushBatchContent(state);
    await this.flushSubagentContent(state, subagentParents);

    // The pre-check makes a gap here unreachable; the reducer still skips such a
    // splice (never appends it). Acking a resync now would be wrong: the batch's
    // events are already latched as processed, so a resend would be skipped whole.
    if ((state.main.resyncSnapshots ?? []).length > 0) {
      if (this.deps.delegated) throw new Error('Splice baseline changed');
      console.warn(
        '[hetero-ingest] splice snapshot gap after pre-check, skipped op=%s channels=%s',
        state.operationId,
        (state.main.resyncSnapshots ?? []).join(','),
      );
    }
    return { resyncSnapshots: [] };
  }

  /**
   * Dry-run the batch through the main-agent reducer on the restored state and
   * return the snapshot channels where a `splice` would start beyond the text
   * held at that point. Walking with the reducer itself (a replace sets the
   * length, a splice applies at its offset, a new message resets, a stale seq or
   * an already processed event is skipped) keeps one source for the rule. Free
   * for batches without a splice. A throwing reducer is left to the real pass.
   */
  private findSnapshotGaps(
    state: OperationState,
    events: AgentStreamEvent[],
  ): HeteroResyncChannel[] {
    if (!events.some((event) => (event.data as any)?.snapshotMode === 'splice')) return [];

    const gapped = new Set<HeteroResyncChannel>();
    let main: MainAgentRunState = { ...state.main, resyncSnapshots: [] };
    const ctx = this.mainReduceCtx(state);
    try {
      for (const event of events) {
        if (state.processedKeys.has(eventKey(event)) || !reachesMainReducer(event)) continue;
        main = { ...reduceMainAgent(main, event, ctx).state };
        for (const channel of main.resyncSnapshots ?? []) gapped.add(channel);
      }
    } catch {
      return [];
    }
    return [...gapped];
  }

  /**
   * Events of the batch not yet successfully published to the live stream.
   * See `OperationState.publishedKeys` for why this gate is separate from
   * the persistence dedupe. Without state (already finished, or a retry on
   * a cold replica) every event is treated as unpublished — degrading to
   * republish-all. Main-agent text/reasoning survive that via their
   * `replace`-snapshot seq guards; the accepted cross-replica residuals are
   * subagent text (append semantics), tool lifecycle replays (benign client
   * upserts), and a duplicate trace fold — closing those needs a durable
   * publish identity (tracked follow-up), not a bigger in-memory map.
   */
  filterUnpublishedEvents(operationId: string, events: AgentStreamEvent[]): AgentStreamEvent[] {
    const state = operationStates.get(operationId);
    if (!state) return events;

    return events.filter((event) => !state.publishedKeys.has(eventKey(event)));
  }

  /**
   * Wire `data` for an event about to be published.
   *
   * A main-agent `stream_start` carries the assistant row it resolved to as
   * `assistantMessage.id`. CLI adapters never know the server's message ids,
   * so without it a subscriber can only infer each step's row from where it
   * started. A reconnect starts from `runningOperation.assistantMessageId`,
   * the newest row, so its full replay wrote every earlier step onto that row.
   *
   * A `user_message` replay that delivered a steer carries that user message
   * as `steerMessage`, so the client shows it as soon as Claude Code reads it
   * instead of when its reply starts (the tray drops it at the same moment).
   *
   * Without state (a retry on a cold replica) the event goes out unchanged
   * and the client falls back to its DB lookup.
   */
  publishData(operationId: string, event: AgentStreamEvent): AgentStreamEvent['data'] {
    const state = operationStates.get(operationId);
    if (isSteerReplay(event)) {
      const steerMessage = state?.steerMessages.get(event.data.uuid);
      return steerMessage ? { ...event.data, steerMessage } : event.data;
    }

    const key = eventKey(event);
    const assistantId = state?.streamStartAssistantIds.get(key);
    if (!assistantId) return event.data;

    const parentMessage = state?.streamStartParentMessages.get(key);
    return {
      ...event.data,
      assistantMessage: { id: assistantId },
      ...(parentMessage ? { parentMessage } : {}),
    };
  }

  /** Latch an event as published so a batch retry skips its XADD. */
  markEventPublished(operationId: string, event: AgentStreamEvent): void {
    const state = operationStates.get(operationId);
    if (!state) return;

    const key = eventKey(event);
    state.publishedKeys.add(key);
    state.streamStartAssistantIds.delete(key);
    state.streamStartParentMessages.delete(key);
  }

  /**
   * Flush trailing accumulators and drop the per-operation state.
   *
   * Resume id source: CC's `--resume <sessionId>` token comes from the
   * adapter's cached `system:init.session_id`. The heterogeneous-agent service
   * settles topic-level resume ownership after this flush.
   *
   * Use when:
   * - A heterogeneous operation reaches a terminal producer callback.
   *
   * Expects:
   * - The operation state was created by ingest or can be bootstrapped from the topic marker.
   *
   * Returns:
   * - A promise that resolves after any finish-only error is projected and state is released.
   */
  async finish(params: {
    assistantMessageId?: string;
    error?: { body?: Record<string, unknown>; message: string; type: string };
    operationId: string;
    result: 'success' | 'error' | 'cancelled' | 'interrupted';
    /**
     * Needed to bootstrap state for a failed run that never ingested: a
     * process-level failure (spawn ENOENT, auth printed straight to stderr)
     * produces ZERO stream events, so no ingest ever created an
     * `OperationState` for this op.
     */
    topicId?: string;
  }): Promise<void> {
    let state = operationStates.get(params.operationId);
    let rehydratedAssistantId: string | undefined;

    // A run that died before producing any stream event has no state — but its
    // terminal error must still land on the assistant message HERE, before the
    // caller publishes `agent_runtime_end`. The client refetches messages on
    // that event, so deferring the write to CompletionLifecycle (which runs
    // after the publish) races the refetch and the error card doesn't render
    // live. Bootstrap from topic.metadata.runningOperation like ingest does;
    // a stale/mismatched operation stays a no-op.
    if (!state && params.topicId) {
      try {
        const loaded = await loadOrCreateState(
          this.deps,
          params.operationId,
          params.topicId,
          params.assistantMessageId,
          { allowMissingRunningOperation: true, refreshSpine: false },
        );
        state = loaded.state;
        rehydratedAssistantId = loaded.rehydratedAssistantId;
      } catch (error) {
        log(
          'finish bootstrap failed op=%s topic=%s err=%O',
          params.operationId,
          params.topicId,
          error,
        );
        return;
      }
    }
    if (!state) return;

    try {
      // A producer may finish without ingesting its final stream event. Close
      // its pending questions before the caller publishes runtime_end. Refresh
      // only the intervention projection: finish must not flush stale text.
      if (rehydratedAssistantId !== state.main.currentAssistantId) {
        await refreshToolMessageIndex(this.deps, state);
      }
      const terminal = reduceMainAgent(
        state.main,
        { type: 'agent_runtime_end' },
        this.mainReduceCtx(state),
      );
      for (const intent of terminal.intents) {
        if (intent.kind === 'setToolIntervention') {
          await applyMainIntent(this.deps, state, intent, state.lastStepIndex);
        }
      }
      if (params.error) await this.persistFinishError(state, params.error);
    } finally {
      operationStates.delete(params.operationId);
    }
  }

  /**
   * Persist the CLI's native session id as the run's resume binding: on
   * `topic.metadata.heteroSessionId` for the conversation's own agent, or on
   * the isolation thread's metadata for a sub-agent (the topic's binding is
   * not its to take). `TopicModel.updateMetadata` merges into existing JSONB
   * so this does NOT clobber `runningOperation` / `workingDirectory` / other
   * peer fields.
   */
  private async persistSessionId(state: OperationState, sessionId: string): Promise<void> {
    const { threadId, topicId } = state;
    try {
      if (threadId) {
        const thread = await this.deps.threadModel.findById(threadId);
        if (thread?.type === ThreadType.Isolation) {
          await this.deps.threadModel.update(threadId, {
            metadata: { ...thread.metadata, heteroSessionId: sessionId },
          });
          log('persisted sessionId thread=%s sessionId=%s', threadId, sessionId);
          return;
        }
      }
      // The run's own session replaces whatever a machine move left to restore.
      await this.deps.topicModel.updateMetadata(topicId, {
        heteroSessionCarryover: undefined,
        heteroSessionId: sessionId,
      });
      log('persisted sessionId topic=%s sessionId=%s', topicId, sessionId);
    } catch (err) {
      log('persistSessionId failed topic=%s thread=%s err=%O', topicId, threadId, err);
    }
  }

  // ─── Event dispatch ──────────────────────────────────────────────────────

  private async handleEvent(state: OperationState, event: AgentStreamEvent): Promise<void> {
    if (this.deps.delegated) {
      // External progress is not a user command or a permission grant.
      if (event.type === 'agent_intervention_response' || event.type === 'caller_tool_response')
        throw new Error('Unsupported delegated control event');
      if (
        event.type === 'step_complete' &&
        (isPermissionModeReport(event.data) || isCollaborationModeReport(event.data))
      )
        return;
    }
    if (isSteerReplay(event)) {
      await this.consumeSteer(state, event.data.uuid);
      return;
    }
    // Claude Code's mode, incl. the switch it makes when a plan is approved:
    // the topic's next run starts in it, and the composer chip shows it.
    if (event.type === 'step_complete' && isPermissionModeReport(event.data)) {
      await this.deps.topicModel.updateMetadata(state.topicId, {
        ...permissionModeReportPatch(event.data),
        heteroPermissionModeReportPending: null,
      });
      return;
    }
    // Codex Plan switch: a thread back in `default` clears the pending reset;
    // the switch follows Codex only where Codex disagrees with the request.
    if (event.type === 'step_complete' && isCollaborationModeReport(event.data)) {
      const patch = collaborationModeReportPatch(event.data);
      if (Object.keys(patch).length > 0) {
        await this.deps.topicModel.updateMetadata(state.topicId, patch);
      }
      return;
    }
    await this.reduceAndApply(state, event);
  }

  /**
   * Claude Code picked up a message the producer typed into its live session.
   * Write it as a steer user message on the run's spine; the next turn opens
   * under it. A replay that is not a delivery (the run's own prompt) is ignored.
   */
  private async consumeSteer(state: OperationState, messageId: string): Promise<void> {
    const steer = await consumeHeteroSteer(this.deps.messageModel, {
      agentId: state.agentId,
      ...(this.deps.delegated && { delegated: true }),
      messageId,
      operationId: state.operationId,
      parentId: state.main.lastSpineMessageId,
      threadId: state.threadId,
      topicId: state.topicId,
    });
    // A delegated producer can only acknowledge an issued delivery. It may
    // neither point at another user row nor supply a new message body.
    if (!steer && this.deps.delegated) throw new Error('Unknown delegated steer');
    if (!steer) return;

    state.main = { ...state.main, lastSpineMessageId: steer.id };
    state.steerMessages.set(steer.id, { ...steer, agentId: state.agentId ?? null, role: 'user' });
  }

  // ─── Main-agent reducer interpreter ──────────────────────────────────────

  private mainReduceCtx(state: OperationState): MainAgentReduceCtx {
    return {
      agentId: state.agentId,
      newId: (kind) => (kind === 'thread' ? generateThreadId() : `msg_${createNanoId(18)()}`),
      toolMessageIds: state.toolMsgIdByCallId,
      topicId: state.topicId,
    };
  }

  /**
   * Single reducer entry point for the server persistence path. The reducer owns
   * both the main thread and nested subagent runs; this interpreter only applies
   * declarative intents to DB models. State commits after every intent succeeds,
   * so a failing DB write leaves the event unmarked and the BatchIngester retry
   * replays it against the previous reducer state.
   */
  private async reduceAndApply(state: OperationState, event: AgentStreamEvent) {
    // Capture the CC-native session id off the stream_start stream so every
    // message persisted below carries the session it belongs to. Stable per
    // run; the copy is what makes a mid-topic session fork detectable.
    if (event.type === 'stream_start') {
      const sid = (event.data as { sessionId?: string } | undefined)?.sessionId;
      if (typeof sid === 'string' && sid.length > 0 && sid !== state.heteroSessionId) {
        state.heteroSessionId = sid;
        // Persist the resume token the moment CC reports it, not only on a clean
        // `finish()`. A stuck run is abandoned by the inactivity watchdog via
        // AbandonOperationService, which never calls finish() — so a run that
        // produced a valid session id but got killed before finishing would
        // otherwise leave `topic.metadata.heteroSessionId` empty, forcing the
        // next turn to spawn a fresh CC session and drop all `--resume` history.
        // Writing it here makes resume survive abandon. The terminal service
        // path may still overwrite it after verifying topic ownership.
        if (this.deps.delegated) {
          // The initial provider event may contain only its native session id.
          // Persist it even when no text follows in this transaction.
          await this.deps.messageModel.updateMetadata(state.main.currentAssistantId, {
            heteroSessionId: sid,
            operationId: state.operationId,
          });
        } else await this.persistSessionId(state, sid);
      }
    }

    if (event.type === 'stream_start' && typeof event.data?.codexTurnId === 'string') {
      state.codexTurnId = event.data.codexTurnId;
      await persistCodexTurnProvenance(this.deps.messageModel, state);
    }

    const { intents, state: next } = reduceMainAgent(state.main, event, this.mainReduceCtx(state));
    if (this.deps.delegated) {
      // A token may span more than one source event. Protect the joined
      // value before either a turn boundary or a periodic flush can store it.
      const { scrubText } = this.deps.delegated;
      if (next.accContent !== state.main.accContent) next.accContent = scrubText(next.accContent);
      if (next.accReasoning !== state.main.accReasoning)
        next.accReasoning = scrubText(next.accReasoning);
    }

    for (const intent of intents) {
      if ('threadId' in intent) {
        await applySubagentIntent(this.deps, state, intent as SubagentIntent);
      } else {
        await applyMainIntent(this.deps, state, intent as MainAgentIntent, event.stepIndex);
      }
    }

    state.main = next;
  }

  /**
   * Persist an error supplied only by `heteroFinish` without rewriting streamed content.
   *
   * `heteroIngest` is the single writer for content and reasoning. A finish request can
   * reach a warm serverless replica whose accumulator predates a newer snapshot written
   * by another replica; replaying that accumulator here would roll the final answer back.
   */
  private async persistFinishError(
    state: OperationState,
    error: { body?: Record<string, unknown>; message: string; type: string },
  ) {
    const updateValue: Record<string, any> = {};
    const clearsEcho = error.body?.clearEchoedContent === true;
    // One read serves both decisions below.
    const persisted =
      clearsEcho || !isHeteroStatusGuideErrorData(error.body)
        ? await this.deps.messageModel.findById(state.main.currentAssistantId)
        : undefined;
    // `clearEchoedContent` marks an error the CLI may ALSO have printed into
    // the answer — it does not mean the answer is disposable. Quota rejections
    // carry the flag too, and a run that worked for ten minutes before its
    // weekly window closed must keep what it wrote, so only an exact echo is
    // dropped (same rule as the client and the coordinator reducer).
    if (clearsEcho && isEchoedErrorText(persisted?.content, errorEchoText(error))) {
      updateValue.content = '';
    }
    // Same canonical normalization as the in-stream `setError` path — the CLI's
    // free-form `{ message, type }` runs through formatErrorForState so the
    // finish-only write and the in-stream write produce one classified error shape.
    // A structured `body` (status-guide error: agentType + code) passes
    // through untouched — the client's guide UI gates on it.
    //
    // Never DOWNGRADE, though: the in-stream `setError` path may already have
    // persisted the adapter's classified status-guide error on this assistant,
    // while older CLIs flatten the finish error to a bare `{ message }`.
    // Overwriting would demote the client from the dedicated guide card to
    // the generic error alert — keep the richer persisted error instead.
    const overwritesGuideError =
      !isHeteroStatusGuideErrorData(error.body) &&
      isHeteroStatusGuideErrorData(persisted?.error?.body);
    if (!overwritesGuideError) updateValue.error = formatErrorForState(error);

    if (Object.keys(updateValue).length > 0) {
      await this.deps.messageModel.update(state.main.currentAssistantId, updateValue);
    }
  }

  /**
   * Write accumulated content/reasoning to DB after every ingest batch.
   * This ensures a subsequent replica always finds the latest text in the DB
   * even if the current replica never processes a step-boundary or terminal
   * event (which are the normal flush triggers).
   */
  private async flushBatchContent(state: OperationState): Promise<void> {
    if (!state.main.accContent && !state.main.accReasoning) return;
    // Content never moves backwards. A request that timed out on one replica can
    // still run to its flush after the producer's retry (served by another
    // replica) already stored a newer snapshot; writing then would roll the
    // message back. The model compares the row's stored snapshot seqs with this
    // write's inside one UPDATE (no read first), per channel; the equal-seq case
    // (raw deltas, or a redelivery) is a plain idempotent write.
    // The first assistant is seeded before the heterogeneous operation exists.
    // Stamp every durable main reply so ordinary completion lookups stay scoped to this run.
    // The seq stamps travel as `textSeq` / `reasoningSeq`; left in the metadata
    // they would overwrite a newer stored stamp.
    const {
      heteroReasoningSnapshotSeq: _reasoningSeq,
      heteroTextSnapshotSeq: _textSeq,
      ...turnMetadata
    } = state.main.turnMetadata;
    const result = await this.deps.messageModel.updateStreamedContent(
      state.main.currentAssistantId,
      {
        ...(state.main.accContent ? { content: state.main.accContent } : {}),
        metadata: { ...turnMetadata, operationId: state.operationId },
        ...(state.main.accReasoning ? { reasoning: { content: state.main.accReasoning } } : {}),
        reasoningSeq: state.main.lastReasoningSnapshotSeq || undefined,
        textSeq: state.main.lastTextSnapshotSeq || undefined,
      },
    );
    if (!result.applied) log('skip stale flush op=%s', state.operationId);
  }

  /**
   * Subagent counterpart of {@link flushBatchContent}, limited to the runs this
   * batch wrote to. Without it, a turn whose text spans replicas loses the part
   * the earlier replica only held in memory.
   */
  private async flushSubagentContent(state: OperationState, parents: Set<string>): Promise<void> {
    for (const parentToolCallId of parents) {
      const run = state.main.subagents.runs.get(parentToolCallId);
      if (!run || (!run.accContent && !run.accReasoning)) continue;
      const update: Record<string, any> = {};
      if (run.accContent) update.content = run.accContent;
      if (run.accReasoning) update.reasoning = { content: run.accReasoning };
      await this.deps.messageModel.update(run.currentAssistantId, update);
    }
  }
}
