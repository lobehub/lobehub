import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { type ISnapshotStore, parseOperationId } from '@lobechat/agent-tracing';
import type { LobeChatDatabase } from '@lobechat/database';
import {
  type LocalHeterogeneousAgentType,
  type LocalRuntimeHeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import {
  readHeterogeneousErrorContext,
  toHeterogeneousRunError,
} from '@lobechat/heterogeneous-agents/errors';
import {
  classifyHeteroProcessFailure,
  isHeteroStatusGuideErrorData,
} from '@lobechat/heterogeneous-agents/processFailure';
import {
  HETERO_TEXT_SPLICE_CAPABILITY,
  type HeteroResyncChannel,
} from '@lobechat/heterogeneous-agents/textSnapshot';
import {
  AgentRuntimeErrorType,
  type ChatMessageError,
  ThreadStatus,
  ThreadType,
} from '@lobechat/types';
import debug from 'debug';

import {
  type AgentOutputSecretDetection,
  onAgentOutputSecretsDetected,
} from '@/business/server/agentOutputSecrets';
import { mirrorInterventionsToChannel } from '@/business/server/channel/interventionMirror';
import {
  AgentOperationModel,
  type HeteroIngestRejectionMarker,
  type HeteroIngestRejectionReason,
} from '@/database/models/agentOperation';
import { AgentOperationTotalsModel } from '@/database/models/agentOperationTotals';
import { MessageModel } from '@/database/models/message';
import { ThreadModel } from '@/database/models/thread';
import { TopicModel } from '@/database/models/topic';
import { createStreamEventManager } from '@/server/modules/AgentRuntime/factory';
import { shouldRecordGatewayError } from '@/server/modules/AgentRuntime/gatewayErrorRecord';
import { type IStreamEventManager } from '@/server/modules/AgentRuntime/types';
import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';
import type { OperationCompletionShareVisitor } from '@/server/services/agentRuntime/CompletionLifecycle/types';
import type { SerializedHook } from '@/server/services/agentRuntime/hooks/types';
import { createDefaultSnapshotStore } from '@/server/services/agentRuntime/snapshotStore';
import { releaseHeteroSteers } from '@/server/services/aiAgent/steerQueue/hetero';
import { redisService } from '@/server/services/redis';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';
import { instantiateVerifyPlanOnStart } from '@/server/services/verify';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { settleHeteroTrace, toOperationTotals, writePreparedHeteroTrace } from './finalizeTrace';
import {
  HeterogeneousPersistenceHandler,
  StaleHeteroOperationError,
} from './HeterogeneousPersistenceHandler';
import {
  type HeteroTraceLog,
  HeteroTraceRecorder,
  type HeteroTraceTotals,
} from './HeteroTraceRecorder';
import { readIngestRejection } from './ingestRejection';
import { redactOutputSecrets } from './outputSecrets';
import { settlePermissionModeReport } from './permissionModeReport';
import { resolveRunMeterSignal } from './runMeterSignal';
import { endHeteroRun, shouldIgnoreIdleHeteroHeartbeat, signalHeteroRun } from './runReport';

const log = debug('lobe-server:hetero-agent-service');

/** Producers that stream through `heteroIngest`: local CLIs and bundled runtimes. */
export type HeterogeneousAgentType =
  LocalHeterogeneousAgentType | LocalRuntimeHeterogeneousAgentType;

/**
 * - `cancelled`: an intermediate stop signal; a terminal callback follows.
 * - `interrupted`: the agent stopped its own turn (Claude Code after the user
 *   rejects a tool approval). Terminal like `success`/`error`, but neither a
 *   delivery nor a failure: no error, works, or queued follow-up.
 */
export type HeterogeneousFinishResult = 'success' | 'error' | 'cancelled' | 'interrupted';

export interface HeterogeneousIngestParams {
  agentType: HeterogeneousAgentType;
  /** Forwarded from the sandbox LOBEHUB_ASSISTANT_MESSAGE_ID env var.
   * Passed through to the persistence handler so loadOrCreateState can skip
   * the topic.metadata DB read on cold Lambda instances. */
  assistantMessageId?: string;
  events: AgentStreamEvent[];
  operationId: string;
  topicId: string;
}

/**
 * Outcome of one ingest batch, reported back to the producer.
 *
 * A refused batch is NOT an error the producer should retry — the operation it
 * belongs to is over as far as the server is concerned, and every later batch
 * will be refused too. It IS, however, a failure of the run: the producer's
 * output is not being persisted, so it must stop pushing and finish as failed
 * rather than exit 0 on an empty turn.
 */
export interface HeterogeneousIngestResult {
  accepted: boolean;
  /**
   * Features this server applies to what it ingests, sent on an accepted batch.
   * The CLI and the server deploy independently, so the CLI starts using a newer
   * wire format (`text-splice`) only after seeing it here; an older server omits
   * the field and keeps receiving the format it understands.
   */
  capabilities?: string[];
  reason?: HeteroIngestRejectionReason;
  /**
   * The server applied NOTHING from this batch (no persist, publish or trace
   * append): a `splice` of these channels would start beyond the text it holds
   * (a cold replica whose stored copy lags the producer). The producer resends
   * the same batch with every splice of these channels sent whole (`replace`).
   * Omitted when empty.
   */
  resyncSnapshots?: HeteroResyncChannel[];
}

export interface HeterogeneousFinishParams {
  agentType: HeterogeneousAgentType;
  /** Initial assistant placeholder supplied by the producer. This remains
   * usable when gateway completion wins the race and clears runningOperation
   * before the CLI's terminal callback reaches the server. */
  assistantMessageId?: string;
  /**
   * CLI-reported failure. `body`, when present, is the structured status-guide
   * error (`agentType` + `code` + details) persisted verbatim as the
   * `ChatMessageError.body`.
   */
  error?: { body?: Record<string, unknown>; message: string; type: string };
  operationId: string;
  result: HeterogeneousFinishResult;
  /** True only when the producer proved the requested native session unusable. */
  resumeSessionInvalidated?: boolean;
  /**
   * Native CLI session id (e.g. CC's per-cwd session). Used in phase 2c to
   * persist on `topic.metadata` so a subsequent `lh hetero exec` run can
   * resume context.
   */
  sessionId?: string;
  topicId: string;
}

type HeterogeneousFinishError = NonNullable<HeterogeneousFinishParams['error']>;

/** The operation's terminal status for a finish result (`cancelled` is a stop). */
const toCompletionReason = (result: HeterogeneousFinishResult) =>
  result === 'success' ? ('done' as const) : result === 'error' ? 'error' : 'interrupted';

const isInterventionEvent = (event: AgentStreamEvent) =>
  event.type === 'agent_intervention_request' || event.type === 'agent_intervention_response';

/**
 * A producer's clean `agent_runtime_end` must stay off the stream: heteroFinish
 * publishes the run's end after clearing the topic's running marker, and an
 * earlier end lets a client reconnect on that marker and complete the run twice.
 * A stop stays published because a CLI that exits 0 reports it to heteroFinish
 * as `success`, so this event is the only signal that the user stopped the run.
 */
const isCleanRuntimeEnd = (event: AgentStreamEvent): boolean => {
  if (event.type !== 'agent_runtime_end') return false;

  const reason = (event.data as { reason?: string } | undefined)?.reason;
  return !reason || reason === 'success' || reason === 'complete';
};

/**
 * Older or partially upgraded `lh hetero exec` producers can flatten an
 * adapter-classified terminal error before calling `heteroFinish`. Reclassify
 * the final payload at the server boundary so a recognizable authentication
 * failure always reaches the message row as the structured status-guide shape
 * (`body.agentType + body.code`) the web client renders.
 */
export const normalizeHeterogeneousFinishError = (
  agentType: HeterogeneousAgentType,
  error: HeterogeneousFinishError | undefined,
): HeterogeneousFinishError | undefined => {
  if (!error) return error;
  const type = AgentRuntimeErrorType.HeteroAgentRuntimeError;
  const normalized = toHeterogeneousRunError({ ...error, type }, agentType);
  if (readHeterogeneousErrorContext(normalized))
    return { ...normalized, message: normalized.message ?? error.message, type };

  // Nothing claimed it. CLIs released before the dedicated type send the generic one.
  const unclassified = toHeterogeneousRunError(
    error as ChatMessageError,
    agentType,
  ) as HeterogeneousFinishError;
  if (isHeteroStatusGuideErrorData(error.body)) return unclassified;

  const body = error.body;
  const bodyDetails = body
    ? [body.message, body.error, body.stderr]
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .join('\n')
    : '';
  const detail = [error.message, bodyDetails].filter(Boolean).join('\n');
  const classified = classifyHeteroProcessFailure({ agentType, detail });

  if (!classified) return unclassified;

  return toHeterogeneousRunError({
    body: { ...classified },
    message: classified.message,
    type,
  }) as HeterogeneousFinishError;
};

/**
 * User-facing failure for a run whose events ingest refused. Deliberately not a
 * status-guide code: nothing is wrong with the user's machine, credentials or
 * the CLI — the turn simply has to be re-sent.
 */
const buildIngestRejectionError = (
  rejection: HeteroIngestRejectionMarker,
): HeterogeneousFinishError => ({
  body: {
    droppedEvents: rejection.droppedEvents,
    reason: rejection.reason,
    rejectedAt: rejection.at,
  },
  message:
    rejection.reason === 'stale-operation'
      ? 'This run was replaced while it was still working, so its output was not saved. Send the message again.'
      : 'This run had already been closed when its output arrived, so nothing was saved. Send the message again.',
  type: AgentRuntimeErrorType.HeteroAgentRuntimeError,
});

export interface HeterogeneousAgentServiceOptions {
  /** Inject a pre-built operation model (used by tests). */
  agentOperationModel?: AgentOperationModel;
  /** Inject a pre-built persistence handler (used by tests). */
  persistenceHandler?: HeterogeneousPersistenceHandler;
  /**
   * The share visitor this run belongs to (from the operation row the dispatch
   * stamped). A visitor's topic and messages are hidden from default-scoped
   * models, so without it every write of the run matches nothing; it also
   * marks the completion as a share run.
   */
  shareVisitor?: OperationCompletionShareVisitor;
  /** Inject a snapshot store (used by tests); defaults to the env-resolved store. */
  snapshotStore?: ISnapshotStore | null;
  /**
   * Start the follow-ups queued behind a finished top-level run as its next
   * turn. Supplied by the caller: that start is the composer pipeline of
   * AiAgentService, which itself dispatches heterogeneous runs through this
   * service. Without it a finished run leaves its queue alone.
   */
  startQueuedFollowUp?: (params: {
    operationId: string;
    scope: SteerQueueScope;
  }) => Promise<unknown>;
  /** Inject a pre-built manager (used by tests). */
  streamEventManager?: IStreamEventManager;
  /** Inject a pre-built TopicModel (used by tests for the resume helper). */
  topicModel?: TopicModel;
  /** Inject the trace log (used by tests); defaults to Redis when it is configured. */
  traceLog?: HeteroTraceLog | null;
  /**
   * Workspace id for scoping internal model reads/writes (messages, topics,
   * threads). Falls back to user-personal scope when omitted.
   */
  workspaceId?: string;
}

/**
 * Server-side ingest handler for heterogeneous agent CLIs (`lh hetero exec`
 * for Amp / Claude Code / CodeBuddy / Codex / OpenCode / Pi / Qoder / TRAE). Receives
 * `AgentStreamEvent` batches from the
 * producer and republishes them through the existing `StreamEventManager`
 * fanout, so renderer-side gateway WS subscribers see the same wire shape
 * regardless of whether the run came from the agent gateway or a CLI process.
 *
 * Phase 2a scope: pure pub/sub. Phase 2b adds DB persistence via
 * `HeterogeneousPersistenceHandler`. Phase 2c persists `sessionId` to
 * `topic.metadata.heterogeneousSessions`.
 */
export class HeterogeneousAgentService {
  private readonly agentOperationModel: AgentOperationModel;
  private readonly db: LobeChatDatabase;
  private readonly messageModel: MessageModel;
  private readonly persistenceHandler: HeterogeneousPersistenceHandler;
  private readonly queuedFollowUpStarter?: HeterogeneousAgentServiceOptions['startQueuedFollowUp'];
  private readonly streamEventManager: IStreamEventManager;
  private readonly topicModel: TopicModel;
  private readonly traceRecorder: HeteroTraceRecorder;
  private readonly shareVisitor?: OperationCompletionShareVisitor;
  private readonly userId: string;
  private readonly workspaceId?: string;

  constructor(
    db: LobeChatDatabase,
    userId: string,
    options: HeterogeneousAgentServiceOptions = {},
  ) {
    this.db = db;
    this.userId = userId;
    const workspaceId = options.workspaceId;
    this.workspaceId = workspaceId;
    this.queuedFollowUpStarter = options.startQueuedFollowUp;
    this.agentOperationModel =
      options.agentOperationModel ?? new AgentOperationModel(db, userId, workspaceId);
    this.shareVisitor = options.shareVisitor;
    const visitorScope = { includeShareVisitor: !!options.shareVisitor };
    this.messageModel = new MessageModel(db, userId, workspaceId, undefined, visitorScope);
    this.streamEventManager = options.streamEventManager ?? createStreamEventManager();
    this.topicModel =
      options.topicModel ?? new TopicModel(db, userId, workspaceId, undefined, visitorScope);
    this.traceRecorder = new HeteroTraceRecorder(
      options.snapshotStore !== undefined ? options.snapshotStore : createDefaultSnapshotStore(),
      options.traceLog !== undefined
        ? options.traceLog
        : redisService.heteroTraceLog.configured()
          ? redisService.heteroTraceLog
          : null,
    );
    this.persistenceHandler =
      options.persistenceHandler ??
      new HeterogeneousPersistenceHandler({
        isOperationLiveOnTopic: (operationId, topicId) =>
          this.agentOperationModel.isRunningOnTopic(operationId, topicId),
        messageModel: this.messageModel,
        threadModel: new ThreadModel(db, userId, workspaceId),
        topicModel: this.topicModel,
        userId,
        workspaceId,
      });
  }

  /** Hand credentials found in a batch to the deployment, after the response. */
  private reportOutputSecrets(
    detection: Omit<AgentOutputSecretDetection, 'userId' | 'workspaceId'>,
  ) {
    log(
      'heteroIngest: redacted %d credential(s) op=%s',
      detection.secrets.length,
      detection.operationId,
    );
    const { userId, workspaceId } = this;
    afterUnscoped(() =>
      onAgentOutputSecretsDetected({
        ...detection,
        userId,
        ...(workspaceId ? { workspaceId } : {}),
      }),
    );
  }

  async heteroIngest(params: HeterogeneousIngestParams): Promise<HeterogeneousIngestResult> {
    const { agentType, operationId, topicId } = params;
    // Credentials the agent printed never reach the DB, the trace or the stream.
    const { events, secrets } = redactOutputSecrets(params.events);
    if (secrets.length > 0) this.reportOutputSecrets({ agentType, operationId, secrets, topicId });

    log(
      'heteroIngest: user=%s topic=%s op=%s type=%s count=%d',
      this.userId,
      topicId,
      operationId,
      agentType,
      events.length,
    );

    if (await shouldIgnoreIdleHeteroHeartbeat(operationId, events)) return { accepted: true };

    const leaseRefreshed = await this.agentOperationModel.touchRunning(operationId);
    if (!leaseRefreshed) {
      log('heteroIngest: ignore terminal or missing operation op=%s', operationId);
      return this.rejectIngest(operationId, 'operation-not-running', events.length);
    }

    const meterSignal = resolveRunMeterSignal(events);
    if (meterSignal) {
      const { userId, workspaceId } = this;
      const signal = { ...meterSignal, operationId, userId, workspaceId };
      void signalHeteroRun(signal, this.agentOperationModel);
    }

    await this.trackCallerToolCalls(operationId, events);

    // Record the execution trace WHILE the batch is persisted and published,
    // and answer only once it is written. The device sends its next batch only
    // after this one is acked, so every R2 round trip here delayed everything
    // the agent printed after it: ~0.7s per batch, ~1.7s when the partial had
    // to be re-read. With Redis it is one append instead. The write still completes on the request (#19736: the
    // next batch may land on another instance and must read it). Events the
    // CLI redelivers after a failure below have already been folded, so the
    // recorder skips them by event key instead of relying on running last.
    // A batch persistence then refuses as stale stays in the trace: it
    // is what the superseded run printed. `appendBatch` never rejects.
    // The append starts once persistence knows the batch applies (`beforeApply`),
    // so a batch answered with a resync is not recorded: the producer resends it
    // and the recorder would otherwise fold it twice. A batch that fails or is
    // refused as stale before that point is still recorded, below.
    let tracing: Promise<void> | undefined;
    const startTracing = () => {
      tracing ??= this.traceRecorder.appendBatch(operationId, events);
    };
    let resynced = false;
    try {
      const result = await this.persistAndPublish(params, events, startTracing);
      resynced = (result.resyncSnapshots?.length ?? 0) > 0;
      return result;
    } finally {
      if (!resynced) startTracing();
      await tracing;
    }
  }

  private async trackCallerToolCalls(operationId: string, events: AgentStreamEvent[]) {
    for (const event of events) {
      const data = (event.data ?? {}) as Record<string, unknown>;
      if (typeof data.toolCallId !== 'string') continue;
      if (event.type === 'caller_tool_request') {
        await redisService.heteroCallerTools.add(operationId, {
          arguments: typeof data.arguments === 'string' ? data.arguments : '{}',
          createdAt: event.timestamp,
          id: data.toolCallId,
          name: String(data.name ?? ''),
        });
      } else if (event.type === 'caller_tool_response' && data.cancelled === true) {
        await redisService.heteroCallerTools.take(operationId, [data.toolCallId]);
      }
    }
  }

  private async persistAndPublish(
    params: HeterogeneousIngestParams,
    events: AgentStreamEvent[],
    beforeApply: () => void,
  ): Promise<HeterogeneousIngestResult> {
    const { assistantMessageId, operationId, topicId } = params;

    // Persist FIRST, then publish — the renderer's gateway handler triggers
    // `fetchAndReplaceMessages` on stream_start / tool_end / step_complete,
    // so DB must already reflect the latest writes when the WS event lands.
    // Persistence failures throw so the CLI BatchIngester retries the batch;
    // events that already landed are skipped via the handler's idempotency
    // map keyed on (stepIndex, type, timestamp).
    try {
      const outcome = await this.persistenceHandler.ingest({
        assistantMessageId,
        beforeApply,
        events,
        operationId,
        topicId,
      });
      const resyncSnapshots = outcome?.resyncSnapshots ?? [];
      // The server applied nothing: no publish either. The producer resends the
      // batch with those channels whole.
      if (resyncSnapshots.length > 0) {
        return {
          accepted: true,
          capabilities: [HETERO_TEXT_SPLICE_CAPABILITY],
          resyncSnapshots,
        };
      }
    } catch (err) {
      if (err instanceof StaleHeteroOperationError) {
        log(
          'heteroIngest: ignore stale batch topic=%s op=%s: %s',
          topicId,
          operationId,
          err.message,
        );
        const { activeOperationId } = err;
        return this.rejectIngest(operationId, 'stale-operation', events.length, activeOperationId);
      }
      throw err;
    }

    // A run answering a Channel request asks its questions there too. Before publishing, so a
    // topic card refetched on the request event already knows it is asked in the Channel.
    if (events.some(isInterventionEvent))
      await mirrorInterventionsToChannel(this.db, { events, operationId, topicId });

    // Publish only events not yet delivered to the stream. The publish gate
    // (`publishedKeys`, peer of the persistence dedupe) makes a BatchIngester
    // retry invisible to live subscribers: a batch that fully succeeded but
    // lost its tRPC response republishes nothing, while one that died
    // mid-publish republishes the unpublished events — each event is latched
    // only after its XADD succeeded (a batch publish: after the whole batch did).
    // Publishing in order preserves stepIndex ordering.
    const unpublished = this.persistenceHandler.filterUnpublishedEvents(operationId, events);
    if (unpublished.length < events.length) {
      log(
        'heteroIngest: skip %d already-published events op=%s',
        events.length - unpublished.length,
        operationId,
      );
    }
    const toPublish: AgentStreamEvent[] = [];
    for (const event of unpublished) {
      if (isCleanRuntimeEnd(event)) {
        this.persistenceHandler.markEventPublished(operationId, event);
        continue;
      }
      toPublish.push(event);
    }
    // Each event already carries operationId; the wire shape matches
    // gateway-driven runs, which also name the step's assistant row on
    // `stream_start` (see `publishData`).
    const wireEvents = toPublish.map((event) => ({
      data: this.persistenceHandler.publishData(operationId, event),
      stepIndex: event.stepIndex,
      type: event.type,
    }));
    if (this.streamEventManager.publishStreamEvents && wireEvents.length > 0) {
      // One round trip for the batch instead of two per event. Each event is
      // latched as its own XADD is reported stored, so a retry after a partly
      // failed batch republishes only the events that did not make it.
      const latched = new Set<number>();
      const latch = (index: number) => {
        if (latched.has(index)) return;
        latched.add(index);
        this.persistenceHandler.markEventPublished(operationId, toPublish[index]);
      };
      await this.streamEventManager.publishStreamEvents(operationId, wireEvents, latch);
      // A manager that reports no per-event progress still resolved: all stored.
      for (const index of toPublish.keys()) latch(index);
    } else {
      for (const [index, event] of toPublish.entries()) {
        await this.streamEventManager.publishStreamEvent(operationId, wireEvents[index]);
        this.persistenceHandler.markEventPublished(operationId, event);
      }
    }

    // Gateway pushes are not awaited (only the ordering barriers are), so some may
    // still be in flight when the ack goes out; a serverless host can freeze the
    // instance right after the response and lose them. Hand the drain to the host
    // so it keeps the invocation alive for them without delaying the ack.
    const { drainPushes } = this.streamEventManager;
    if (drainPushes && toPublish.length > 0) {
      afterUnscoped(() => drainPushes.call(this.streamEventManager, operationId));
    }

    return {
      accepted: true,
      capabilities: [HETERO_TEXT_SPLICE_CAPABILITY],
    };
  }

  /**
   * Turn a discarded batch into a durable, reportable refusal.
   *
   * Two consumers, because either can be missing: the return value lets a
   * current producer stop and finish as failed, while the row marker covers the
   * producers that predate that contract (and any that die before finishing) —
   * `heteroFinish` reads it back and refuses to settle the run as a clean turn.
   * Best-effort on the write: losing the marker must not turn a refusal into a
   * silent acceptance for the producer that CAN act on it.
   */
  private async rejectIngest(
    operationId: string,
    reason: HeteroIngestRejectionReason,
    droppedEvents: number,
    supersededBy?: string,
  ): Promise<HeterogeneousIngestResult> {
    const marker: HeteroIngestRejectionMarker = {
      at: new Date().toISOString(),
      droppedEvents,
      reason,
      ...(supersededBy && { supersededBy }),
    };

    try {
      await this.agentOperationModel.recordHeteroIngestRejection(operationId, marker);
    } catch (err) {
      log('heteroIngest: failed to record rejection op=%s (non-fatal): %O', operationId, err);
    }

    return { accepted: false, reason };
  }

  async heteroFinish(params: HeterogeneousFinishParams): Promise<void> {
    const {
      agentType,
      assistantMessageId: seedAssistantMessageId,
      operationId,
      result: reportedResult,
      resumeSessionInvalidated,
      sessionId,
      topicId,
    } = params;

    // A producer only sees HTTP acks, so it reports success for a run whose
    // output ingest discarded — the CLI did exit 0, it just has no idea none of
    // its work was persisted. That turn is a failure from the user's side: the
    // assistant placeholder never fills in, and settling it as `done` retires
    // the topic/task as if it had been answered. Downgrade it here, where the
    // refusal was recorded, so every terminal consumer below (error bubble,
    // operation row, completion hooks, bot callback) agrees it failed.
    //
    // A run the user's next message replaced is the exception: the conversation
    // moved on to the newer run, so it settles as interrupted, without an error
    // card. A current CLI stops on the refusal and reports `error` itself, so
    // that result is corrected as well.
    const ingestRejection =
      reportedResult === 'success' || reportedResult === 'error'
        ? await readIngestRejection(this.agentOperationModel, operationId)
        : undefined;
    const superseded = !!ingestRejection?.superseded;
    const rejection =
      reportedResult === 'success' && !superseded ? ingestRejection?.marker : undefined;
    const result: HeterogeneousFinishResult = superseded
      ? 'interrupted'
      : rejection
        ? 'error'
        : reportedResult;
    // The CLI sends its terminal error on its own, apart from the ingested
    // events: redact it the same way before it is logged, stored or published.
    const reported = params.error ? redactOutputSecrets([params.error]) : undefined;
    if (reported?.secrets.length) {
      this.reportOutputSecrets({ agentType, operationId, secrets: reported.secrets, topicId });
    }
    const error = superseded
      ? undefined
      : rejection
        ? buildIngestRejectionError(rejection)
        : normalizeHeterogeneousFinishError(agentType, reported?.events[0]);

    if (rejection) {
      log(
        'heteroFinish: downgrading success to error topic=%s op=%s reason=%s dropped=%d',
        topicId,
        operationId,
        rejection.reason,
        rejection.droppedEvents,
      );
    }

    log(
      'heteroFinish: user=%s topic=%s op=%s type=%s result=%s sessionId=%s',
      this.userId,
      topicId,
      operationId,
      agentType,
      result,
      sessionId ?? '<none>',
    );

    if (error?.body?.code === 'auth_required') {
      log(
        'heteroFinish: authentication required user=%s topic=%s op=%s type=%s detail=%s',
        this.userId,
        topicId,
        operationId,
        agentType,
        error.body.stderr ?? error.message,
      );
    }

    // The owning agentId is authoritatively encoded in the operationId
    // (op_<ts>_agt_<id>_tpc_<id>_<suffix>, built at dispatch from the resolved
    // agent), so derive it from there. Reading it back off the final assistant
    // message is unreliable: the message pointer (heteroCurrentMsgId /
    // runningOperation.assistantMessageId) is absent on single-step desktop
    // runs, which dropped agentId and landed the trace snapshot under
    // agent-traces/unknown/... and left terminal hooks without an agentId.
    const agentId = parseOperationId(operationId)?.agentId;
    const completionReason = toCompletionReason(result);
    // Only the real terminal closes the trace (`cancelled` is followed by
    // another finish). Its roll-up is one storage read of the partial, which
    // nothing below writes (the CLI sends finish only after draining its ingest
    // queue), so it runs alongside the settlement instead of
    // after it. Never rejects; a stale finish below drops it unwritten.
    const tracePrepared =
      result === 'cancelled'
        ? undefined
        : this.traceRecorder.prepareFinalize(operationId, {
            agentId,
            completionReason,
            error,
            topicId,
            userId: this.userId,
          });

    // Flush operation-scoped message state before clearing the topic marker.
    // Zero-event failures bootstrap their assistant message from that marker,
    // so settlement must happen afterwards. Topic-level session binding is
    // deferred until ownership has been checked below.
    await this.persistenceHandler.finish({
      assistantMessageId: seedAssistantMessageId,
      error,
      operationId,
      result,
      topicId,
    });
    await redisService.heteroCallerTools
      .clear(operationId)
      .catch((err) => log('heteroFinish: clear caller tool calls (non-fatal): %O', err));
    // `cancelled` is followed by the terminal callback, which settles this.
    if (result !== 'cancelled') {
      await settlePermissionModeReport(this.topicModel, {
        operationId,
        succeeded: result === 'success',
        topicId,
      }).catch((err) => log('heteroFinish: permission mode report (non-fatal): %O', err));
    }

    let serializedHooks: SerializedHook[] | undefined;
    let assistantMessageId = seedAssistantMessageId;
    let isolationThreadId: string | undefined;
    let orchestrationRole: 'member' | 'supervisor' | undefined;
    let staleActiveOperationId: string | undefined;
    // Where the user's follow-ups queue: unknown (and never drained) until the
    // operation row says this is a top-level run.
    let steerScope: SteerQueueScope | undefined;
    // When the run started, so the terminal row keeps its processing time (and the
    // Agent's deliveries their working time) instead of writing it as null.
    let operationStartedAt: Date | undefined;

    // The operation row is the durable lifecycle owner. The frontend may have
    // already consumed the in-stream terminal event and cleared the topic's
    // runningOperation marker before this explicit finish callback arrives.
    try {
      const operation = await this.agentOperationModel.findById(operationId);
      const metadata = operation?.metadata as Record<string, unknown> | null | undefined;
      const operationHooks = metadata?._hooks;
      if (Array.isArray(operationHooks)) serializedHooks = operationHooks as SerializedHook[];
      if (typeof metadata?.assistantMessageId === 'string') {
        assistantMessageId = metadata.assistantMessageId;
      }
      isolationThreadId = operation?.threadId ?? undefined;
      operationStartedAt = operation?.startedAt ?? operation?.createdAt ?? undefined;
      // A child run (group member, sub-agent) is not where the user types.
      if (operation && !operation.parentOperationId) {
        steerScope = { threadId: operation.threadId ?? null, topicId, userId: this.userId };
      }
    } catch (err) {
      log('heteroFinish: failed to load operation lifecycle metadata (non-fatal): %O', err);
    }

    // `cancelled` is only an intermediate process signal. Keep the marker for
    // the following success/error terminal callback, which owns completion.
    if (result !== 'cancelled') {
      try {
        // The producer ended the run, so an approval it was waiting on is gone
        // too (Claude Code exits after the user rejects one).
        const settled = await this.topicModel.settleRunningOperation(
          topicId,
          operationId,
          undefined,
          { settleWaitingForHuman: true },
        );
        if (settled.status === 'conflict') {
          staleActiveOperationId = settled.activeOperationId;
        } else {
          assistantMessageId = settled.assistantMessageId ?? assistantMessageId;
          if (settled.status === 'settled') {
            serializedHooks ??= settled.hooks as SerializedHook[] | undefined;
            isolationThreadId = settled.threadId ?? isolationThreadId;
            orchestrationRole = settled.orchestrationRole;
          }
        }
      } catch (err) {
        log('heteroFinish: failed to settle runningOperation (non-fatal): %O', err);
      }
    }

    // The gateway files an errored run on its error board from this event alone, so
    // it carries the same `errorType` / `reasonDetail` / `recordError` contract as
    // the LLM runtime's end event. Without them every CLI failure, including a
    // user's own Claude Code / Codex session limit, was filed as an empty row.
    const endData = {
      agentType,
      error,
      operationId,
      reason: result,
      sessionId,
      ...(result === 'error' && {
        errorType: error?.type,
        reasonDetail: error?.message,
        recordError: shouldRecordGatewayError({
          error: error as Pick<ChatMessageError, 'attribution' | 'countAsFailure'> | undefined,
          errorType: error?.type,
          provider: agentType,
        }),
      }),
    };

    if (staleActiveOperationId) {
      log(
        'heteroFinish: settle stale finish topic=%s op=%s; current operation is %s',
        topicId,
        operationId,
        staleActiveOperationId,
      );

      // The topic marker belongs to the replacement and must remain intact,
      // but this operation still owns its durable row and stream. Settle those
      // independent resources instead of leaving the old row `running`.
      try {
        await this.agentOperationModel.settleRunning(operationId, completionReason, error);
      } catch (err) {
        log('heteroFinish: failed to settle stale operation row (non-fatal): %O', err);
      }
      const { userId, workspaceId } = this;
      await endHeteroRun({ operationId, reason: completionReason, userId, workspaceId });
      const stalePrepared = await tracePrepared;
      if (stalePrepared)
        await writePreparedHeteroTrace(this.operationOwner(operationId), stalePrepared);
      if (result === 'success') await this.backfillFinishedTotals(operationId, 'done', null, false);
      await this.streamEventManager.publishStreamEvent(operationId, {
        data: endData,
        stepIndex: 0,
        type: 'agent_runtime_end',
      });
      return;
    }

    // A new session id also spends what a machine move left for this run to restore.
    const resumeBindingUpdate = sessionId
      ? { heteroSessionCarryover: undefined, heteroSessionId: sessionId }
      : result === 'error' && resumeSessionInvalidated
        ? { heteroSessionId: undefined }
        : undefined;
    // A sub-agent run in an isolation thread keeps its session on that thread:
    // the topic's binding belongs to the conversation's own agent.
    const bindsThreadSession =
      !!resumeBindingUpdate &&
      !!isolationThreadId &&
      (await this.bindIsolationThreadSession(isolationThreadId, resumeBindingUpdate));
    if (resumeBindingUpdate && !bindsThreadSession) {
      try {
        // Only the producer can distinguish a missing native session from a
        // transient pre-init error such as Codex's "already has an active writer".
        // Clearing every error without a new id would fork the next turn empty.
        await this.topicModel.updateMetadata(topicId, resumeBindingUpdate);
      } catch (err) {
        log('heteroFinish: update resume session binding failed (non-fatal): %O', err);
      }
    }

    // Emit a terminal `agent_runtime_end` so renderer subscribers shut down even
    // if the CLI stream missed it. A stale callback that belongs to neither the
    // root operation nor one of its children returns above.
    const publishRuntimeEnd = () =>
      this.streamEventManager.publishStreamEvent(operationId, {
        data: endData,
        stepIndex: 0,
        type: 'agent_runtime_end',
      });
    if (result !== 'success') await publishRuntimeEnd();

    // Drive the run's lifecycle hooks (onComplete / onError) through the same
    // `hookDispatcher` the normal LLM runtime uses, so the task lifecycle
    // (onTopicComplete → task done/failed) and any IM bot completion callback
    // fire uniformly. The hooks were registered in-memory (local mode) and
    // serialized onto runningOperation (queue mode) at dispatch time.
    //
    // Skip on `cancelled` — heteroFinish may be called twice: first with
    // result=cancelled (termination signal) then with result=success/error
    // (normal process exit). We must NOT clear runningOperation or fire hooks on
    // cancelled so the subsequent success/error call still finds the hooks +
    // assistantMessageId and dispatches exactly once. (cancelled→interrupted is a
    // no-op for the task lifecycle anyway — onTopicComplete has no interrupted
    // branch — and suppresses a spurious bot "stopped" message before the real
    // result lands.)
    if (result === 'cancelled') {
      await settleHeteroTrace({
        ...this.operationOwner(operationId),
        keepSources: true,
        params: { agentId, completionReason: 'interrupted', topicId },
        recorder: this.traceRecorder,
      });
      return;
    }

    // Upload the trace snapshot (the terminal op row is written by
    // CompletionLifecycle.persistCompletion below) while the rest of the
    // finish runs: the roll-up is already in hand, and the upload plus the
    // partial's deletion would otherwise hold `agent_runtime_end` for ~1 s.
    // `completeOperation` records the snapshot's key on the op row, so it waits
    // for the upload. An upload failure leaves the roll-up intact: it was read
    // from the partial, so the op row still gets the run's cost and usage.
    // Only the upload runs here. The partial and the log it was built from are
    // deleted after `completeOperation` succeeded: until then a retry of this
    // finish (a failed `completeOperation` throws) rebuilds the roll-up from
    // them, and deleting them first left the retry without model, provider,
    // cost and usage.
    const preparedTrace = await tracePrepared;
    const traceWritten = preparedTrace?.upload();
    // Everything below can throw before the inner `finally` that settles the
    // upload (reads, lifecycle construction), so the upload is settled here too.
    try {
      const totals = preparedTrace?.totals;
      if (totals?.truncated) {
        log('heteroFinish: trace of op=%s is truncated, totals may be low', operationId);
      }

      // Still read the assistant message for its content so the bot-callback
      // handler has lastAssistantContent to render.
      let lastAssistantContent: string | undefined;
      // The row carries the model/provider the persistence handler backfilled from
      // the stream, so the verify gate still has them when the trace has none.
      let assistantModel: string | undefined;
      let assistantProvider: string | undefined;
      if (assistantMessageId) {
        try {
          const msg = await this.messageModel.findById(assistantMessageId);
          lastAssistantContent = msg?.content as string | undefined;
          assistantModel = msg?.model ?? undefined;
          assistantProvider = msg?.provider ?? undefined;
        } catch (err) {
          log('heteroFinish: failed to read final assistant message (non-fatal): %O', err);
        }
      }

      // Heterogeneous device callbacks can finish on a different server instance
      // from the one that registered the in-memory thread hooks. Finalize the
      // isolation thread durably here as well, and project its terminal answer
      // back onto the source assistant in the main conversation.
      if (isolationThreadId) {
        try {
          const threadModel = new ThreadModel(this.db, this.userId, this.workspaceId);
          const thread = await threadModel.findById(isolationThreadId);
          if (thread) {
            if (lastAssistantContent && thread.sourceMessageId) {
              await this.messageModel.update(thread.sourceMessageId, {
                content: lastAssistantContent,
              });
            }

            const completedAt = new Date().toISOString();
            const startedAt =
              typeof thread.metadata?.startedAt === 'string'
                ? thread.metadata.startedAt
                : undefined;
            await threadModel.update(isolationThreadId, {
              metadata: {
                ...thread.metadata,
                completedAt,
                ...(error ? { error } : {}),
                ...(startedAt
                  ? { duration: Date.now() - new Date(startedAt).getTime() }
                  : undefined),
                operationId,
              },
              status:
                result === 'success'
                  ? ThreadStatus.Completed
                  : result === 'interrupted'
                    ? ThreadStatus.Cancel
                    : ThreadStatus.Failed,
            });
          }
        } catch (err) {
          log('heteroFinish: failed to finalize isolation thread (non-fatal): %O', err);
        }
      }

      let goalContent: unknown = '';
      if (completionReason === 'done') {
        // Guarantee the task's verify plan is DURABLY persisted before the gate
        // (dispatchHooks → runVerifyOnCompletion) reads it. The start-side
        // instantiation in execAgent is fire-and-forget on a SEPARATE
        // CompletionLifecycle instance, so its in-memory await (the homogeneous
        // race guard) can't bridge to this finish — a different request/process.
        // A fast hetero run could otherwise reach the gate before the plan lands
        // and silently skip verify. instantiateVerifyPlanOnStart is idempotent
        // (skips when a plan exists; verify_runs is unique on operationId), so
        // awaiting it here creates the plan only when the start side hasn't yet,
        // and is a no-op once it has. This is the durable handle the gate waits on.
        try {
          const op = await new AgentOperationModel(this.db, this.userId, this.workspaceId).findById(
            operationId,
          );
          if (op?.taskId && !op.parentOperationId) {
            await instantiateVerifyPlanOnStart(
              this.db,
              this.userId,
              { operationId, taskId: op.taskId },
              this.workspaceId,
            );
          }
        } catch (err) {
          log('heteroFinish: ensure verify plan failed (non-fatal): %O', err);
        }

        // Resolve the run goal (the task the run had to satisfy) for the delivery
        // checker. `messages.find(role==='user')` mirrors the in-process runtime's
        // goal extraction; pass the raw content through and let dispatchHooks
        // extract text.
        try {
          const history = await this.messageModel.query({ pageSize: 50, topicId });
          goalContent = history.find((m) => m.role === 'user')?.content ?? '';
        } catch (err) {
          log('heteroFinish: failed to resolve verify goal (non-fatal): %O', err);
        }
      }

      // Route the terminal transition through CompletionLifecycle's single entry —
      // the SAME owner the in-process runtime uses — instead of the stripped-down
      // dispatchTerminalHooks. This is what makes the hetero run a true lifecycle
      // peer: persistCompletion writes the terminal op row (model/provider backfilled
      // from the CLI stream), onComplete/onError hooks fire through hookDispatcher,
      // and on success the delivery-checker card + verify gate run against the task's
      // plan. `completeOperation` owns the (formerly hand-rolled) synthetic-state
      // build, so the goal+reply turns and trace aggregates are mapped in ONE place.
      const lifecycle = new CompletionLifecycle(this.db, this.userId, this.workspaceId, {
        includeShareVisitor: !!this.shareVisitor,
      });
      const completionInput = {
        agentId,
        assistantMessageId,
        cost: { total: totals?.totalCost ?? null },
        deliverable: lastAssistantContent ?? '',
        error: error ?? undefined,
        goal: goalContent,
        // Backfilled executed model/provider — the verify gate bails when absent.
        model: totals?.model ?? assistantModel,
        operationId,
        orchestrationRole,
        provider: totals?.provider ?? assistantProvider,
        serializedHooks,
        shareVisitor: this.shareVisitor,
        startedAt: operationStartedAt,
        stepCount: totals?.stepCount ?? null,
        topicId,
        usage: {
          llm: {
            apiCalls: totals?.llmCalls ?? null,
            tokens: {
              input: totals?.totalInputTokens ?? null,
              output: totals?.totalOutputTokens ?? null,
              total: totals?.totalTokens ?? null,
            },
          },
          tools: { totalCalls: totals?.toolCalls ?? null },
        },
        userId: this.userId,
      };
      // The client refetches messages on `agent_runtime_end`; Works registered after it
      // (the lifecycle backstop) leave the Work card missing until a manual reload.
      let worksRegistered = false;
      let traceUploaded = false;
      try {
        if (result === 'success') {
          worksRegistered = await lifecycle.registerOperationWorks(completionInput);
          await publishRuntimeEnd();
        }
      } finally {
        // Settle the upload before the request can end, even when the above throws.
        traceUploaded = (await traceWritten) === true;
      }
      await lifecycle.completeOperation({ ...completionInput, worksRegistered }, completionReason);
      await this.backfillFinishedTotals(
        operationId,
        completionReason,
        preparedTrace?.totals ?? null,
        traceUploaded,
      );
      // The run is settled, so what the roll-up was built from can go. Off the
      // request: it is storage round trips (~1 s on R2) nobody waits for, and a
      // failure only leaves data that expires (the log within a day).
      if (preparedTrace && traceUploaded) {
        const { cleanup } = preparedTrace;
        afterUnscoped(() => cleanup());
      } else if (preparedTrace) {
        // The upload failed: the partial and the Redis log are the only copies of
        // the trace left, so keep both.
        log('heteroFinish: trace upload failed, keeping partial and log op=%s', operationId);
      }
      log('heteroFinish: dispatched completion lifecycle for op=%s result=%s', operationId, result);

      // The completion's thread hooks rewrite the thread's metadata from what the
      // run claimed it with, which predates this run's session. Bind it again.
      if (bindsThreadSession && resumeBindingUpdate && isolationThreadId) {
        await this.bindIsolationThreadSession(isolationThreadId, resumeBindingUpdate);
      }

      // Follow-ups the user queued behind this run start as the next turn here,
      // as they do when a native run ends. The completion above released the
      // topic, which the next turn has to claim. A failed run leaves its queue
      // to the user. Messages typed into the session that it never picked up go
      // back to the queue first, so they are among them.
      if (steerScope) {
        await releaseHeteroSteers(operationId).catch((err) => {
          log('heteroFinish: returning undelivered steer messages failed: %O', err);
        });
      }
      if (result === 'success' && steerScope)
        await this.startQueuedFollowUp(operationId, steerScope);
    } finally {
      await traceWritten;
    }
  }

  private operationOwner(operationId: string) {
    return { db: this.db, operationId, userId: this.userId, workspaceId: this.workspaceId };
  }

  // `recordCompletion` refuses a finish that lands on a row another ending
  // already settled (a stop that raced the run's own end), so its totals go
  // through here instead of being lost with it.
  private async backfillFinishedTotals(
    operationId: string,
    completionReason: 'done' | 'error' | 'interrupted',
    totals: HeteroTraceTotals | null,
    uploaded: boolean,
  ): Promise<void> {
    try {
      const row = await this.agentOperationModel.findById(operationId);
      const refused = !!row?.status && row.status !== completionReason;
      const cancelledAfterFinish =
        refused && row?.status === 'interrupted' && completionReason === 'done';
      if (!totals && !cancelledAfterFinish) return;
      await new AgentOperationTotalsModel(this.db, this.userId, this.workspaceId).backfill(
        operationId,
        !totals
          ? {}
          : refused
            ? toOperationTotals(totals, uploaded)
            : { firstTurnMs: totals.firstTurnMs },
        { cancelledAfterFinish },
      );
    } catch (err) {
      log('heteroFinish: backfilling operation totals failed (non-fatal): %O', err);
    }
  }

  /**
   * Start the follow-ups queued behind a finished top-level run. Never throws:
   * the run's own completion is already settled, and the follow-ups stay
   * queued when they cannot start.
   */
  private async startQueuedFollowUp(operationId: string, scope: SteerQueueScope): Promise<void> {
    if (!this.queuedFollowUpStarter) return;
    try {
      await this.queuedFollowUpStarter({ operationId, scope });
    } catch (err) {
      log('heteroFinish: starting queued follow-ups failed (non-fatal): %O', err);
    }
  }

  /**
   * Record an external agent's native session on the isolation thread it runs
   * in (a sub-agent), so a follow-up to that sub-agent resumes it. Returns
   * false when the thread is not an isolation thread — the session then binds
   * to the topic as before. Never throws.
   */
  private async bindIsolationThreadSession(
    threadId: string,
    update: { heteroSessionId?: string },
  ): Promise<boolean> {
    try {
      const threadModel = new ThreadModel(this.db, this.userId, this.workspaceId);
      const thread = await threadModel.findById(threadId);
      if (thread?.type !== ThreadType.Isolation) return false;
      await threadModel.update(threadId, {
        metadata: { ...thread.metadata, heteroSessionId: update.heteroSessionId },
      });
      return true;
    } catch (err) {
      log('heteroFinish: binding thread %s session failed (non-fatal): %O', threadId, err);
      return true;
    }
  }

  /**
   * Resume session for a run inside a thread. An isolation thread (a
   * sub-agent) holds its own session, undefined while it is new; any other
   * thread shares the topic's. The thread's type decides, as it does for the
   * writes ({@link bindIsolationThreadSession}): a message the user sends in a
   * sub-agent's thread later is an ordinary run, and still resumes what that
   * sub-agent started.
   */
  async getThreadResumeSessionId(threadId: string, topicId: string): Promise<string | undefined> {
    const thread = await new ThreadModel(this.db, this.userId, this.workspaceId).findById(threadId);
    if (thread?.type === ThreadType.Isolation) return thread.metadata?.heteroSessionId;
    return this.getHeterogeneousResumeSessionId(topicId);
  }

  /**
   * Look up the persisted CLI session id for a topic so the orchestrator
   * (phase 3 cloud sandbox) can pass `--resume <sessionId>` to the next
   * `lh hetero exec` spawn. Returns undefined when no prior run completed
   * on this topic — caller should spawn fresh.
   *
   * Reads the same `topic.metadata.heteroSessionId` the desktop renderer
   * writes, so resume state is shared between desktop and cloud paths.
   */
  async getHeterogeneousResumeSessionId(topicId: string): Promise<string | undefined> {
    const topic = await this.topicModel.findById(topicId);
    return topic?.metadata?.heteroSessionId;
  }
}

export {
  HeterogeneousPersistenceHandler,
  StaleHeteroOperationError,
} from './HeterogeneousPersistenceHandler';
