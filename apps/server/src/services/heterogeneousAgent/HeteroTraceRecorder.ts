import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import {
  type ClientToolTiming,
  type ExecutionSnapshot,
  type ISnapshotStore,
  parseOperationId,
  type StepSnapshot,
} from '@lobechat/agent-tracing';
import { MCP_STARTUP_PHASE } from '@lobechat/heterogeneous-agents/mcpStartup';
import { spliceGapAtLength } from '@lobechat/heterogeneous-agents/textSnapshot';
import debug from 'debug';

import { buildFinalSnapshotKey } from '@/server/modules/AgentTracing';

import { eventKey } from './HeterogeneousPersistenceHandler/operationState';

const log = debug('lobe-server:hetero-trace-recorder');

/**
 * What to log for a failure. Never the error object: an ioredis `ReplyError`
 * carries `command.args`, here the base64 payload of the user's conversation,
 * which would land in the logs.
 */
const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface HeteroFinalizeParams {
  agentId?: string | null;
  completionReason: 'done' | 'error' | 'interrupted';
  error?: { message: string; type: string };
  topicId?: string | null;
  userId?: string | null;
}

/** Roll-up returned by {@link HeteroTraceRecorder.finalize}, fed into the
 * operation row's aggregate columns by `heteroFinish`. */
export interface HeteroTraceTotals {
  /** Wall time of the run's first model turn, its tool calls included. */
  firstTurnMs: number | null;
  /**
   * The usage and cost fields below are null when the run's usage is unknown
   * (the Redis log could not be read at finalize), so a roll-up never records
   * a run as free or empty. Model and provider are kept: the partial has them.
   */
  llmCalls: number | null;
  /** Real executed model, resolved from the CLI's stream_start / turn_metadata
   * (e.g. `claude-opus-4-8`). Null until an event carries it. Lets `heteroFinish`
   * backfill the op row, which `recordStart` can only seed as null at dispatch. */
  model: string | null;
  /** Heterogeneous provider the run executed on (e.g. `claude-code`). Mirrors the
   * provider `recordStart` already seeds, returned so the backfill stays consistent. */
  provider: string | null;
  stepCount: number | null;
  toolCalls: number | null;
  totalCost: number | null;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  totalTokens: number | null;
  traceS3Key: string;
  /**
   * The trace is known to be incomplete: its Redis log could not be read at
   * finalize, or the raw fallback list hit its cap. The roll-up is then what the
   * partial held, so cost and usage may be low; model and provider usually are
   * still right.
   */
  truncated?: boolean;
}

/** A closed trace not yet written; see {@link HeteroTraceRecorder.prepareFinalize}. */
export interface PreparedHeteroTrace {
  /**
   * Deletes the partial and log the snapshot was built from. Run it only once
   * nothing can need them again: until `completeOperation` succeeds a finish
   * retry rebuilds the roll-up from them (the log expires within a day anyway).
   * Never rejects.
   */
  cleanup: () => Promise<void>;
  /** {@link upload} then {@link cleanup}. Resolves `false` when the upload failed; never rejects. */
  commit: () => Promise<boolean>;
  totals: HeteroTraceTotals;
  /** Uploads the snapshot. Resolves `false` when it failed; never rejects. */
  upload: () => Promise<boolean>;
}

/** Authoritative run-level usage from Claude Code's final `result_usage` event,
 * stashed on the partial so finalize prefers it over summing per-turn steps. */
interface HeteroSessionUsage {
  totalCost?: number;
  totalCredits?: number;
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalTokens?: number;
}

/** Fields the recorder keeps on the partial for itself; finalize never copies them. */
interface HeteroPartial extends Partial<ExecutionSnapshot> {
  heteroClientTimings?: ClientToolTiming[];
  /** JSON size of `heteroFallbackEvents`, kept so a batch need not re-measure the list. */
  heteroFallbackBytes?: number;
  /**
   * Raw events of batches the log refused (Redis down), in arrival order.
   * Folding them on arrival would fix their place in the run: the partial is
   * read before the log, and the fold state that makes snapshots idempotent
   * (`heteroSnapshotLength`, restarted by every `stream_start`) depends on
   * the order events are folded in. They are merged with the log by time
   * at finalize instead (see `mergeInRunOrder`).
   */
  heteroFallbackEvents?: AgentStreamEvent[];
  /**
   * Length of the current main message's text and reasoning as of its latest
   * snapshot (`replace`, or `splice` = offset + its text). The CLI sends the
   * message's text so far, or what changed since its previous snapshot; only
   * what a snapshot adds beyond this is appended to the step. Reset on
   * `stream_start` / `stream_end`, where the CLI restarts its own accumulator.
   */
  heteroSnapshotLength?: { content: number; reasoning: number };
  /**
   * `eventKey`s of the latest events folded in, newest last. `heteroIngest`
   * records a batch while it persists and publishes it, so a batch whose
   * persistence failed has already been folded when the CLI redelivers it.
   * Keyed per event, not per batch: once a batch's retries run out, the CLI's
   * next attempt cuts it together with the events queued behind it. Kept on
   * the partial rather than in memory so the redelivery is recognized on
   * whichever instance it lands.
   */
  heteroTracedEvents?: string[];
  /** Set once the raw fallback list hit its cap and events were dropped. */
  heteroTruncated?: boolean;
}

/**
 * The CLI only redelivers events from the head of its queue, at most one
 * batch (50) of them, so a few batches of history suffices.
 */
const TRACED_EVENTS_MAX = 200;

/**
 * Bounds of the raw fallback list. While Redis keeps failing, every batch is
 * appended to it and the whole partial is rewritten in object storage, so an
 * unbounded list makes each ack slower than the last. Past the cap only the
 * small events that carry the run's model, step boundaries and usage are kept;
 * the content between them is dropped and the trace is marked truncated.
 */
const FALLBACK_MAX_BYTES = 2 * 1024 * 1024;
const FALLBACK_MAX_EVENTS = 5000;
const FALLBACK_KEPT_PAST_CAP = new Set(['step_complete', 'stream_end', 'stream_start']);

/**
 * Interleave two sources of one run's events by time, keeping each source's own
 * order (a snapshot's timestamp is its last delta's, so a source is not strictly
 * sorted and a plain sort would reshuffle it). On a tie `first` goes ahead.
 * Only the seam between the sources can come out slightly off.
 */
const mergeInRunOrder = (
  first: readonly AgentStreamEvent[],
  second: readonly AgentStreamEvent[],
): AgentStreamEvent[] => {
  if (second.length === 0) return [...first];
  const merged: AgentStreamEvent[] = [];
  let i = 0;
  let j = 0;
  while (i < first.length && j < second.length) {
    merged.push(first[i].timestamp <= second[j].timestamp ? first[i++] : second[j++]);
  }
  return merged.concat(first.slice(i), second.slice(j));
};

const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/**
 * Every hetero step is one model turn: a turn that calls tools is retyped
 * `call_tool` but still made the LLM call, so counting `call_llm` steps alone
 * reported one call for a 284-step run.
 */
const isModelTurn = (step: StepSnapshot): boolean =>
  step.stepType === 'call_llm' ||
  !!step.toolsCalling?.length ||
  !!step.content ||
  !!step.reasoning ||
  step.inputTokens !== undefined ||
  step.outputTokens !== undefined;

/**
 * Hetero-native execution-trace recorder. Unlike the built-in
 * {@link OperationTraceRecorder} — which is coupled to the homogeneous runtime's
 * `AgentState` / `StepPresentationData` — this folds the raw `AgentStreamEvent`
 * stream a heterogeneous CLI (Claude Code / Codex) emits into `StepSnapshot[]`,
 * keyed by `stepIndex`, from the batches it logged in Redis (or accumulated in
 * the partial store without it), and finalizes into the same `ExecutionSnapshot`
 * S3 layout the built-in path uses. Context-engine fields are intentionally never set (hetero has no CE).
 */
/**
 * The partial each warm instance last wrote, with the token that write returned.
 * Ingest batches arrive as separate requests, so this has to outlive the service
 * instance to be worth anything — without it every batch re-reads the whole
 * partial from the store before it can append to it (~350ms of the ~1s the
 * device waits for its ack).
 *
 * Keeping a copy is only safe because the write that follows is fenced on the
 * token: a batch routed to another instance writes a newer object, and this
 * instance's next write is refused instead of rolling that one back.
 */
const partialCache = new Map<string, { partial: Partial<ExecutionSnapshot>; token: string }>();

/** Bounded so a long-lived instance cannot accumulate finished operations. */
const PARTIAL_CACHE_MAX = 32;

const rememberPartial = (
  operationId: string,
  partial: Partial<ExecutionSnapshot>,
  token?: string,
) => {
  // Without a token the next write could not be fenced, so there is nothing
  // safe to remember.
  if (!token) return partialCache.delete(operationId);

  partialCache.delete(operationId);
  partialCache.set(operationId, { partial, token });
  if (partialCache.size > PARTIAL_CACHE_MAX) {
    const oldest = partialCache.keys().next().value;
    if (oldest !== undefined) partialCache.delete(oldest);
  }
};

/**
 * An append-only log of a run's ingest batches (`redisService.heteroTraceLog`).
 * Every method throws when the log cannot be reached.
 */
export interface HeteroTraceLog {
  append: (operationId: string, events: readonly AgentStreamEvent[]) => Promise<void>;
  read: (operationId: string, options?: { patient?: boolean }) => Promise<AgentStreamEvent[]>;
  remove: (operationId: string) => Promise<void>;
}

export class HeteroTraceRecorder {
  /**
   * @param store where the finished snapshot goes, and the partial when there is no log
   * @param traceLog where each batch goes while the run is live; `null` without Redis
   */
  constructor(
    private readonly store: ISnapshotStore | null,
    private readonly traceLog: HeteroTraceLog | null = null,
  ) {}

  get enabled(): boolean {
    return this.store !== null;
  }

  /**
   * Record a batch of events. With a log, the batch is appended as is and
   * folded only at finalize; this replaced re-reading and rewriting the whole
   * partial in object storage on every batch, which held each batch's ack for
   * ~1 s on R2. When the append fails (or there is no log), the batch is
   * folded into the partial instead, so nothing is lost and ingest never
   * waits for Redis to come back. Best-effort: tracing must never break
   * ingest, so this never rejects.
   */
  async appendBatch(operationId: string, events: AgentStreamEvent[]): Promise<void> {
    if (!this.store || events.length === 0) return;

    if (this.traceLog) {
      try {
        await this.traceLog.append(operationId, events);
        return;
      } catch (e) {
        // Warn, not debug: while this repeats, every batch pays the partial's
        // storage round trips again, the latency the log exists to remove.
        console.warn(
          '[hetero-trace] log append failed, folding into the partial op=%s',
          operationId,
          errorMessage(e),
        );
      }
    }

    await this.appendToPartial(this.store, operationId, events);
  }

  // Recorded as `caller_tool_response` events in the same log as the run's own
  // events, so they reach the snapshot through every path a batch takes.
  async recordCallerToolTimings(operationId: string, timings: ClientToolTiming[]): Promise<void> {
    if (timings.length === 0) return;
    const timestamp = Date.now();
    await this.appendBatch(
      operationId,
      timings.map((clientTiming) => ({
        data: { clientTiming },
        operationId,
        stepIndex: 0,
        timestamp,
        type: 'caller_tool_response' as const,
      })),
    );
  }

  /**
   * Add a batch to the stored partial. Without a log it is folded in; with one
   * (the log refused it) it is kept raw, to be folded in its place in the run at
   * finalize. Events recorded before (see {@link HeteroPartial}) are skipped.
   * Never rejects.
   */
  /** The partial, or `null` when there is none; rejects when it could not be read. */
  private readPartial(store: ISnapshotStore, operationId: string) {
    return store.loadPartialStrict
      ? store.loadPartialStrict(operationId)
      : store.loadPartial(operationId);
  }

  private async appendToPartial(
    store: ISnapshotStore,
    operationId: string,
    events: AgentStreamEvent[],
  ): Promise<void> {
    try {
      const cached = partialCache.get(operationId);
      const keepRaw = this.traceLog !== null;
      const fold = (partial: HeteroPartial): HeteroPartial | undefined => {
        if (keepRaw) {
          const held = partial.heteroFallbackEvents ?? [];
          const keys = new Set(held.map(eventKey));
          let bytes = partial.heteroFallbackBytes ?? JSON.stringify(held).length;
          const added: AgentStreamEvent[] = [];
          let dropped = 0;
          for (const event of events) {
            const key = eventKey(event);
            if (keys.has(key)) continue;
            keys.add(key);
            const size = JSON.stringify(event).length;
            const overCap =
              bytes + size > FALLBACK_MAX_BYTES ||
              held.length + added.length >= FALLBACK_MAX_EVENTS;
            if (overCap && !FALLBACK_KEPT_PAST_CAP.has(event.type)) {
              dropped += 1;
              continue;
            }
            bytes += size;
            added.push(event);
          }
          if (dropped > 0 && !partial.heteroTruncated) {
            partial.heteroTruncated = true;
            // Once per run: the flag is on the partial, which every instance reads.
            console.warn(
              '[hetero-trace] fallback list hit its cap, dropping content events op=%s',
              operationId,
            );
          }
          if (added.length === 0 && dropped === 0) return undefined;
          partial.heteroFallbackEvents = [...held, ...added];
          partial.heteroFallbackBytes = bytes;
          return partial;
        }
        const traced = new Set(partial.heteroTracedEvents);
        if (!this.foldEvents(partial, events, traced)) return undefined;
        partial.heteroTracedEvents = [...traced].slice(-TRACED_EVENTS_MAX);
        return partial;
      };

      // A failed read rejects (see `loadPartialStrict`) and lands in the catch
      // below: writing over a partial that could not be read would erase the
      // events the log refused, which only it holds.
      const partial = fold(cached?.partial ?? (await this.readPartial(store, operationId)) ?? {});
      if (!partial) return;
      const result = await store.savePartial(operationId, partial, {
        expected: cached?.token,
      });

      if (result?.conflict) {
        // Another instance wrote this partial while we held a copy. Drop ours,
        // read theirs, and fold this batch's events into it instead.
        partialCache.delete(operationId);
        const fresh = fold((await this.readPartial(store, operationId)) ?? {});
        if (!fresh) return;
        const retry = await store.savePartial(operationId, fresh);
        rememberPartial(operationId, fresh, retry?.token);
        return;
      }

      rememberPartial(operationId, partial, result?.token);
    } catch (e) {
      partialCache.delete(operationId);
      log('[%s] appendBatch failed (non-fatal): %s', operationId, errorMessage(e));
    }
  }

  /** Assemble the final `ExecutionSnapshot` from the partial, persist it, and
   * return the aggregate roll-up for the operation row. */
  async finalize(
    operationId: string,
    params: HeteroFinalizeParams,
  ): Promise<HeteroTraceTotals | null> {
    const prepared = await this.prepareFinalize(operationId, params);
    if (!prepared) return null;
    return (await prepared.commit()) ? prepared.totals : null;
  }

  /**
   * The read half of {@link finalize}: builds the snapshot and the roll-up from
   * the partial and the log, and writes nothing until `commit` runs. The
   * roll-up needs only those two reads, made together; uploading the snapshot
   * and deleting what it was built from are more storage round trips (~1 s on
   * R2), which `heteroFinish` runs alongside the rest of its work instead of
   * before it ends the run.
   */
  async prepareFinalize(
    operationId: string,
    params: HeteroFinalizeParams,
  ): Promise<PreparedHeteroTrace | null> {
    const store = this.store;
    if (!store) return null;
    const traceLog = this.traceLog;

    try {
      // Always read the authoritative partial here, even with a copy in hand.
      // `heteroFinish` is its own request and can land on an instance whose
      // copy stopped at an earlier batch; finalizing from that would publish a
      // snapshot missing every batch another instance recorded, and then delete
      // the partial that had them. The per-batch write is fenced against that;
      // this one write is not, so it does not get to guess.
      partialCache.delete(operationId);
      // The log is read on its own longer-timeout connection, outside the shared
      // circuit, and once more when that fails: the one read per run that
      // decides the run's cost and usage must not be lost to the 1 s budget of
      // the per-batch appends. See `getPatientRedisServiceClient`.
      let readFailure = '';
      const readLog = async (): Promise<AgentStreamEvent[] | undefined> => {
        if (!traceLog) return [];
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            return await traceLog.read(operationId, { patient: true });
          } catch (e) {
            readFailure = errorMessage(e);
            log(
              '[%s] trace log read failed (attempt %d): %s',
              operationId,
              attempt + 1,
              readFailure,
            );
          }
        }
        return undefined;
      };
      // A partial that cannot be read is not an absent one: it may hold events
      // the log refused. Finalize without it, flagged truncated, and keep both
      // sources for recovery.
      let partialUnreadable = false;
      const [stored, loggedOrUnreadable] = await Promise.all([
        this.readPartial(store, operationId).catch((e: unknown) => {
          partialUnreadable = true;
          console.warn(
            '[hetero-trace] partial unreadable at finalize, publishing the log as truncated op=%s: %s',
            operationId,
            errorMessage(e),
          );
          return null;
        }),
        readLog(),
      ]);
      // An unreadable log is not an empty one. Finalizing from the partial alone
      // still gives the operation its model and provider (the verify gate needs
      // them) and whatever totals the partial held, flagged as truncated. The
      // unreadable log is kept (see cleanup): it is the only full copy, and its
      // TTL lets a retry or a manual recovery still reach it.
      const logUnreadable = loggedOrUnreadable === undefined;
      const logged = loggedOrUnreadable ?? [];
      if (logUnreadable) {
        console.warn(
          '[hetero-trace] trace log unreadable at finalize, publishing the partial as truncated op=%s: %s',
          operationId,
          readFailure,
        );
      }
      if (!stored && logged.length === 0) return null;

      // The partial holds batches (already folded) of a run that began before
      // the log existed, which precede everything else, and the raw events of any
      // batch whose append failed, which belong between the logged ones. Those
      // are merged with the log by time and folded in one pass: folding them
      // separately, in either order, restarts the snapshot state of a message
      // that straddles the outage and repeats its text. Repeats are dropped
      // across both.
      const partial: HeteroPartial = stored ?? {};
      const fallback = partial.heteroFallbackEvents ?? [];
      delete partial.heteroFallbackEvents;
      this.foldEvents(
        partial,
        mergeInRunOrder(logged, fallback),
        new Set(partial.heteroTracedEvents),
      );

      const steps = (partial.steps ?? []).slice().sort((a, b) => a.stepIndex - b.stepIndex);

      // Prefer the authoritative session totals (CC's final `result_usage`) over
      // summing per-turn steps — summing double-counts (see applyEvent).
      const session = (
        partial as Partial<ExecutionSnapshot> & {
          heteroSessionUsage?: HeteroSessionUsage;
        }
      ).heteroSessionUsage;
      const totalTokens =
        session?.totalTokens ?? steps.reduce((sum, s) => sum + (s.totalTokens || 0), 0);
      const totalInputTokens =
        session?.totalInputTokens ?? steps.reduce((sum, s) => sum + (s.inputTokens || 0), 0);
      const totalOutputTokens =
        session?.totalOutputTokens ?? steps.reduce((sum, s) => sum + (s.outputTokens || 0), 0);
      const totalCost = session?.totalCost ?? steps.reduce((sum, s) => sum + (s.totalCost || 0), 0);
      const totalCredits =
        session?.totalCredits ?? steps.reduce((sum, s) => sum + (s.credits || 0), 0);

      // Fall back to the agentId/topicId encoded in the operationId when the
      // caller didn't supply them, so the snapshot body and its S3 key never
      // degrade to the literal "unknown" (which also breaks the reader, since
      // it rebuilds the key from the operationId's agt_/tpc_ segments).
      const parsedOp = parseOperationId(operationId);
      const agentId = params.agentId ?? parsedOp?.agentId ?? undefined;
      const topicId = params.topicId ?? parsedOp?.topicId ?? undefined;

      const snapshot: ExecutionSnapshot = {
        agentId,
        ...(partial.heteroClientTimings?.length && {
          clientToolTimings: partial.heteroClientTimings,
        }),
        completedAt: Date.now(),
        completionReason: params.completionReason,
        error: params.error,
        model: partial.model,
        operationId,
        provider: partial.provider,
        startedAt: partial.startedAt ?? Date.now(),
        steps,
        topicId,
        totalCost,
        totalCredits,
        totalSteps: steps.length,
        totalTokens,
        traceId: operationId,
        userId: params.userId ?? undefined,
      };

      const degraded = logUnreadable || partialUnreadable;
      const truncated = degraded || partial.heteroTruncated === true;
      if (truncated)
        (snapshot as ExecutionSnapshot & { heteroTruncated?: boolean }).heteroTruncated = true;

      const upload = async () => {
        try {
          await store.save(snapshot);
          return true;
        } catch (e) {
          log('[%s] finalize upload failed (non-fatal): %s', operationId, errorMessage(e));
          return false;
        }
      };
      const cleanup = async () => {
        // The snapshot is written, so the run's trace is complete whatever
        // happens below: a leftover partial or log only takes up space (the
        // log expires within a day).
        const outcomes = await Promise.allSettled([
          stored ? store.removePartial(operationId) : undefined,
          // Only a log that was fully read and fully used goes. An unreadable log
          // is the only full copy of the run, and with an unreadable partial the
          // log is what a retry would merge it with; both expire by TTL.
          traceLog && logged.length > 0 && !degraded ? traceLog.remove(operationId) : undefined,
        ]);
        for (const outcome of outcomes) {
          if (outcome.status === 'rejected')
            log(
              '[%s] trace cleanup failed (non-fatal): %s',
              operationId,
              errorMessage(outcome.reason),
            );
        }
      };
      const commit = async () => {
        if (!(await upload())) return false;
        await cleanup();
        return true;
      };
      // With the log unreadable the partial's roll-up is a fragment (often no
      // steps at all), so it is reported as unknown rather than as zero.
      const known = <T>(value: T): T | null => (degraded ? null : value);
      const firstStep = steps[0];
      const totals: HeteroTraceTotals = {
        firstTurnMs: firstStep ? firstStep.completedAt - firstStep.startedAt : null,
        llmCalls: known(steps.filter(isModelTurn).length),
        model: partial.model ?? null,
        provider: partial.provider ?? null,
        stepCount: known(steps.length),
        toolCalls: known(steps.filter((s) => s.stepType === 'call_tool').length),
        totalCost: known(totalCost),
        totalInputTokens: known(totalInputTokens),
        totalOutputTokens: known(totalOutputTokens),
        totalTokens: known(totalTokens),
        traceS3Key: buildFinalSnapshotKey(agentId ?? 'unknown', topicId ?? 'unknown', operationId),
        ...(truncated ? { truncated: true } : {}),
      };
      return { cleanup, commit, totals, upload };
    } catch (e) {
      console.warn(
        '[hetero-trace] finalize failed, no trace written op=%s',
        operationId,
        errorMessage(e),
      );
      return null;
    }
  }

  /**
   * Fold the events whose key is not in `traced` into `partial`, adding their
   * keys to it, so a repeat later in `events` is skipped too.
   *
   * @returns whether any event was folded
   */
  private foldEvents(
    partial: HeteroPartial,
    events: readonly AgentStreamEvent[],
    traced: Set<string>,
  ): boolean {
    let byIndex: Map<number, StepSnapshot> | undefined;
    let folded = false;
    for (const event of events) {
      const key = eventKey(event);
      if (traced.has(key)) continue;
      traced.add(key);

      if (event.type === 'caller_tool_response') {
        const timing = (event.data as { clientTiming?: ClientToolTiming } | undefined)
          ?.clientTiming;
        if (timing?.callId) {
          (partial.heteroClientTimings ??= []).push(timing);
          folded = true;
        }
        continue;
      }
      // The producer's end event carries step 0 but belongs to no step: folded
      // in, it would stretch the first turn to the end of the run.
      if (event.type === 'agent_runtime_end') continue;

      if (!byIndex) {
        partial.steps ??= [];
        byIndex = new Map(partial.steps.map((step) => [step.stepIndex, step]));
      }
      // The earliest event, not the first folded: a batch the log refused is
      // folded ahead of the logged batches that came before it.
      partial.startedAt = Math.min(partial.startedAt ?? event.timestamp, event.timestamp);
      this.applyEvent(partial, byIndex, event);
    }
    return folded || byIndex !== undefined;
  }

  private applyEvent(
    partial: HeteroPartial,
    byIndex: Map<number, StepSnapshot>,
    event: AgentStreamEvent,
  ): void {
    const data = (event.data ?? {}) as Record<string, any>;
    // The device's wait for MCP servers before the first message is not a
    // model step: folding it in would open a phantom `call_llm` step 0.
    if (event.type === 'step_complete' && data.phase === MCP_STARTUP_PHASE) return;

    // Header: capture model / provider from the first event that carries them
    // (stream_start, step_complete). Mirrors initPartialHeader in the built-in
    // recorder so the trace + S3 key resolve to the right model.
    if (!partial.model) partial.model = str(data.model);
    if (!partial.provider) partial.provider = str(data.provider);

    let step = byIndex.get(event.stepIndex);
    if (!step) {
      step = {
        completedAt: event.timestamp,
        executionTimeMs: 0,
        startedAt: event.timestamp,
        stepIndex: event.stepIndex,
        stepType: 'call_llm',
        totalCost: 0,
        totalTokens: 0,
      };
      byIndex.set(event.stepIndex, step);
      partial.steps!.push(step);
    }

    step.startedAt = Math.min(step.startedAt, event.timestamp);
    step.completedAt = Math.max(step.completedAt, event.timestamp);
    step.executionTimeMs = step.completedAt - step.startedAt;

    switch (event.type) {
      case 'stream_start':
      case 'stream_end': {
        partial.heteroSnapshotLength = { content: 0, reasoning: 0 };
        break;
      }
      case 'stream_chunk': {
        // Appending a snapshot whole would repeat every earlier snapshot of the
        // message. Appending only its new tail (rather than overwriting the
        // step) keeps subagent text folded into the same step and any earlier
        // message of that step. A `replace` snapshot starts at 0, a `splice` at
        // its offset; the part below the length already folded is skipped, which
        // also makes a redelivered snapshot a no-op.
        const added = (kind: 'content' | 'reasoning', text: string): string => {
          const mode = data.snapshotMode;
          const snapshot =
            mode === 'replace' ||
            (mode === 'splice' &&
              Number.isInteger(data.snapshotOffset) &&
              data.snapshotOffset >= 0);
          if (!snapshot) return text;
          const offset = mode === 'splice' ? (data.snapshotOffset as number) : 0;
          const length = (partial.heteroSnapshotLength ??= { content: 0, reasoning: 0 });
          // A splice starting beyond what was folded is a gap, as in the main
          // agent reducer (`spliceHasGap`): neither appended nor counted. Ingest
          // pre-checks batches, so this only keeps the fold consistent.
          if (mode === 'splice' && spliceGapAtLength(length[kind], offset)) return '';
          const tail = text.slice(Math.max(0, length[kind] - offset));
          length[kind] = Math.max(length[kind], offset + text.length);
          return tail;
        };
        if (data.chunkType === 'text' && typeof data.content === 'string') {
          step.content = (step.content ?? '') + added('content', data.content);
        } else if (data.chunkType === 'reasoning' && typeof data.reasoning === 'string') {
          step.reasoning = (step.reasoning ?? '') + added('reasoning', data.reasoning);
        } else if (data.chunkType === 'tools_calling' && Array.isArray(data.toolsCalling)) {
          step.stepType = 'call_tool';
          step.toolsCalling = data.toolsCalling.map((t: any) => ({
            apiName: str(t?.apiName) ?? '',
            arguments: str(t?.arguments),
            id: str(t?.id),
            identifier: str(t?.identifier) ?? str(t?.id) ?? '',
          }));
        }
        break;
      }
      case 'tool_start':
      case 'tool_execute': {
        step.stepType = 'call_tool';
        break;
      }
      case 'tool_end': {
        step.stepType = 'call_tool';
        const tool = (data.toolCalling ?? {}) as Record<string, unknown>;
        step.toolsResult = [
          ...(step.toolsResult ?? []),
          {
            apiName: str(tool.apiName) ?? '',
            identifier: str(tool.identifier) ?? str(data.toolCallId) ?? '',
            isSuccess: typeof data.isSuccess === 'boolean' ? data.isSuccess : undefined,
            output: str(data.result),
          },
        ];
        break;
      }
      case 'tool_result': {
        step.stepType = 'call_tool';
        step.toolsResult = [
          ...(step.toolsResult ?? []),
          {
            apiName: '',
            identifier: str(data.toolCallId) ?? '',
            isSuccess: data.isError ? false : true,
            output: str(data.content),
          },
        ];
        break;
      }
      case 'step_complete': {
        const usage = data.usage as Record<string, unknown> | undefined;
        const inT = usage ? num(usage.totalInputTokens) : undefined;
        const outT = usage ? num(usage.totalOutputTokens) : undefined;
        const tot = usage ? num(usage.totalTokens) : undefined;
        const cost = num(data.costUsd);
        const credits = usage ? num(usage.credits) : undefined;

        // Claude Code emits one `turn_metadata` per turn (incremental usage) and
        // a single final `result_usage` carrying the authoritative SESSION
        // totals. Folding `result_usage` onto a step then summing steps at
        // finalize double-counts (per-turn turns + the grand total). So route
        // `result_usage` to a run-level field and only fold turn_metadata steps.
        if (data.phase === 'result_usage') {
          const target = partial as Partial<ExecutionSnapshot> & {
            heteroSessionUsage?: HeteroSessionUsage;
          };
          target.heteroSessionUsage = {
            totalCost: cost ?? target.heteroSessionUsage?.totalCost,
            totalCredits: credits ?? target.heteroSessionUsage?.totalCredits,
            totalInputTokens: inT ?? target.heteroSessionUsage?.totalInputTokens,
            totalOutputTokens: outT ?? target.heteroSessionUsage?.totalOutputTokens,
            totalTokens:
              tot ??
              (inT !== undefined || outT !== undefined
                ? (inT ?? 0) + (outT ?? 0)
                : target.heteroSessionUsage?.totalTokens),
          };
          break;
        }

        if (inT !== undefined) step.inputTokens = inT;
        if (outT !== undefined) step.outputTokens = outT;
        if (tot !== undefined) step.totalTokens = tot;
        else if (inT !== undefined || outT !== undefined)
          step.totalTokens = (inT ?? 0) + (outT ?? 0);
        if (cost !== undefined) step.totalCost = cost;
        if (credits !== undefined) step.credits = credits;
        break;
      }
      default: {
        break;
      }
    }
  }
}
