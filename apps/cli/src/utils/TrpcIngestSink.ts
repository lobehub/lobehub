import type {
  LocalHeterogeneousAgentType,
  LocalRuntimeHeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import { isToolCallIdTooLongMessage } from '@lobechat/utils/toolCallIdIssue';

import type { TrpcClient } from '../api/client';
import {
  type IngestAck,
  type IngestSink,
  IngestTerminalError,
  OUTAGE_RETRY_BUDGET_MS,
} from './BatchIngester';
import { CoalescingBatchIngester } from './CoalescingBatchIngester';
import { log } from './logger';
import { MaskingBatchIngester, SecretMasker } from './secretMasker';
import { describeUploadFailure, isServerOutageError } from './serverOutage';

/**
 * `IngestSink` implementation that forwards batches to the server via tRPC
 * (`aiAgent.heteroIngest` / `aiAgent.heteroFinish`).
 *
 * The CLI authenticates using the `LOBEHUB_JWT` env var (operation-scoped JWT
 * injected by the server before spawning the sandbox / desktop process).
 */
const withoutBackgroundTasks = (events: AgentStreamEvent[]) =>
  events.filter((event) => event.type !== 'background_task');

export class TrpcIngestSink implements IngestSink {
  /** Set when the run holds credentials: whatever is sent about it must not quote them. */
  readonly masker = SecretMasker.fromEnv(process.env);

  /**
   * Cleared once the server refused a batch for carrying `background_task`
   * events: a server that predates them rejects the whole batch at input
   * validation, so they are dropped for the rest of the run instead.
   */
  private sendBackgroundTasks = true;

  constructor(
    private readonly client: TrpcClient,
    private readonly agentType: LocalHeterogeneousAgentType | LocalRuntimeHeterogeneousAgentType,
    private readonly operationId: string,
    private readonly topicId: string,
    private readonly assistantMessageId?: string,
  ) {}

  async finish(params: Parameters<IngestSink['finish']>[0]): Promise<void> {
    try {
      await this.sendFinish(params);
    } catch (error) {
      const code = (error as { data?: { code?: string } } | null)?.data?.code;
      if (code !== 'BAD_REQUEST' || params.result !== 'interrupted') throw error;
      // A server that predates `interrupted` rejects it at input validation;
      // `error` is what it recorded for this run before, and still settles it.
      log.warn('Server does not accept the interrupted finish result; reporting error instead');
      await this.sendFinish({ ...params, result: 'error' });
    }
  }

  private async sendFinish(params: Parameters<IngestSink['finish']>[0]): Promise<void> {
    const receipt = {
      agentType: this.agentType,
      assistantMessageId: this.assistantMessageId,
      operationId: this.operationId,
      topicId: this.topicId,
      ...(this.masker?.mask(params) ?? params),
    };
    // A native process may exit while the backend is restarting. Retain this
    // exact terminal receipt until acknowledged; never launch the agent again.
    // Bounded, in-memory retry only: this does not survive killing the wrapper.
    // A server outage (5xx, or an edge error page) is waited out for minutes,
    // like the event upload before it; anything else keeps the short schedule.
    const startedAt = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        await this.client.aiAgent.heteroFinish.mutate(receipt);
        return;
      } catch (error) {
        const code = (error as { data?: { code?: string } } | null)?.data?.code;
        const outage = isServerOutageError(error);
        const waitMs = Math.min(500 * 2 ** attempt, outage ? 15_000 : 8000);
        const outOfRetries = outage
          ? Date.now() - startedAt + waitMs > OUTAGE_RETRY_BUDGET_MS
          : attempt >= 6 || !!code;
        if (outOfRetries) throw error;
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }

  /**
   * The run's error detail for an upload that failed for good. When the agent
   * itself finished cleanly and only a server outage outlasted the retries, say
   * so: the work is done, its output was lost, and retrying is the fix — not
   * the raw `Unexpected token '<'` the edge's error page parsed into.
   */
  describeIngestFailure(error: unknown, agentFinishedCleanly: boolean): string {
    if (agentFinishedCleanly && isServerOutageError(error))
      return `The agent finished, but its output could not be uploaded: ${describeUploadFailure(error)}. Retry to run it again.`;
    return error instanceof Error ? error.message : String(error);
  }

  async ingest(events: AgentStreamEvent[]): Promise<IngestAck> {
    const sendable = this.sendBackgroundTasks ? events : withoutBackgroundTasks(events);
    // Filtering emptied the batch, and an older server refuses an empty one:
    // nothing is left to deliver, so it counts as delivered.
    if (sendable.length === 0 && events.length > 0) return { accepted: true };
    try {
      return await this.send(sendable);
    } catch (error) {
      const code = (error as { data?: { code?: string } } | null)?.data?.code;
      // The server could not store a tool call whose id is too long to index.
      // Resending the batch fails the same way forever, so end the run with the
      // server's explanation instead of retrying.
      if (code === 'BAD_REQUEST' && isToolCallIdTooLongMessage((error as Error)?.message)) {
        throw new IngestTerminalError((error as Error).message);
      }
      const hasTasks = sendable.some((event) => event.type === 'background_task');
      if (code !== 'BAD_REQUEST' || !hasTasks) throw error;
      this.sendBackgroundTasks = false;
      const rest = withoutBackgroundTasks(sendable);
      return rest.length > 0 ? this.send(rest) : { accepted: true };
    }
  }

  private async send(events: AgentStreamEvent[]): Promise<IngestAck> {
    const ack = (await this.client.aiAgent.heteroIngest.mutate({
      agentType: this.agentType,
      assistantMessageId: this.assistantMessageId,
      events: events as any,
      operationId: this.operationId,
      topicId: this.topicId,
    })) as
      | { accepted?: boolean; capabilities?: string[]; reason?: string; resyncSnapshots?: unknown }
      | undefined;

    // Servers older than the refusal contract answer `{ ack: true }` with no
    // verdict; only an explicit `false` means the batch was discarded.
    return {
      accepted: ack?.accepted !== false,
      capabilities: Array.isArray(ack?.capabilities) ? ack.capabilities : undefined,
      reason: ack?.reason,
      resyncSnapshots: Array.isArray(ack?.resyncSnapshots)
        ? ack.resyncSnapshots.filter(
            (k): k is 'reasoning' | 'text' => k === 'text' || k === 'reasoning',
          )
        : undefined,
    };
  }
}

/** The ingester `sink`'s run sends its events through. */
export const createServerIngester = (
  sink: TrpcIngestSink,
  onFatal: (error: Error) => void,
): CoalescingBatchIngester =>
  sink.masker
    ? new MaskingBatchIngester(sink.masker, sink, onFatal)
    : new CoalescingBatchIngester(sink, onFatal);

/** The last 1 KB of an error, masked first: a cut inside a credential would hide it from the mask. */
export const errorTail = (sink: TrpcIngestSink | undefined, detail: string): string =>
  (sink?.masker?.mask(detail) ?? detail).slice(-1024);
