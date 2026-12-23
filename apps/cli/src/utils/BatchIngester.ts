import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import { delay } from 'es-toolkit';

import { describeRequestFailure, type RequestFailure } from '../api/httpFailure';
import { log } from './logger';
import { isContentRefusal, toUndeliverablePlaceholder } from './undeliverableEvent';

/**
 * Server verdict on one batch. `accepted: false` means the server took the
 * batch and threw it away — the operation is over on its side — so the events
 * are lost for good and retrying cannot help.
 */
export interface IngestAck {
  accepted: boolean;
  /** Wire features the server applies; absent on servers that predate the field. */
  capabilities?: string[];
  reason?: string;
  /**
   * The server applied NOTHING from this batch because a splice of these
   * channels would leave a gap: resend the same batch with every splice of
   * these channels sent whole (`replace`).
   */
  resyncSnapshots?: Array<'reasoning' | 'text'>;
}

export interface IngestSink {
  finish: (params: {
    error?: {
      /**
       * Structured status-guide error (`classifyHeteroProcessFailure` output:
       * `agentType` + `code` + details). Persisted verbatim as the
       * `ChatMessageError.body` so the client renders the dedicated
       * install/sign-in guide instead of the generic error card.
       */
      body?: Record<string, unknown>;
      message: string;
      type: string;
    };
    /**
     * `interrupted`: the agent stopped its own turn (e.g. Claude Code after the
     * user rejected a tool approval) — terminal, but neither delivered nor failed.
     */
    result: 'cancelled' | 'error' | 'interrupted' | 'success';
    sessionId?: string;
  }) => Promise<void>;
  ingest: (events: AgentStreamEvent[]) => Promise<IngestAck>;
}

export class NoopIngestSink implements IngestSink {
  async finish(_params: Parameters<IngestSink['finish']>[0]): Promise<void> {}
  async ingest(_events: AgentStreamEvent[]): Promise<IngestAck> {
    return { accepted: true };
  }
}

const MAX_BATCH = 50;
/**
 * How long an idle ingester waits after the first event before sending, so a
 * burst the agent prints together leaves as one request. Claude Code asks for
 * a tool's permission ~50ms after announcing the call, and the two should
 * reach the approval card together. Events that arrive while a request is in
 * flight never wait on this: they leave as the next batch the moment it
 * returns.
 */
const FLUSH_INTERVAL_MS = 100;
const MAX_RETRIES = 5;
/**
 * Pause after a failed round (one {@link BatchIngester.sendWithRetry}: the
 * first attempt and {@link MAX_RETRIES} retries, ~15 s) before the next. The
 * queue keeps retrying on its own while the agent is silent; before, only a
 * new event (the 30 s heartbeat, in practice) restarted it, so this keeps that
 * cadence.
 */
const FAILED_ROUND_PAUSE_MS = 30_000;
/**
 * Failed rounds in a row on the same head batch before its events are sent one
 * at a time. A batch the edge or the server refuses for its content (a WAF
 * rule matching a command in a tool result) fails the same way forever, and it
 * held every later event, heartbeats included, until the run was declared dead
 * an hour later. Two rounds (~1 minute) ride out a short outage first.
 */
const ISOLATE_AFTER_FAILED_ROUNDS = 2;
/** Retries per request while sending events one at a time; the round already retried in full. */
const ISOLATED_RETRIES = 1;
/**
 * How long the queue may go without the server taking anything before the run
 * is failed. Long enough to ride out a server restart or deploy (one to two
 * minutes) and the one-at-a-time pass above, and far shorter than the hour
 * after which the server would declare the run dead with nothing to show: past
 * this point the user is better served by an error naming the failure than by
 * an agent working on output nobody will see.
 */
export const UPLOAD_STALL_TIMEOUT_MS = 5 * 60_000;

/** A send failure retrying cannot fix: the stream fails at once instead of being retried. */
export class IngestTerminalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IngestTerminalError';
  }
}

/** The server acknowledged a batch and discarded it — see {@link IngestAck}. */
export class IngestRejectedError extends IngestTerminalError {
  constructor(readonly reason?: string) {
    super(
      `Server discarded the agent's output${reason ? ` (${reason})` : ''}: this run is no longer the topic's active operation, so nothing it produced was saved`,
    );
    this.name = 'IngestRejectedError';
  }
}

/** Nothing reached the server for {@link UPLOAD_STALL_TIMEOUT_MS}: the run cannot report its output. */
export class IngestStalledError extends Error {
  constructor(
    stalledMs: number,
    readonly lastFailure: string,
  ) {
    super(
      `Could not upload the agent's output for ${Math.round(stalledMs / 60_000)} minutes, so the run was stopped (last failure: ${lastFailure})`,
    );
    this.name = 'IngestStalledError';
  }
}

interface QueuedEvent {
  event: AgentStreamEvent;
  size: number;
}

/**
 * Sends ordered event batches with bounded retries. A temporary outage leaves
 * the failed batch at the front of the queue, and the queue retries it, before
 * any newer event, every {@link FAILED_ROUND_PAUSE_MS}. A head that keeps
 * failing is sent one event at a time, and an event that still fails alone is
 * replaced by a note saying so. Nothing delivered for
 * {@link UPLOAD_STALL_TIMEOUT_MS} fails the stream. The buffer is byte-limited,
 * so an extended outage fails closed instead of retaining an unbounded
 * native-agent transcript.
 */
export class BatchIngester {
  private buffer: QueuedEvent[] = [];
  private bufferedBytes = 0;
  /** Failed rounds in a row on the current head; reset when a batch is delivered. */
  private failedRounds = 0;
  /** When the current run of failed rounds started; `null` while uploads go through. */
  private failingSince: number | null = null;
  private fatalError: Error | null = null;
  /** When the queue last delivered anything. */
  private lastDeliveredAt = 0;
  private lastSendError: Error | null = null;
  private outOfBand: Promise<void> | undefined;
  private pumping = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private worker: Promise<void> = Promise.resolve();

  constructor(
    private readonly sink: IngestSink,
    private readonly maxBufferedBytes = 16 * 1024 * 1024,
    /**
     * Called once, the moment the stream becomes unrecoverable (the server
     * discarded a batch, or the buffer overflowed). Without it the verdict only
     * surfaces at `drain()`, i.e. after the agent has finished — so a run whose
     * output is already being thrown away keeps working for however long it had
     * left. The caller uses this to stop the agent instead.
     */
    private readonly onFatal?: (error: Error) => void,
    /**
     * Runs right before each batch is cut, so a caller holding back data that
     * newer data replaces (text snapshots) can queue its latest copy then:
     * every request carries the freshest snapshot, and none is sent twice.
     */
    private readonly beforeSend?: () => void,
  ) {}

  /** Only a lost/overflowed stream is permanent; a transport outage can recover. */
  get failed(): boolean {
    return this.fatalError !== null;
  }

  /**
   * Events queued and not yet acknowledged. Read from `beforeSend`, it counts
   * what the batch about to be cut carries.
   */
  get queuedCount(): number {
    return this.buffer.length;
  }

  /** Whether the last round failed and nothing has been delivered since. */
  get uploadFailing(): boolean {
    return this.failingSince !== null;
  }

  push(event: AgentStreamEvent): void {
    if (this.fatalError) return;
    const size = Buffer.byteLength(JSON.stringify(event));
    if (this.bufferedBytes + size > this.maxBufferedBytes) {
      this.fail(new Error('Agent event buffer limit exceeded while waiting for upload'));
      this.buffer = [];
      this.bufferedBytes = 0;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      return;
    }
    this.buffer.push({ event, size });
    this.bufferedBytes += size;
    if (this.pumping) return;
    if (this.buffer.length >= MAX_BATCH) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.startPump();
    } else {
      this.requestFlush();
    }
  }

  /**
   * Schedule a send without queuing an event, for data `beforeSend` will
   * add. A request already in flight picks it up when it returns.
   */
  requestFlush(): void {
    if (this.fatalError || this.pumping || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.startPump();
    }, FLUSH_INTERVAL_MS);
  }

  /**
   * Send events in a request of their own, never behind the queue: the
   * operation heartbeat, which must keep the run alive while a head batch is
   * being retried. At most one is in flight; a refusal fails the stream like a
   * queued batch's would.
   */
  sendOutOfBand(events: AgentStreamEvent[]): void {
    if (this.fatalError || this.outOfBand) return;
    this.outOfBand = (async () => {
      try {
        const ack = await this.sink.ingest(events);
        if (ack && ack.accepted === false) this.fail(new IngestRejectedError(ack.reason));
      } catch (error) {
        if (error instanceof IngestTerminalError) this.fail(error);
        else log.warn(`Heartbeat upload failed: ${describeRequestFailure(error).summary}`);
      } finally {
        this.outOfBand = undefined;
      }
    })();
  }

  /**
   * Deliver everything queued. Waits through failed rounds until the queue is
   * empty or the stream fails (refused, or stalled for
   * {@link UPLOAD_STALL_TIMEOUT_MS}); a failed drain prevents the caller from
   * reporting success.
   */
  async drain(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.startPump();
    await this.worker;
    // A heartbeat still in flight must not land after the run's finish receipt.
    await this.outOfBand;
    if (this.fatalError) throw this.fatalError;
    if (this.lastSendError) throw this.lastSendError;
  }

  /** Latch the terminal state and tell the caller once, never twice. */
  private fail(error: Error): void {
    if (this.fatalError) return;
    this.fatalError = error;
    this.onFatal?.(error);
  }

  private startPump(): void {
    if (this.pumping || this.fatalError) return;
    // Claim the pump before `beforeSend`, so what it queues only joins the
    // buffer instead of scheduling a send of its own.
    this.pumping = true;
    this.beforeSend?.();
    if (this.fatalError || this.buffer.length === 0) {
      this.pumping = false;
      return;
    }
    this.lastSendError = null;
    this.worker = this.pump();
  }

  private async pump(): Promise<void> {
    try {
      while (!this.fatalError) {
        this.beforeSend?.();
        if (this.fatalError || this.buffer.length === 0) break;
        // Remove only acknowledged events. A failed or partially acknowledged
        // batch must be redelivered before the events queued behind it.
        const batch = this.buffer.slice(0, MAX_BATCH);
        const roundStartedAt = Date.now();
        try {
          if (this.failedRounds >= ISOLATE_AFTER_FAILED_ROUNDS) {
            await this.sendOneByOne(batch);
          } else {
            await this.sendWithRetry(batch.map(({ event }) => event));
            this.acknowledge(batch);
          }
          if (this.fatalError) break;
          this.failedRounds = 0;
        } catch (error) {
          if (error instanceof IngestTerminalError || this.fatalError) throw error;
          this.failingSince ??= Math.max(roundStartedAt, this.lastDeliveredAt);
          this.failedRounds++;
          this.reportFailedRound(batch.length, error);
          if (this.fatalError) break;
          await delay(FAILED_ROUND_PAUSE_MS);
        }
      }
    } catch (error) {
      this.lastSendError = error instanceof Error ? error : new Error(String(error));
    } finally {
      this.pumping = false;
    }
  }

  /** Drop delivered events from the front of the queue. */
  private acknowledge(items: QueuedEvent[]): void {
    // An overflow empties the queue while a request is in flight.
    if (this.buffer[0] !== items[0]) return;
    this.buffer.splice(0, items.length);
    this.bufferedBytes -= items.reduce((total, item) => total + item.size, 0);
    this.failingSince = null;
    this.lastDeliveredAt = Date.now();
  }

  /**
   * Send a head batch that keeps failing one event at a time, so the events
   * the server takes go through and the one it does not is found. When the
   * server or the edge refuses that one (see {@link isContentRefusal}), it is
   * replaced by a note (same ids and shape, output removed) so the run's later
   * events can follow. Any other failure (an outage) keeps it queued as is.
   * When the note fails as well, the failure is not about the content. In both
   * cases the round fails and the stall timeout bounds the retries.
   */
  private async sendOneByOne(batch: QueuedEvent[]): Promise<void> {
    for (const item of batch) {
      if (this.fatalError) return;
      try {
        await this.sendWithRetry([item.event], ISOLATED_RETRIES);
      } catch (error) {
        if (error instanceof IngestTerminalError) throw error;
        const failure = describeRequestFailure(error);
        if (!isContentRefusal(failure)) throw error;
        await this.sendWithRetry(
          [toUndeliverablePlaceholder(item.event, failure)],
          ISOLATED_RETRIES,
        );
        log.warn(
          `Replaced a ${item.event.type} event (${item.size} bytes) the server would not take with a note: ${failure.summary}`,
        );
      }
      this.acknowledge([item]);
    }
  }

  private reportFailedRound(batchSize: number, error: unknown): void {
    const failure: RequestFailure = describeRequestFailure(error);
    const stalledMs = Date.now() - (this.failingSince ?? Date.now());
    log.warn(
      `Upload of ${batchSize} event(s) failed ${this.failedRounds} round(s) in a row (${Math.round(stalledMs / 1000)}s without delivery): ${failure.summary}`,
    );
    if (stalledMs >= UPLOAD_STALL_TIMEOUT_MS) {
      this.fail(new IngestStalledError(stalledMs, failure.summary));
    } else if (this.failedRounds === ISOLATE_AFTER_FAILED_ROUNDS) {
      log.warn('Sending the queued events one at a time to get past the one the server refuses');
    }
  }

  private async sendWithRetry(batch: AgentStreamEvent[], maxRetries = MAX_RETRIES): Promise<void> {
    let retryDelayMs = 500;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (this.fatalError) throw this.fatalError;
      try {
        const ack = await this.sink.ingest(batch);
        // A refusal is terminal, not transport noise: the server has closed the
        // operation and will discard every later batch the same way. Fail the
        // stream instead of retrying, so the run stops buffering and reports the
        // loss at `drain()` rather than exiting 0 on output nobody stored.
        if (ack && ack.accepted === false) {
          throw new IngestRejectedError(ack.reason);
        }
        return;
      } catch (error) {
        if (error instanceof IngestTerminalError) {
          this.fail(error);
          throw error;
        }
        if (attempt === maxRetries) throw error;
        await delay(retryDelayMs);
        retryDelayMs = Math.min(retryDelayMs * 2, 8_000);
      }
    }
  }
}
