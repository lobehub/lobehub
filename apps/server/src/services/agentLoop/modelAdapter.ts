import { create } from '@bufbuild/protobuf';
import {
  type ChatStreamPayload,
  consumeStreamUntilDone,
  type OnFinishData,
} from '@lobechat/model-runtime';
import { type ModelUsage, ModelUsageSchema, RequestTrigger } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import {
  type StreamModelRequest,
  type StreamModelResponse,
  StreamModelResponseSchema,
  TokenUsageSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import {
  initModelRuntimeFromDB,
  resolveProviderResponseApiMode,
} from '@/server/modules/ModelRuntime';

import { deploymentOptions } from './modelDeployment';
import type { TurnStore } from './turnStore';

function counter(value?: number) {
  return value !== undefined && value >= 0 && Number.isSafeInteger(value)
    ? BigInt(value)
    : undefined;
}

function toUsage(usage?: ModelUsage) {
  if (!usage) return;
  return create(TokenUsageSchema, {
    inputTokens: counter(usage.totalInputTokens),
    outputTokens: counter(usage.totalOutputTokens),
    totalTokens: counter(usage.totalTokens),
    // Strip all fields other than known numeric counters. In particular, the
    // provider diagnostics and full completion never go on the worker stream.
    usageJson: JSON.stringify(ModelUsageSchema.parse(usage)),
  });
}

type Owner = Awaited<ReturnType<TurnStore['dispatch']>>;
type Frame = Partial<
  Pick<
    StreamModelResponse,
    'textDelta' | 'reasoningDelta' | 'complete' | 'errorMessage' | 'finishReason' | 'usage'
  >
>;

async function callModel(
  db: LobeChatDatabase,
  owner: Owner,
  input: StreamModelRequest,
  signal: AbortSignal,
  emit: (frame: Frame) => Promise<void>,
) {
  const { userId, agentId, operationId, topicId } = owner;
  const { provider, model } = input;
  const [runtime, apiMode] = await Promise.all([
    initModelRuntimeFromDB(db, userId, provider),
    resolveProviderResponseApiMode(db, userId, provider),
  ]);
  const messages: ChatStreamPayload['messages'] = [];
  if (input.systemRole) messages.push({ content: input.systemRole, role: 'system' });
  for (const { content, role } of input.messages) {
    if (role !== 'user' && role !== 'assistant') throw new Error('Unsupported message role');
    messages.push({ content, role });
  }

  let completion: OnFinishData | undefined;
  let failed = false;
  let streamedText = false;
  let streamedReasoning = false;
  signal.throwIfAborted();
  const response = await runtime.chat(
    {
      apiMode,
      messages,
      model,
      stream: true,
      ...deploymentOptions(provider, owner.modelDeployment),
    },
    {
      callback: {
        onCompletion: async (data) => {
          completion = data;
          if (data.error || data.toolsCalling?.length) failed = true;
        },
        onError: async () => {
          failed = true;
        },
        onText: async (text) => {
          if (!text) return;
          streamedText = true;
          await emit({ textDelta: text });
        },
        onThinking: async (reasoning) => {
          if (!reasoning) return;
          streamedReasoning = true;
          await emit({ reasoningDelta: reasoning });
        },
      },
      metadata: { billingAgentId: agentId, operationId, topicId, trigger: RequestTrigger.Chat },
      signal,
      user: userId,
    },
  );
  await consumeStreamUntilDone(response);
  signal.throwIfAborted();
  if (failed || !completion || (!streamedText && !completion.text)) {
    await emit({
      complete: true,
      errorMessage: 'Model request failed',
      finishReason: 'error',
      usage: toUsage(completion?.usage),
    });
    return;
  }
  if (!streamedReasoning && completion.reasoning?.content)
    await emit({ reasoningDelta: completion.reasoning.content });
  if (!streamedText) await emit({ textDelta: completion.text });
  await emit({
    complete: true,
    finishReason: completion.finishReason || 'stop',
    usage: toUsage(completion.usage),
  });
}

/**
 * Preserve backpressure from the worker through to the provider. Cancelling
 * the Connect stream aborts the provider even when it has not emitted text.
 */
export async function* streamModel(
  db: LobeChatDatabase,
  store: TurnStore,
  input: StreamModelRequest,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const owner = await store.dispatch(input);
  const bridge = new TransformStream<StreamModelResponse, StreamModelResponse>();
  const reader = bridge.readable.getReader();
  const writer = bridge.writable.getWriter();
  let seq = 0n;
  const emit = (frame: Frame) =>
    writer.write(
      create(StreamModelResponseSchema, {
        ...frame,
        attemptId: input.attemptId,
        seq: ++seq,
      }),
    );
  const controller = new AbortController();
  const cancellation = AbortSignal.any([controller.signal, signal]);
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  cancellation.addEventListener('abort', cancel, { once: true });
  const producer = callModel(db, owner, input, cancellation, emit)
    .catch(async () => {
      if (!cancellation.aborted)
        await emit({ complete: true, errorMessage: 'Model request failed', finishReason: 'error' });
    })
    .finally(() => writer.close())
    .catch(() => {
      /* Cancelled by the consumer. */
    });
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      yield item.value;
    }
  } finally {
    controller.abort();
    cancellation.removeEventListener('abort', cancel);
    await producer;
  }
}
