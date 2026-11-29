import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import {
  type ExecutionSnapshot,
  type ISnapshotStore,
  parseOperationId,
  type StepSnapshot,
} from '@lobechat/agent-tracing';
import debug from 'debug';

import { buildFinalSnapshotKey } from '@/server/modules/AgentTracing';

import { eventKey } from './HeterogeneousPersistenceHandler/operationState';

const log = debug('lobe-server:hetero-trace-recorder');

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
  llmCalls: number;
  /** Real executed model, resolved from the CLI's stream_start / turn_metadata
   * (e.g. `claude-opus-4-8`). Null until an event carries it. Lets `heteroFinish`
   * backfill the op row, which `recordStart` can only seed as null at dispatch. */
  model: string | null;
  /** Heterogeneous provider the run executed on (e.g. `claude-code`). Mirrors the
   * provider `recordStart` already seeds, returned so the backfill stays consistent. */
  provider: string | null;
  stepCount: number;
  toolCalls: number;
  totalCost: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  traceS3Key: string;
}

/** A closed trace not yet written; see {@link HeteroTraceRecorder.prepareFinalize}. */
export interface PreparedHeteroTrace {
  /** Uploads the snapshot, then deletes the partial and log it was built from. Resolves `false` when the upload failed; never rejects. */
  commit: () => Promise<boolean>;
  totals: HeteroTraceTotals;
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
  /**
   * Length of the current main message's text and reasoning as of its latest
   * `replace` snapshot. The CLI sends the message's whole text so far once per
   * request; only what a snapshot adds beyond this is appended to the step.
   * Reset on `stream_start` / `stream_end`, where the CLI restarts its own
   * accumulator.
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
}

/**
 * The CLI only redelivers events from the head of its queue, at most one
 * batch (50) of them, so a few batches of history suffices.
 */
const TRACED_EVENTS_MAX = 200;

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
  read: (operationId: string) => Promise<AgentStreamEvent[]>;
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
          e,
        );
      }
    }

    await this.appendToPartial(this.store, operationId, events);
  }

  /** Fold a batch into the stored partial. Events folded before (see
   * {@link HeteroPartial}) are skipped. Never rejects. */
  private async appendToPartial(
    store: ISnapshotStore,
    operationId: string,
    events: AgentStreamEvent[],
  ): Promise<void> {
    try {
      const cached = partialCache.get(operationId);
      const fold = (partial: HeteroPartial): HeteroPartial | undefined => {
        const traced = new Set(partial.heteroTracedEvents);
        if (!this.foldEvents(partial, events, traced)) return undefined;
        partial.heteroTracedEvents = [...traced].slice(-TRACED_EVENTS_MAX);
        return partial;
      };

      const partial = fold(cached?.partial ?? (await store.loadPartial(operationId)) ?? {});
      if (!partial) return;
      const result = await store.savePartial(operationId, partial, {
        expected: cached?.token,
      });

      if (result?.conflict) {
        // Another instance wrote this partial while we held a copy. Drop ours,
        // read theirs, and fold this batch's events into it instead.
        partialCache.delete(operationId);
        const fresh = fold((await store.loadPartial(operationId)) ?? {});
        if (!fresh) return;
        const retry = await store.savePartial(operationId, fresh);
        rememberPartial(operationId, fresh, retry?.token);
        return;
      }

      rememberPartial(operationId, partial, result?.token);
    } catch (e) {
      partialCache.delete(operationId);
      log('[%s] appendBatch failed (non-fatal): %O', operationId, e);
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
      // A log that cannot be read rejects here rather than reading as empty:
      // finalizing without it would publish a truncated trace and record the
      // run's cost and usage from whatever the partial happens to hold.
      const [stored, logged] = await Promise.all([
        store.loadPartial(operationId),
        traceLog ? traceLog.read(operationId) : [],
      ]);
      if (!stored && logged.length === 0) return null;

      // The partial holds batches of a run that began before the log existed,
      // and any batch whose append failed. Folding it first is the run's order
      // in the first case; in the second, only a step that straddles the outage
      // can fold out of order (the start time is the earliest event either way).
      // Repeats are dropped across both.
      const partial: HeteroPartial = stored ?? {};
      this.foldEvents(partial, logged, new Set(partial.heteroTracedEvents));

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

      const commit = async () => {
        try {
          await store.save(snapshot);
        } catch (e) {
          log('[%s] finalize upload failed (non-fatal): %O', operationId, e);
          return false;
        }
        // The snapshot is written, so the run's trace is complete whatever
        // happens below: a leftover partial or log only takes up space (the
        // log expires within a day).
        const cleanup = await Promise.allSettled([
          stored ? store.removePartial(operationId) : undefined,
          traceLog && logged.length > 0 ? traceLog.remove(operationId) : undefined,
        ]);
        for (const outcome of cleanup) {
          if (outcome.status === 'rejected')
            log('[%s] trace cleanup failed (non-fatal): %O', operationId, outcome.reason);
        }
        return true;
      };
      const totals: HeteroTraceTotals = {
        llmCalls: steps.filter(isModelTurn).length,
        model: partial.model ?? null,
        provider: partial.provider ?? null,
        stepCount: steps.length,
        toolCalls: steps.filter((s) => s.stepType === 'call_tool').length,
        totalCost,
        totalInputTokens,
        totalOutputTokens,
        totalTokens,
        traceS3Key: buildFinalSnapshotKey(agentId ?? 'unknown', topicId ?? 'unknown', operationId),
      };
      return { commit, totals };
    } catch (e) {
      console.warn('[hetero-trace] finalize failed, no trace written op=%s', operationId, e);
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
    for (const event of events) {
      const key = eventKey(event);
      if (traced.has(key)) continue;
      traced.add(key);

      if (!byIndex) {
        partial.steps ??= [];
        byIndex = new Map(partial.steps.map((step) => [step.stepIndex, step]));
      }
      // The earliest event, not the first folded: a batch the log refused is
      // folded ahead of the logged batches that came before it.
      partial.startedAt = Math.min(partial.startedAt ?? event.timestamp, event.timestamp);
      this.applyEvent(partial, byIndex, event);
    }
    return byIndex !== undefined;
  }

  private applyEvent(
    partial: HeteroPartial,
    byIndex: Map<number, StepSnapshot>,
    event: AgentStreamEvent,
  ): void {
    const data = (event.data ?? {}) as Record<string, any>;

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
        // Appending a `replace` snapshot whole would repeat every earlier
        // snapshot of the message. Appending only its new tail (rather than
        // overwriting the step) keeps subagent text folded into the same step
        // and any earlier message of that step.
        const added = (kind: 'content' | 'reasoning', text: string): string => {
          if (data.snapshotMode !== 'replace') return text;
          const length = (partial.heteroSnapshotLength ??= { content: 0, reasoning: 0 });
          const tail = text.slice(length[kind]);
          length[kind] = Math.max(length[kind], text.length);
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
