import type {
  LlmCancelData,
  LlmExecuteData,
  LlmRelayDeadlines,
  LlmRelayMethod,
} from '@lobechat/agent-gateway-client';
import type {
  ChatMethodOptions,
  ChatStreamPayload,
  GenerateObjectOptions,
  GenerateObjectPayload,
  ModelRuntime,
  ProviderResponseDiagnostics,
  PullModelParams,
} from '@lobechat/model-runtime';
import { createCallbacksTransformer, estimateOpenAIChatInputTokens } from '@lobechat/model-runtime';
import type { ModelUsage } from '@lobechat/types';
import debug from 'debug';
import type Redis from 'ioredis';

import { getInvocationDeadline } from '@/server/utils/invocationDeadline';
import { encodeAsync } from '@/utils/tokenizer';

import { getModelResponseLimits } from '../adapters/modelResponseWatch';
import { getAgentRuntimeRedisClient } from '../redis';
import type { IStreamEventManager } from '../types';
import {
  createClientLlmExecutorLostError,
  createClientLlmExecutorUnavailableError,
  createClientLlmTimeoutError,
} from './errors';
import {
  DEFAULT_LLM_RELAY_DEADLINES,
  fitLlmRelayDeadlines,
  LLM_RELAY_KEY_GRACE_MS,
  llmRelayKeys,
  signLlmRelayLease,
} from './protocol';
import type { RelayDeadline, StoredRelayBatch } from './RelayBatchReader';
import { RelayBatchReader } from './RelayBatchReader';

const log = debug('lobe-server:agent-runtime:llm-relay');

/** What brings the events of a call to the clients of the user. */
export type LlmRelayChannel = Pick<
  IStreamEventManager,
  'closeLlmCall' | 'publishStreamEvent' | 'sendLlmCancel' | 'sendLlmExecute'
>;

/** Where a device hands in what it answers. Its endpoints write to the same one. */
export const llmRelayRedis = () => getAgentRuntimeRedisClient();

export interface RelayModelRuntimeParams {
  /** Assistant message the attempt streams into, for the client's local rendering. */
  assistantMessageId?: string;
  attempt: number;
  callId: string;
  /**
   * Gateway channel `llm_execute` / `llm_cancel` go out on, when the executor
   * listens on another run's (a sub-agent relaying through its parent's).
   * Defaults to `operationId`, which the event still names as the run.
   */
  channelOperationId?: string;
  deadlines?: LlmRelayDeadlines;
  /**
   * How long the keys of the call live without a sign of this process. For a call that may take
   * longer than anything should be kept for a process that is gone. By default they last as long
   * as the call may.
   */
  keyTtlMs?: number;
  now?: () => number;
  operationId: string;
  preferredClientId?: string;
  provider: string;
  redis: Redis;
  runtimeProvider: string;
  stepIndex: number;
  streamManager: LlmRelayChannel;
  userId: string;
}

/**
 * Take back a call whose process is gone, before another one takes its place.
 * The device stops on the event, or on the answer to its next upload, and
 * whatever it still sends finds no open call.
 */
export async function withdrawLlmCall(
  params: Pick<
    RelayModelRuntimeParams,
    | 'callId'
    | 'channelOperationId'
    | 'operationId'
    | 'redis'
    | 'stepIndex'
    | 'streamManager'
    | 'userId'
  >,
) {
  const { callId, redis, stepIndex, streamManager, userId } = params;
  const channel = params.channelOperationId ?? params.operationId;
  const owner = await redis.get(llmRelayKeys.open(callId));
  if (owner && owner !== userId) return;
  if (owner) await redis.del(llmRelayKeys.open(callId), llmRelayKeys.payload(callId));
  // Also for a call that ran out: the gateway hands it to every client that connects.
  await Promise.allSettled([
    streamManager.sendLlmCancel?.(channel, { callId, reason: 'superseded', stepIndex }),
    streamManager.closeLlmCall?.(channel, callId),
  ]);
}

/** What the attempt learned besides the stream, read back by the transport. */
export interface RelayAttemptResult {
  /** The client reported no usage; the server estimated it. */
  usageEstimated: boolean;
}

export type RelayedChunk = StoredRelayBatch['chunks'][number];

export interface RelayedOutput {
  /** An error of the model is the last one of them. */
  chunks: RelayedChunk[];
  done: boolean;
}

/** A chat that runs on a device. */
export interface RelayedChat {
  /** The rest is not wanted any more. Does nothing once the chat is over. */
  cancel: (reason: LlmCancelData['reason']) => Promise<void>;
  /** Throws when the device or the time is gone, and then has cleaned up. */
  next: () => Promise<RelayedOutput>;
}

const toSseLines = (chunk: RelayedChunk) => [
  ...(chunk.id ? [`id: ${chunk.id}\n`] : []),
  `event: ${chunk.type}\n`,
  `data: ${JSON.stringify(chunk.data ?? null)}\n\n`,
];

const createAbortError = () => {
  const error = new Error('The relayed LLM attempt was aborted');
  error.name = 'AbortError';
  return error;
};

/**
 * Server half of the LLM relay (T-540 §3.3): same shape as {@link ModelRuntime}
 * for `serverCallLlmAttempt`, but `chat()` does not dial the provider. It
 * stores the request for the user's device, dispatches `llm_execute`, and turns
 * the batches the device uploads back into the normalized protocol stream. The
 * rest of the pipeline — persistence, push, tool-call resolution, usage, the
 * next step — runs unchanged on that stream.
 *
 * Not built through `initModelRuntimeFromDB`, so the cloud billing hooks never
 * see a relayed call: the user's own device paid for it.
 *
 * One instance per attempt: `callId` is the attempt's idempotency key.
 */
export class RelayModelRuntime implements Pick<
  ModelRuntime,
  'chat' | 'generateObject' | 'handleChatStreamError' | 'models' | 'pullModel'
> {
  readonly result: RelayAttemptResult = { usageEstimated: false };

  private readonly deadlines: LlmRelayDeadlines;
  private readonly now: () => number;
  private renewal?: NodeJS.Timeout;

  constructor(private readonly params: RelayModelRuntimeParams) {
    this.deadlines = fitLlmRelayDeadlines(
      params.deadlines ?? DEFAULT_LLM_RELAY_DEADLINES,
      getInvocationDeadline(),
    );
    this.now = params.now ?? Date.now;
  }

  async chat(payload: ChatStreamPayload, options: ChatMethodOptions = {}): Promise<Response> {
    const reader = await this.start('chat', JSON.stringify(payload), payload.model);

    return new Response(
      this.createStream(reader, payload, options).pipeThrough(
        createCallbacksTransformer(options.callback),
      ),
      // Trace ids and the like, as every provider runtime sets them.
      { headers: options.headers },
    );
  }

  /** `chat()` for a caller that built the request itself, and reads the chunks as they are. */
  async relayChat(
    { model, payloadJson }: { model: string; payloadJson: string },
    options: Pick<ChatMethodOptions, 'onProviderEvent' | 'signal'> = {},
  ): Promise<RelayedChat> {
    const reader = await this.start('chat', payloadJson, model);
    return this.readChat(reader, () => JSON.parse(payloadJson) as ChatStreamPayload, options);
  }

  /**
   * Structured output on the device (`runtime.generateObject`), returned as the
   * value the device uploaded (see {@link collectResult}).
   */
  async generateObject(
    payload: GenerateObjectPayload,
    options: GenerateObjectOptions = {},
  ): Promise<any> {
    const reader = await this.start('generateObject', JSON.stringify(payload), payload.model);
    return this.collectResult(reader, options.signal);
  }

  /** The provider's model list, as the device's runtime reads it. */
  async models(): Promise<any> {
    const reader = await this.start('models', '{}', '');
    return this.collectResult(reader);
  }

  /**
   * Download a model on the device (Ollama). The response streams the
   * provider's own progress lines; a failure ends it with a
   * `{"status":"error"}` line, the shape a progress reader already handles.
   */
  async pullModel(params: PullModelParams, options: { signal?: AbortSignal } = {}) {
    const reader = await this.start('pullModel', JSON.stringify(params), params.model);
    return new Response(this.createProgressStream(reader, options.signal), {
      headers: { 'content-type': 'application/x-ndjson' },
    });
  }

  /**
   * Store the request for the device and hand it the call. Throws an
   * unavailable-executor error when nobody can pick it up.
   */
  private async start(method: LlmRelayMethod, payloadJson: string, model: string) {
    const { callId, provider, redis } = this.params;
    const dispatchedAt = this.now();
    const ttlMs = this.keyTtlMs;

    await redis
      .multi()
      .del(
        llmRelayKeys.bytes(callId),
        llmRelayKeys.cancel(callId),
        llmRelayKeys.lease(callId),
        llmRelayKeys.stream(callId),
      )
      .set(llmRelayKeys.payload(callId), payloadJson, 'PX', ttlMs)
      .set(llmRelayKeys.open(callId), this.params.userId, 'PX', ttlMs)
      .exec();
    this.keepKeys();

    let delivered: number | undefined;
    try {
      delivered = await this.dispatch(method, model, dispatchedAt);
    } catch (error) {
      log('[%s] llm_execute dispatch failed: %O', callId, error);
      await this.cleanup();
      throw createClientLlmExecutorUnavailableError(provider, 'relay_unsupported');
    }

    // The gateway reached no client at all: nobody can claim the call, so
    // waiting out `claimMs` would only delay the run's `waiting_for_client`.
    if (delivered === 0) {
      log('[%s] llm_execute reached no client', callId);
      await this.cleanup();
      throw createClientLlmExecutorUnavailableError(provider, 'not_delivered');
    }

    return new RelayBatchReader(
      redis.duplicate(),
      llmRelayKeys.stream(callId),
      this.deadlines,
      dispatchedAt,
      getModelResponseLimits().slowAfterMs,
      this.now,
    );
  }

  /**
   * The provider was never called from here: the device already normalized
   * its error into the uploaded stream. Nothing to sanitize or bill.
   */
  async handleChatStreamError(error: unknown): Promise<void> {
    log('[%s] relayed attempt failed: %O', this.params.callId, error);
  }

  private get keyTtlMs() {
    return this.params.keyTtlMs ?? this.deadlines.totalMs + LLM_RELAY_KEY_GRACE_MS;
  }

  /** Keys that end before the call may are renewed for as long as this process is there. */
  private keepKeys() {
    const { callId, keyTtlMs, redis } = this.params;
    if (!keyTtlMs) return;
    this.renewal = setInterval(() => {
      const renewing = redis.multi();
      for (const key of Object.values(llmRelayKeys)) renewing.pexpire(key(callId), keyTtlMs);
      renewing
        .exec()
        .catch((error) => log('[%s] failed to renew the relay keys: %O', callId, error));
    }, keyTtlMs / 6);
    this.renewal.unref();
  }

  /** The gateway channel the executor listens on. */
  private get channel() {
    return this.params.channelOperationId ?? this.params.operationId;
  }

  /**
   * Hand the call to the user's clients. Resolves to how many the gateway
   * delivered it to when it can tell, else `undefined`.
   */
  private async dispatch(
    method: LlmRelayMethod,
    model: string,
    dispatchedAt: number,
  ): Promise<number | undefined> {
    const { params } = this;
    const data: LlmExecuteData = {
      assistantMessageId: params.assistantMessageId,
      attempt: params.attempt,
      callId: params.callId,
      deadlines: this.deadlines,
      leaseToken: signLlmRelayLease({
        callId: params.callId,
        exp: dispatchedAt + this.deadlines.totalMs + LLM_RELAY_KEY_GRACE_MS,
        userId: params.userId,
      }),
      // Absent for `chat`, so a client from before `method` existed still runs it.
      ...(method !== 'chat' && { method }),
      model,
      operationId: params.operationId,
      preferredClientId: params.preferredClientId,
      provider: params.provider,
      runtimeProvider: params.runtimeProvider,
      stepIndex: params.stepIndex,
    };

    const { streamManager } = params;
    const channel = this.channel;
    if (streamManager.sendLlmExecute) {
      const { delivered, routed } = await streamManager.sendLlmExecute(channel, data);
      log(
        '[%s] llm_execute dispatched (routed=%s, delivered=%s)',
        params.callId,
        routed,
        delivered,
      );
      // A broadcast fallback (`routed: false`) cannot tell who got it.
      return routed ? delivered : undefined;
    }

    await streamManager.publishStreamEvent(channel, {
      data,
      stepIndex: params.stepIndex,
      type: 'llm_execute',
    });
  }

  private createStream(
    reader: RelayBatchReader,
    payload: ChatStreamPayload,
    options: ChatMethodOptions,
  ): ReadableStream<string> {
    const chat = this.readChat(reader, () => payload, options);

    return new ReadableStream<string>({
      cancel: () => chat.cancel('superseded'),

      pull: async (controller) => {
        try {
          const { chunks, done } = await chat.next();
          for (const chunk of chunks)
            for (const line of toSseLines(chunk)) controller.enqueue(line);
          if (done) controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
  }

  /** What the device sends back, batch by batch, with the deadlines kept in between. */
  private readChat(
    reader: RelayBatchReader,
    payload: () => ChatStreamPayload,
    options: ChatMethodOptions,
  ): RelayedChat {
    const { callId, provider } = this.params;
    const signal = options.signal;
    const diagnostics = this.createDiagnostics(options);
    let output = '';
    let sawUsage = false;
    let settled = false;

    const settle = async (cancelReason?: LlmCancelData['reason']) => {
      if (settled) return;
      settled = true;
      if (cancelReason) await this.cancel(cancelReason);
      await this.cleanup(reader);
    };

    let brokenOff: unknown;

    const read = async (): Promise<RelayedOutput> => {
      if (brokenOff) throw brokenOff;
      // Reads past heartbeat batches, so an answer always has something to show.
      for (;;) {
        const next = await reader.next(signal);

        if (next.kind === 'aborted') {
          diagnostics.aborted = true;
          await settle('interrupted');
          throw createAbortError();
        }

        if (next.kind === 'timeout') {
          log('[%s] relay deadline missed: %s', callId, next.which);
          await settle('timeout');
          throw this.toDeadlineError(next.which);
        }

        const { chunks, final, providerAlive } = next.batch;
        if (providerAlive) options.onProviderEvent?.();
        for (const chunk of chunks) {
          diagnostics.eventCount += 1;
          diagnostics.eventCounts[chunk.type] = (diagnostics.eventCounts[chunk.type] ?? 0) + 1;
          diagnostics.firstEventAt ??= this.now();
          if (chunk.type === 'usage') sawUsage = true;
          if (
            (chunk.type === 'text' || chunk.type === 'reasoning') &&
            typeof chunk.data === 'string'
          )
            output += chunk.data;
        }

        if (!final) {
          if (chunks.length > 0) return { chunks, done: false };
          continue;
        }

        diagnostics.terminalEventReceived = true;
        switch (final.reason) {
          case 'done': {
            const usage = sawUsage ? undefined : await estimateUsage(payload(), output);
            if (usage) this.result.usageEstimated = true;
            await settle();
            return {
              chunks: usage ? [...chunks, { data: usage, type: 'usage' }] : chunks,
              done: true,
            };
          }
          case 'error': {
            // The device's provider failed: hand its normalized error to the
            // pipeline like any provider stream error, so the retry policy
            // classifies it by its own error type.
            const error = final.error ?? { message: 'The relayed LLM attempt failed' };
            await settle();
            return { chunks: [...chunks, { data: error, type: 'error' }], done: true };
          }
          default: {
            // The client ended the attempt without the server asking.
            await settle();
            if (signal?.aborted) {
              diagnostics.aborted = true;
              brokenOff = createAbortError();
            } else {
              brokenOff = createClientLlmExecutorLostError(provider, 'client_aborted');
            }
            // What came with it belongs to the answer. A stream drops what nobody
            // has read when it fails, so the error waits for the next read.
            if (chunks.length > 0) return { chunks, done: false };
            throw brokenOff;
          }
        }
      }
    };

    return {
      cancel: settle,
      next: async () => {
        try {
          return await read();
        } catch (error) {
          await settle('error');
          throw error;
        }
      },
    };
  }

  /**
   * Read a call whose device uploads a return value (`generateObject`,
   * `models`) and resolve to it. The device sends the value as JSON text split
   * into `result_part` chunks, so a large model list never exceeds the batch
   * cap. A provider failure on the device rejects with its normalized error,
   * like the provider SDK would have thrown it.
   */
  private async collectResult(reader: RelayBatchReader, signal?: AbortSignal): Promise<unknown> {
    const { provider } = this.params;
    let resultJson = '';
    let settled = false;
    const settle = async (cancelReason?: LlmCancelData['reason']) => {
      if (settled) return;
      settled = true;
      if (cancelReason) await this.cancel(cancelReason);
      await this.cleanup(reader);
    };

    try {
      for (;;) {
        const next = await reader.next(signal);
        if (next.kind === 'aborted') {
          await settle('interrupted');
          throw createAbortError();
        }
        if (next.kind === 'timeout') {
          await settle('timeout');
          throw this.toDeadlineError(next.which);
        }

        for (const chunk of next.batch.chunks) {
          if (chunk.type === 'result_part' && typeof chunk.data === 'string')
            resultJson += chunk.data;
        }

        const { final } = next.batch;
        if (!final) continue;

        await settle();
        if (final.reason === 'done') return resultJson ? JSON.parse(resultJson) : undefined;
        if (final.reason === 'error') {
          throw final.error ?? createClientLlmExecutorLostError(provider, 'client_aborted');
        }
        throw createClientLlmExecutorLostError(provider, 'client_aborted');
      }
    } catch (error) {
      await settle('error');
      throw error;
    }
  }

  private createProgressStream(
    reader: RelayBatchReader,
    signal?: AbortSignal,
  ): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    let settled = false;
    const settle = async (cancelReason?: LlmCancelData['reason']) => {
      if (settled) return;
      settled = true;
      if (cancelReason) await this.cancel(cancelReason);
      await this.cleanup(reader);
    };
    const errorLine = (error: unknown) => {
      const message =
        (error as { message?: unknown })?.message ??
        (error as { error?: { message?: unknown } })?.error?.message ??
        (error as { errorType?: unknown })?.errorType ??
        'The model download failed';
      return encoder.encode(`${JSON.stringify({ error: String(message), status: 'error' })}\n`);
    };

    return new ReadableStream<Uint8Array>({
      cancel: async () => {
        await settle('interrupted');
      },
      pull: async (controller) => {
        try {
          for (;;) {
            const next = await reader.next(signal);
            if (next.kind === 'aborted') {
              await settle('interrupted');
              return controller.error(createAbortError());
            }
            if (next.kind === 'timeout') {
              await settle('timeout');
              controller.enqueue(errorLine(this.toDeadlineError(next.which)));
              return controller.close();
            }

            const { batch } = next;
            for (const chunk of batch.chunks) {
              if (chunk.type === 'progress' && typeof chunk.data === 'string')
                controller.enqueue(encoder.encode(chunk.data));
            }

            if (!batch.final) {
              if (batch.chunks.length > 0) return;
              continue;
            }

            await settle();
            if (batch.final.reason !== 'done') {
              controller.enqueue(
                errorLine(
                  batch.final.error ??
                    createClientLlmExecutorLostError(this.params.provider, 'client_aborted'),
                ),
              );
            }
            return controller.close();
          }
        } catch (error) {
          await settle('error');
          controller.error(error);
        }
      },
    });
  }

  private toDeadlineError(which: RelayDeadline) {
    const { provider } = this.params;
    switch (which) {
      case 'claim': {
        return createClientLlmExecutorUnavailableError(provider, 'claim_timeout');
      }
      case 'first_chunk': {
        return createClientLlmTimeoutError(provider, 'first_chunk');
      }
      case 'total': {
        return createClientLlmTimeoutError(provider, 'total');
      }
      default: {
        return createClientLlmExecutorLostError(provider, which);
      }
    }
  }

  /**
   * Tell the executor to stop: the flag answers its next upload with
   * `cancel: true`, the event reaches it while it is between uploads.
   */
  private async cancel(reason: LlmCancelData['reason']) {
    const { callId, redis, stepIndex, streamManager } = this.params;
    const channel = this.channel;
    try {
      await redis.set(llmRelayKeys.cancel(callId), reason, 'PX', this.keyTtlMs);
      const data: LlmCancelData = { callId, reason };
      if (streamManager.sendLlmCancel) {
        await streamManager.sendLlmCancel(channel, { ...data, stepIndex });
      } else {
        await streamManager.publishStreamEvent(channel, {
          data,
          stepIndex,
          type: 'llm_cancel',
        });
      }
    } catch (error) {
      log('[%s] failed to cancel the relayed attempt: %O', callId, error);
    }
  }

  /** Close the call: late uploads find no open call and get `410`. */
  private async cleanup(reader?: RelayBatchReader) {
    const { callId, redis, streamManager } = this.params;
    const channel = this.channel;
    clearInterval(this.renewal);
    try {
      await redis
        .multi()
        .del(llmRelayKeys.open(callId), llmRelayKeys.payload(callId))
        .pexpire(llmRelayKeys.stream(callId), LLM_RELAY_KEY_GRACE_MS)
        .exec();
    } catch (error) {
      log('[%s] failed to clean up relay keys: %O', callId, error);
    }
    reader?.close();
    // Stop the gateway replaying the attempt to clients that subscribe later.
    // Best-effort and bounded by the attempt deadline anyway, so a stalled
    // gateway must not hold up settling the stream.
    void Promise.resolve(streamManager.closeLlmCall?.(channel, callId)).catch((error) =>
      log('[%s] failed to close the call on the gateway: %O', callId, error),
    );
  }

  private createDiagnostics(options: ChatMethodOptions): ProviderResponseDiagnostics {
    const diagnostics: ProviderResponseDiagnostics = {
      apiMode: 'llm_relay',
      droppedEventCount: 0,
      eventCount: 0,
      eventCounts: {},
      events: [],
      hasNonWhitespaceText: false,
      hasNonWhitespaceThinking: false,
      rawEvents: [],
      signatureChars: 0,
      terminalEventReceived: false,
      textChars: 0,
      thinkingChars: 0,
      toolInputChars: 0,
      toolUseCount: 0,
    };
    if (options.diagnostics) options.diagnostics.providerResponse = diagnostics;
    return diagnostics;
  }
}

/**
 * Usage for a client that reported none (U4f): some OpenAI-compatible local
 * servers ignore `stream_options.include_usage`. Rough token counts of the
 * request (messages and tool definitions, media parts at a fixed estimate rather
 * than their base64 URL text) and the streamed text; flagged as estimated on the
 * message.
 */
const estimateUsage = async (payload: ChatStreamPayload, output: string): Promise<ModelUsage> => {
  const inputTokens = estimateOpenAIChatInputTokens(payload.messages ?? [], {
    tools: payload.tools,
  }).totalTokens;
  const outputTokens = await encodeAsync(output);

  return {
    inputTextTokens: inputTokens,
    outputTextTokens: outputTokens,
    totalInputTokens: inputTokens,
    totalOutputTokens: outputTokens,
    totalTokens: inputTokens + outputTokens,
  };
};
