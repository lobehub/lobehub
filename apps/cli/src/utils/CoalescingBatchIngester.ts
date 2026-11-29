import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';

import { BatchIngester, type IngestSink } from './BatchIngester';

/**
 * Longest a held message-id `stream_start` waits for the event after it; see
 * {@link isMessageIdStreamStart}.
 */
const HELD_STREAM_START_MAX_MS = 1000;

/**
 * Claude Code's first model output of a turn is preceded by a `stream_start`
 * that only records the turn's message id (no `newStep`, nothing rendered).
 * Sent on its own, it went out as a request of its own ~0.3 s before the first
 * text or tool call, and only one request is in flight at a time, so that
 * output waited a full server round trip behind it. Held until the next event,
 * both leave in one request, in the same order.
 */
const isMessageIdStreamStart = (event: AgentStreamEvent): boolean =>
  event.type === 'stream_start' &&
  !event.data?.newStep &&
  !event.data?.subagent &&
  typeof event.data?.messageId === 'string';

/**
 * Server ingester for `lh hetero exec`: coalesces main-agent text and
 * reasoning deltas into `replace` snapshots, then ships every event through
 * `BatchIngester` (≤50 events/batch, lazy-splice worker, 5-retry back-off)
 * instead of one serial tRPC round-trip per event.
 *
 * History: #15197 replaced the original `BatchIngester` wiring with a
 * single-event serial ingester while introducing the snapshot semantics. That
 * made ingest throughput ~1 event per server round-trip — slower than agents
 * emit events — so long tool-heavy runs kept uploading for many minutes after
 * the CLI agent had already finished (`drain()` must clear the queue before
 * `heteroFinish`). Batching restores throughput; the snapshot coalescing and
 * its ordering/reset semantics are preserved here, and the server contract
 * (`HeterogeneousPersistenceHandler.ingest`) has always accepted ordered
 * event arrays and expected a retrying batch producer.
 *
 * Reasoning gets the same snapshot treatment as text (this change): `replace`
 * snapshots are idempotent under batch redelivery — including a retry landing
 * on a cold replica whose in-memory publish/persistence latches are empty —
 * whereas raw deltas re-append and durably duplicate content.
 */
export class CoalescingBatchIngester {
  private accumulatedReasoning = '';
  private accumulatedText = '';
  private readonly batcher: BatchIngester;
  private heldStreamStart: AgentStreamEvent | undefined;
  private heldStreamStartTimer: ReturnType<typeof setTimeout> | undefined;
  private nextReasoningSnapshotSeq = 0;
  private nextTextSnapshotSeq = 0;
  // At most ONE kind is pending at a time: a delta of the other kind flushes
  // it first (see push).
  private pendingReasoningEvent: AgentStreamEvent | undefined;
  private pendingTextEvent: AgentStreamEvent | undefined;

  /**
   * Pending snapshots join the queue when a batch is cut, not on a timer of
   * their own. A debounce that restarted on every delta held a long answer on
   * the device until Claude Code paused or finished, because deltas arrive
   * every few tens of ms while it streams. Now each request carries the
   * text as it stands when the request leaves, one snapshot per round trip.
   */
  constructor(
    sink: IngestSink,
    /** Forwarded to {@link BatchIngester}: the stream is unrecoverable. */
    onFatal?: (error: Error) => void,
  ) {
    this.batcher = new BatchIngester(sink, undefined, onFatal, () => {
      this.flushHeldStreamStart();
      this.flushPendingReasoningSnapshot();
      this.flushPendingTextSnapshot();
    });
  }

  push(event: AgentStreamEvent): void {
    // An overflow permanently invalidates the stream. Ordinary transport
    // failures retain snapshots and retry in order when the server recovers.
    if (this.batcher.failed) {
      this.accumulatedReasoning = '';
      this.accumulatedText = '';
      this.pendingReasoningEvent = undefined;
      this.pendingTextEvent = undefined;
      this.dropHeldStreamStart();
      return;
    }

    if (isMessageIdStreamStart(event)) {
      // It opens a message: the previous message's snapshots and anything held
      // go first, and the accumulators start over (see the reset below).
      this.flushHeldStreamStart();
      this.flushPendingReasoningSnapshot();
      this.flushPendingTextSnapshot();
      this.accumulatedReasoning = '';
      this.accumulatedText = '';
      this.heldStreamStart = event;
      this.heldStreamStartTimer = setTimeout(
        () => this.flushHeldStreamStart(),
        HELD_STREAM_START_MAX_MS,
      );
      return;
    }
    // Every later event goes after it.
    this.flushHeldStreamStart();

    // Snapshot coalescing is a MAIN-AGENT-ONLY transport optimization: it
    // debounces the main agent's token-level text/reasoning *deltas* into one
    // `replace` snapshot to cut ingest volume — and `replace` makes the
    // content idempotent under batch redelivery. Subagent chunks are
    // explicitly excluded (`!event.data?.subagent`) for two reasons:
    //   1. Subagent text is emitted as ONE full block per turn (see
    //      claudeCode adapter `handleSubagentAssistant` — "the full block IS
    //      the only emission"), so there is nothing to coalesce.
    //   2. The accumulators are single shared buffers with no subagent
    //      scope. Folding subagent blocks in would (a) splice main-agent text
    //      into the subagent message via the shared buffer, and (b) emit a
    //      `replace` snapshot that the server's subagent path *appends*
    //      (`persistSubagentText` has no snapshot semantics) → duplicated /
    //      cross-scope content. Forwarding the raw block straight through lets
    //      the server append it exactly once, correctly.
    if (this.isMainDelta(event, 'text')) {
      // Reasoning precedes text within a message — flush a pending reasoning
      // snapshot first so within-batch order matches emission order.
      this.flushPendingReasoningSnapshot();
      this.accumulatedText += event.data.content;
      this.pendingTextEvent = event;
      this.batcher.requestFlush();
      return;
    }

    if (this.isMainDelta(event, 'reasoning')) {
      this.flushPendingTextSnapshot();
      this.accumulatedReasoning += event.data.reasoning;
      this.pendingReasoningEvent = event;
      this.batcher.requestFlush();
      return;
    }

    // Flush pending snapshots BEFORE the incoming event enters the batch,
    // so within-batch order matches emission order (the server processes a
    // batch sequentially — a boundary or tool event must not overtake the
    // snapshot that preceded it). Reasoning first: it precedes text in the
    // adapters' emission order, and the two land in separate message fields
    // so the relative order between them cannot corrupt state.
    this.flushPendingReasoningSnapshot();
    this.flushPendingTextSnapshot();
    // The accumulators are PER-MESSAGE: they coalesce the deltas of the
    // current assistant message into one `replace` snapshot each. A new
    // message boundary (`stream_start` / `stream_end`, emitted by the
    // adapter's `openMainMessage`) must reset them — otherwise they span the
    // whole run and every later message's snapshot re-emits all prior
    // messages' content verbatim, which the server then persists into the new
    // DB message: cross-message duplication. Reset AFTER flushing the
    // just-ended message's pending snapshots above.
    if (event.type === 'stream_start' || event.type === 'stream_end') {
      this.accumulatedReasoning = '';
      this.accumulatedText = '';
    }
    this.batcher.push(event);
  }

  /** Flush pending snapshots and retry queued batches before `sink.finish`. */
  async drain(): Promise<void> {
    this.flushHeldStreamStart();
    this.flushPendingReasoningSnapshot();
    this.flushPendingTextSnapshot();
    await this.batcher.drain();
  }

  private dropHeldStreamStart() {
    if (this.heldStreamStartTimer) clearTimeout(this.heldStreamStartTimer);
    this.heldStreamStartTimer = undefined;
    this.heldStreamStart = undefined;
  }

  private flushHeldStreamStart() {
    const event = this.heldStreamStart;
    this.dropHeldStreamStart();
    if (event) this.batcher.push(event);
  }

  private isMainDelta(
    event: AgentStreamEvent,
    kind: 'reasoning' | 'text',
  ): event is AgentStreamEvent & { data: Record<string, any> } {
    return (
      event.type === 'stream_chunk' &&
      event.data?.chunkType === kind &&
      typeof event.data?.[kind === 'text' ? 'content' : 'reasoning'] === 'string' &&
      !event.data?.subagent
    );
  }

  private flushPendingTextSnapshot() {
    if (!this.pendingTextEvent) return;

    const baseEvent = this.pendingTextEvent;
    this.pendingTextEvent = undefined;
    this.batcher.push({
      ...baseEvent,
      data: {
        ...baseEvent.data,
        content: this.accumulatedText,
        snapshotMode: 'replace',
        snapshotSeq: ++this.nextTextSnapshotSeq,
      },
    });
  }

  private flushPendingReasoningSnapshot() {
    if (!this.pendingReasoningEvent) return;

    const baseEvent = this.pendingReasoningEvent;
    this.pendingReasoningEvent = undefined;
    this.batcher.push({
      ...baseEvent,
      data: {
        ...baseEvent.data,
        reasoning: this.accumulatedReasoning,
        snapshotMode: 'replace',
        snapshotSeq: ++this.nextReasoningSnapshotSeq,
      },
    });
  }
}
