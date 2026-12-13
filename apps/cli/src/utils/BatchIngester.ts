import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import { delay } from 'es-toolkit';

import { isServerOutageError } from './serverOutage';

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
 * How long a batch keeps retrying while the server is down (5xx, or an edge
 * error page instead of a response). Pods failing readiness or restarting take
 * tens of seconds to a few minutes to come back; the default ~16s schedule
 * gave up first and lost the finished run's final reply.
 */
export const OUTAGE_RETRY_BUDGET_MS = 3 * 60_000;
const OUTAGE_MAX_DELAY_MS = 15_000;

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

/**
 * Sends ordered event batches with bounded retries. A temporary outage leaves
 * the failed batch at the front of the queue; a later push or drain retries it
 * before any newer event. The buffer is byte-limited, so an extended outage
 * fails closed instead of retaining an unbounded native-agent transcript.
 */
export class BatchIngester {
  private buffer: { event: AgentStreamEvent; size: number }[] = [];
  private bufferedBytes = 0;
  private fatalError: Error | null = null;
  private lastSendError: Error | null = null;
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

  /** A failed final drain still prevents the caller from reporting success. */
  async drain(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.startPump();
    await this.worker;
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
        await this.sendWithRetry(batch.map(({ event }) => event));
        if (this.fatalError) break;
        this.buffer.splice(0, batch.length);
        this.bufferedBytes -= batch.reduce((total, item) => total + item.size, 0);
      }
    } catch (error) {
      this.lastSendError = error instanceof Error ? error : new Error(String(error));
    } finally {
      this.pumping = false;
    }
  }

  private async sendWithRetry(batch: AgentStreamEvent[]): Promise<void> {
    let retryDelayMs = 500;
    const startedAt = Date.now();
    for (let attempt = 0; ; attempt++) {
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
        const outage = isServerOutageError(error);
        const outOfRetries = outage
          ? Date.now() - startedAt + retryDelayMs > OUTAGE_RETRY_BUDGET_MS
          : attempt >= MAX_RETRIES;
        if (outOfRetries) throw error;
        await delay(retryDelayMs);
        retryDelayMs = Math.min(retryDelayMs * 2, outage ? OUTAGE_MAX_DELAY_MS : 8_000);
      }
    }
  }
}
