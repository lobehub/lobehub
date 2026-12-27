import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import { HETERO_TEXT_SPLICE_CAPABILITY } from '@lobechat/heterogeneous-agents/textSnapshot';

import { BatchIngester, type IngestSink, IngestTerminalError } from './BatchIngester';

/**
 * Claude Code's first model output of a turn is preceded by a `stream_start`
 * that only records the turn's message id (no `newStep`, nothing rendered).
 */
const isMessageIdStreamStart = (event: AgentStreamEvent): boolean =>
  event.type === 'stream_start' &&
  !event.data?.newStep &&
  !event.data?.subagent &&
  typeof event.data?.messageId === 'string';

/**
 * How long an event that is reliably followed by output waits for the event
 * after it, or `undefined` to send it as usual. Only one request is in flight
 * at a time and the server acknowledges one in 1.5–3 s, so such an event cut
 * into a request of its own made the output right behind it wait that long;
 * held, both leave in one request, in the same order. A held event also joins
 * any batch cut meanwhile, but never leaves alone before its time is up.
 *
 * - A message-id `stream_start` comes 0.3–1.7 s before the turn's first text
 *   or tool call (a tool call's input streams first). It renders nothing, so
 *   holding it longer costs nothing visible.
 * - The permission bridge's producer ACK (`agent_intervention_response` with
 *   `producerAck`) is echoed the moment the user's answer reaches the device,
 *   and Claude Code reports the approved tool's result once it has run it
 *   (~50 ms for a file write, longer for a command). The card stays
 *   "resolving" until the ACK lands, so this hold is shorter: a slow tool
 *   delays the card by at most this much.
 */
const holdMsFor = (event: AgentStreamEvent): number | undefined => {
  if (isMessageIdStreamStart(event)) return 3000;
  if (event.type === 'agent_intervention_response' && event.data?.producerAck === true) return 500;
  return undefined;
};

/** How many times one batch is resent whole before the normal retry path takes over. */
const MAX_RESYNC_RESENDS = 2;

type SnapshotKind = 'reasoning' | 'text';

/** Per-kind coalescing state; see {@link CoalescingBatchIngester}. */
interface SnapshotChannel {
  /** The current message's text so far. */
  accumulated: string;
  /** When the last snapshot was queued, for the legacy cadence. */
  lastQueuedAt: number;
  nextSeq: number;
  /** The newest delta since the last snapshot; its envelope carries the snapshot. */
  pendingEvent: AgentStreamEvent | undefined;
  /** Length of `accumulated` the last queued snapshot reached; the next `splice` starts here. */
  sentLength: number;
}

const newChannel = (): SnapshotChannel => ({
  accumulated: '',
  lastQueuedAt: 0,
  nextSeq: 0,
  pendingEvent: undefined,
  sentLength: 0,
});

/**
 * Until the server says it applies `splice` snapshots, a `replace` snapshot
 * carries the whole message, so its bytes grow with the square of the answer.
 * Space them out in proportion to their size (1 ms per UTF-16 code unit of the
 * text, at least 500 ms) so an older server is sent a geometric series
 * instead. The gap is capped at 3 s: without a cap a long answer would sit on
 * the device for as long as it is big, and the user would see it arrive in
 * rare lumps.
 */
const legacySnapshotGapMs = (length: number) => Math.min(Math.max(500, length), 3000);

/**
 * What a queued `splice` snapshot needs to become a whole one at send time:
 * the channel's full text when the snapshot was queued. Kept beside the event
 * (not on it) so it never goes over the wire.
 */
interface SpliceOrigin {
  fullText: string;
  kind: SnapshotKind;
}

/**
 * Server ingester for `lh hetero exec`: coalesces main-agent text and
 * reasoning deltas into idempotent snapshots, then ships every event through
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
 * Reasoning gets the same snapshot treatment as text (this change): snapshots
 * are idempotent under batch redelivery — including a retry landing
 * on a cold replica whose in-memory publish/persistence latches are empty —
 * whereas raw deltas re-append and durably duplicate content.
 *
 * Snapshot shapes (see `@lobechat/heterogeneous-agents/textSnapshot`):
 * - a message's first snapshot, and every snapshot sent to a server that has not
 *   advertised `text-splice`, is `replace` with the whole text;
 * - after that, `splice` carries only the text since the previous snapshot
 *   (`snapshotOffset` = the length that snapshot reached). One snapshot leaves
 *   per round trip, and a `replace` each time cost 2.8 MB for a 22 KB answer.
 */
export class CoalescingBatchIngester {
  private readonly batcher: BatchIngester;
  private readonly channels: Record<SnapshotKind, SnapshotChannel> = {
    reasoning: newChannel(),
    text: newChannel(),
  };
  private deferredTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Channels the server asked to resync (`ack.resyncSnapshots`): a splice
   * would have left a gap, so the server applied nothing from that batch.
   * Snapshots of the channel go out whole until a whole one is acknowledged.
   */
  private readonly needsReplace: Record<SnapshotKind, boolean> = {
    reasoning: false,
    text: false,
  };
  /** Queued `splice` snapshots, so they can be re-decided at send time. */
  private readonly spliceOrigins = new WeakMap<AgentStreamEvent, SpliceOrigin>();
  /** An event waiting for the one after it; see {@link holdMsFor}. */
  private heldEvent: AgentStreamEvent | undefined;
  private heldEventTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Whether the server's latest ack advertised `text-splice`. Re-read on every
   * ack: a request landing on a replica that predates it (mid-deploy) clears it,
   * and the next snapshot is whole again.
   */
  private spliceSupported = false;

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
    const observingSink: IngestSink = {
      finish: (params) => sink.finish(params),
      ingest: async (events) => {
        // Decided here, per attempt, not when the snapshot was queued: a
        // retry or a batch queued before the server lost `text-splice` (a
        // rollback, or a request landing on an older replica) must not send a
        // suffix the server will not apply.
        let outgoing = events.map((event) => this.settleSnapshot(event));
        let ack = await sink.ingest(outgoing);
        this.spliceSupported = ack?.capabilities?.includes(HETERO_TEXT_SPLICE_CAPABILITY) === true;
        // `resyncSnapshots` means the server applied NOTHING from the batch:
        // resend the same events (same seqs) with those channels' splices
        // whole, before the batch counts as delivered.
        for (let resend = 0; ack?.resyncSnapshots?.length; resend++) {
          for (const kind of ack.resyncSnapshots) this.needsReplace[kind] = true;
          if (resend >= MAX_RESYNC_RESENDS) {
            // Terminal like a refusal: retrying the batch cannot make the server
            // accept a whole snapshot it keeps refusing, and the queue is blocked.
            throw new IngestTerminalError(
              `Server still asked for a whole snapshot of ${ack.resyncSnapshots.join(', ')} after ${MAX_RESYNC_RESENDS} resends`,
            );
          }
          outgoing = events.map((event) => this.settleSnapshot(event));
          ack = await sink.ingest(outgoing);
          this.spliceSupported =
            ack?.capabilities?.includes(HETERO_TEXT_SPLICE_CAPABILITY) === true;
        }
        this.observeResync(outgoing);
        return ack;
      },
    };
    this.batcher = new BatchIngester(
      observingSink,
      undefined,
      (error) => {
        this.clearDeferredTimer();
        onFatal?.(error);
      },
      () => {
        // Only alongside other events: a request returning while one is held
        // would otherwise cut a batch of just that event (see `holdMsFor`).
        if (this.batcher.queuedCount > 0) this.flushHeldEvent();
        this.flushPendingSnapshot('reasoning', false);
        this.flushPendingSnapshot('text', false);
      },
    );
  }

  push(event: AgentStreamEvent): void {
    // An overflow permanently invalidates the stream. Ordinary transport
    // failures retain snapshots and retry in order when the server recovers.
    if (this.batcher.failed) {
      this.clearDeferredTimer();
      this.resetAccumulators();
      this.channels.reasoning.pendingEvent = undefined;
      this.channels.text.pendingEvent = undefined;
      this.dropHeldEvent();
      return;
    }

    const holdMs = holdMsFor(event);
    if (holdMs !== undefined) {
      // Anything held and pending snapshots precede it.
      this.flushHeldEvent();
      this.flushPendingSnapshot('reasoning');
      this.flushPendingSnapshot('text');
      // A `stream_start` opens a message: the accumulators start over (see the
      // reset below).
      if (event.type === 'stream_start') this.resetAccumulators();
      this.heldEvent = event;
      this.heldEventTimer = setTimeout(() => this.flushHeldEvent(), holdMs);
      return;
    }
    // Every later event goes after it.
    this.flushHeldEvent();

    // Snapshot coalescing is a MAIN-AGENT-ONLY transport optimization: it
    // debounces the main agent's token-level text/reasoning *deltas* into one
    // snapshot to cut ingest volume — and snapshots make the
    // content idempotent under batch redelivery. Subagent chunks are
    // explicitly excluded (`!event.data?.subagent`) for two reasons:
    //   1. Subagent text is emitted as ONE full block per turn (see
    //      claudeCode adapter `handleSubagentAssistant` — "the full block IS
    //      the only emission"), so there is nothing to coalesce.
    //   2. The accumulators are single shared buffers with no subagent
    //      scope. Folding subagent blocks in would (a) splice main-agent text
    //      into the subagent message via the shared buffer, and (b) emit a
    //      snapshot that the server's subagent path *appends*
    //      (`persistSubagentText` has no snapshot semantics) → duplicated /
    //      cross-scope content. Forwarding the raw block straight through lets
    //      the server append it exactly once, correctly.
    if (this.isMainDelta(event, 'text')) {
      // Reasoning precedes text within a message — flush a pending reasoning
      // snapshot first so within-batch order matches emission order.
      this.flushPendingSnapshot('reasoning');
      this.channels.text.accumulated += event.data.content;
      this.channels.text.pendingEvent = event;
      this.batcher.requestFlush();
      return;
    }

    if (this.isMainDelta(event, 'reasoning')) {
      this.flushPendingSnapshot('text');
      this.channels.reasoning.accumulated += event.data.reasoning;
      this.channels.reasoning.pendingEvent = event;
      this.batcher.requestFlush();
      return;
    }

    // Flush pending snapshots BEFORE the incoming event enters the batch,
    // so within-batch order matches emission order (the server processes a
    // batch sequentially — a boundary or tool event must not overtake the
    // snapshot that preceded it). Reasoning first: it precedes text in the
    // adapters' emission order, and the two land in separate message fields
    // so the relative order between them cannot corrupt state.
    this.flushPendingSnapshot('reasoning');
    this.flushPendingSnapshot('text');
    // The accumulators are PER-MESSAGE: they coalesce the deltas of the
    // current assistant message into one snapshot each. A new
    // message boundary (`stream_start` / `stream_end`, emitted by the
    // adapter's `openMainMessage`) must reset them — otherwise they span the
    // whole run and every later message's snapshot re-emits all prior
    // messages' content verbatim, which the server then persists into the new
    // DB message: cross-message duplication. Reset AFTER flushing the
    // just-ended message's pending snapshots above.
    if (event.type === 'stream_start' || event.type === 'stream_end') this.resetAccumulators();
    this.batcher.push(event);
  }

  /**
   * Send the operation heartbeat. It rides the queue while uploads go through,
   * as every other event does. While the head batch keeps failing it goes in a
   * request of its own instead: queued, it waited behind that batch, so a run
   * whose output the edge kept refusing also stopped renewing its lease and was
   * declared dead an hour later.
   */
  heartbeat(event: AgentStreamEvent): void {
    if (this.batcher.uploadFailing) this.batcher.sendOutOfBand([event]);
    else this.push(event);
  }

  /** Flush pending snapshots and retry queued batches before `sink.finish`. */
  async drain(): Promise<void> {
    // Drain queues everything with `force`, so a deferred wake-up is moot.
    this.clearDeferredTimer();
    this.flushHeldEvent();
    this.flushPendingSnapshot('reasoning');
    this.flushPendingSnapshot('text');
    await this.batcher.drain();
  }

  private clearDeferredTimer() {
    if (this.deferredTimer) clearTimeout(this.deferredTimer);
    this.deferredTimer = undefined;
  }

  /**
   * The wire form of a queued snapshot for this attempt: a `splice` goes out
   * whole when the server cannot apply it or asked for a resync.
   */
  private settleSnapshot(event: AgentStreamEvent): AgentStreamEvent {
    const origin = this.spliceOrigins.get(event);
    if (!origin || event.data?.snapshotMode !== 'splice') return event;
    if (this.spliceSupported && !this.needsReplace[origin.kind]) return event;
    const { snapshotOffset: _offset, ...data } = event.data;
    return {
      ...event,
      data: {
        ...data,
        [origin.kind === 'text' ? 'content' : 'reasoning']: origin.fullText,
        snapshotMode: 'replace',
      },
    };
  }

  /**
   * A channel stays in whole-snapshot mode until a batch containing a whole
   * snapshot of it was acknowledged without a resync request.
   */
  private observeResync(sent: AgentStreamEvent[]) {
    for (const kind of ['reasoning', 'text'] as const) {
      const field = kind === 'text' ? 'content' : 'reasoning';
      if (
        this.needsReplace[kind] &&
        sent.some(
          (e) =>
            e.type === 'stream_chunk' &&
            e.data?.chunkType === kind &&
            typeof e.data?.[field] === 'string' &&
            e.data?.snapshotMode === 'replace',
        )
      )
        this.needsReplace[kind] = false;
    }
  }

  private dropHeldEvent() {
    if (this.heldEventTimer) clearTimeout(this.heldEventTimer);
    this.heldEventTimer = undefined;
    this.heldEvent = undefined;
  }

  private flushHeldEvent() {
    const event = this.heldEvent;
    this.dropHeldEvent();
    if (event) this.batcher.push(event);
  }

  private isMainDelta(
    event: AgentStreamEvent,
    kind: SnapshotKind,
  ): event is AgentStreamEvent & { data: Record<string, any> } {
    return (
      event.type === 'stream_chunk' &&
      event.data?.chunkType === kind &&
      typeof event.data?.[kind === 'text' ? 'content' : 'reasoning'] === 'string' &&
      !event.data?.subagent
    );
  }

  private resetAccumulators() {
    for (const channel of Object.values(this.channels)) {
      channel.accumulated = '';
      channel.sentLength = 0;
    }
    // `needsReplace` is deliberately kept: older splices of the previous
    // message may still be queued and must go out whole.
  }

  /**
   * Queue the pending snapshot of one kind. `force` is false only from the
   * pre-send hook, where a server that cannot splice defers a growing
   * `replace` (see {@link legacySnapshotGapMs}); a boundary or drain always
   * sends it so ordering and the final text are never held back.
   */
  private flushPendingSnapshot(kind: SnapshotKind, force = true) {
    const channel = this.channels[kind];
    const baseEvent = channel.pendingEvent;
    if (!baseEvent) return;

    const offset = channel.sentLength;
    const total = channel.accumulated.length;
    const splice = offset > 0 && this.spliceSupported && !this.needsReplace[kind];

    // Only a server without splice needs the legacy cadence; a channel in resync on a
    // splice-capable server sends its whole snapshot right away.
    if (!force && offset > 0 && !this.spliceSupported) {
      const wait = channel.lastQueuedAt + legacySnapshotGapMs(total) - Date.now();
      if (wait > 0) {
        // Wake the pump when the gap is over: with nothing else queued no
        // request would start, and the snapshot would wait for the next delta.
        if (!this.deferredTimer) {
          this.deferredTimer = setTimeout(() => {
            this.deferredTimer = undefined;
            this.batcher.requestFlush();
          }, wait);
          // Never keep the process alive for a snapshot nobody will send.
          this.deferredTimer.unref?.();
        }
        return;
      }
    }

    channel.pendingEvent = undefined;
    // Nothing new since the last snapshot (an empty delta).
    if (total === offset) return;

    const field = kind === 'text' ? 'content' : 'reasoning';
    channel.lastQueuedAt = Date.now();
    channel.sentLength = total;
    const snapshot: AgentStreamEvent = {
      ...baseEvent,
      data: {
        ...baseEvent.data,
        [field]: splice ? channel.accumulated.slice(offset) : channel.accumulated,
        snapshotMode: splice ? 'splice' : 'replace',
        ...(splice ? { snapshotOffset: offset } : {}),
        snapshotSeq: ++channel.nextSeq,
      },
    };
    if (splice) this.spliceOrigins.set(snapshot, { fullText: channel.accumulated, kind });
    this.batcher.push(snapshot);
  }
}
