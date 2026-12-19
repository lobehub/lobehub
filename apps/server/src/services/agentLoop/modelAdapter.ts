import { create } from '@bufbuild/protobuf';
import { consumeStreamUntilDone, type OnFinishData } from '@lobechat/model-runtime';
import { type ModelUsage, ModelUsageSchema, RequestTrigger } from '@lobechat/types';

import { loopAttemptMetadata } from '@/business/server/agent-run/loopAccounting';
import type { LobeChatDatabase } from '@/database/type';
import {
  type StreamModelRequest,
  type StreamModelResponse,
  StreamModelResponseSchema,
  TokenUsageSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { RequestEvidenceSchema, ToolCallSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import {
  initModelRuntimeFromDB,
  resolveProviderResponseApiMode,
} from '@/server/modules/ModelRuntime';

import { finalizeAttempt } from './attempts';
import { expandPrefix, payloadFor, rememberPrefix } from './modelInput';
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
    cacheRead: counter(usage.inputCachedTokens),
    cacheWrite: counter(usage.inputWriteCacheTokens),
    reasoningTokens: counter(usage.outputReasoningTokens),
    costMicros: usage.cost === undefined ? undefined : counter(Math.round(usage.cost * 1e6)),
    source: 'provider',
    evidenceVersion: 1n,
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
    | 'textDelta'
    | 'reasoningDelta'
    | 'complete'
    | 'errorMessage'
    | 'finishReason'
    | 'usage'
    | 'evidence'
    | 'reasoningSignature'
    | 'responseId'
    | 'toolCalls'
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
  const { provider } = input;
  const scope: [] | [string] = owner.workspaceId ? [owner.workspaceId] : [];
  const [runtime, apiMode, payload] = await Promise.all([
    initModelRuntimeFromDB(db, userId, provider, ...scope),
    resolveProviderResponseApiMode(db, userId, provider, ...scope),
    payloadFor(db, owner, input),
  ]);
  // Do not copy signed attachment URLs or provider-specific credentials into trace evidence.
  const requestJson =
    owner.plan?.tracePolicy === 'full'
      ? JSON.stringify({
          ...payload,
          messages: payload.messages.map((item) => ({
            ...item,
            content:
              typeof item.content === 'string'
                ? item.content
                : item.content.map((part) =>
                    part.type === 'text' ? part : { type: part.type, ref: 'attachment' },
                  ),
          })),
        })
      : '';
  const evidence = create(RequestEvidenceSchema, {
    digest: input.planDigest,
    dispatchedAtMs: BigInt(Date.now()),
    disposition: 'sent',
    encodedBytes: BigInt(Buffer.byteLength(JSON.stringify(payload))),
    protocol: apiMode || 'chatCompletion',
    mappingJson: JSON.stringify({
      route: owner.plan?.route?.routeRef,
      roles: payload.messages.map((item) => item.role),
    }),
    requestJson,
  });
  let calls: OnFinishData['toolsCalling'];
  let completion: OnFinishData | undefined;
  let failed = false;
  let streamedText = false;
  let streamedReasoning = false;
  signal.throwIfAborted();
  const response = await runtime.chat(
    { ...payload, apiMode },
    {
      callback: {
        onCompletion: async (data) => {
          completion = data;
          if (data.error) failed = true;
          if (data.toolsCalling?.length) calls = data.toolsCalling;
        },
        onToolsCalling: ({ toolsCalling }) => {
          calls = toolsCalling;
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
      metadata: {
        billingAgentId: agentId,
        operationId,
        topicId,
        trigger: owner.trigger ?? RequestTrigger.Chat,
        ...(owner.agentShare && { agentShare: owner.agentShare }),
        ...(owner.plan &&
          loopAttemptMetadata({
            attemptId: input.attemptId,
            causeId: owner.plan.causeId,
            deploymentId: owner.deploymentId,
            epoch: Number(input.epoch),
            evidenceVersion: 1,
            operationId,
            requestKey: input.requestKey,
            runNo: input.runNo,
            userId,
            workspaceId: owner.workspaceId,
          })),
      },
      signal,
      user: userId,
    },
  );
  await consumeStreamUntilDone(response);
  signal.throwIfAborted();
  if (failed || !completion || (!streamedText && !completion.text && !calls?.length)) {
    evidence.errorClass = failed ? 'provider_error' : 'empty';
    await emit({
      complete: true,
      errorMessage: 'Model request failed',
      finishReason: 'error',
      usage: toUsage(completion?.usage),
      evidence,
    });
    return;
  }
  if (!streamedReasoning && completion.reasoning?.content)
    await emit({ reasoningDelta: completion.reasoning.content });
  if (!streamedText && completion.text) await emit({ textDelta: completion.text });
  evidence.upstreamId = completion.routeAttempt?.requestId ?? '';
  await emit({
    complete: true,
    evidence,
    responseId: evidence.upstreamId,
    reasoningSignature: completion.reasoning?.signature,
    finishReason: completion.finishReason || (calls?.length ? 'tool_calls' : 'stop'),
    toolCalls: calls?.map((call, index) =>
      create(ToolCallSchema, {
        name: call.function.name,
        argumentsJson: call.function.arguments,
        id: call.id,
        index,
        signature: call.thoughtSignature,
      }),
    ),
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
  const expanded = expandPrefix(input);
  if (!expanded) {
    yield create(StreamModelResponseSchema, {
      attemptId: input.attemptId,
      complete: true,
      seq: 1n,
      evidence: { digest: input.planDigest, errorClass: 'cache_miss', disposition: 'not_sent' },
    });
    return;
  }
  input = expanded;
  const owner = await store.dispatch(input);
  const bridge = new TransformStream<StreamModelResponse, StreamModelResponse>();
  const reader = bridge.readable.getReader();
  const writer = bridge.writable.getWriter();
  let seq = 0n;
  let finished = false;
  const emit = async (frame: Frame) => {
    if (frame.complete && owner.plan) {
      await finalizeAttempt(
        db,
        input,
        frame.evidence?.disposition === 'unknown'
          ? 'unknown'
          : frame.errorMessage
            ? 'failed'
            : 'completed',
        frame.usage,
        frame.evidence?.upstreamId,
      );
      finished = true;
      if (!frame.errorMessage) rememberPrefix(input);
    }
    await writer.write(
      create(StreamModelResponseSchema, { ...frame, attemptId: input.attemptId, seq: ++seq }),
    );
  };
  const controller = new AbortController();
  const cancellation = AbortSignal.any([controller.signal, signal]);
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  cancellation.addEventListener('abort', cancel, { once: true });
  const producer = callModel(db, owner, input, cancellation, emit)
    .catch(async () => {
      if (finished) return;
      if (!cancellation.aborted)
        await emit({
          complete: true,
          errorMessage: 'Model request failed',
          finishReason: 'error',
          evidence: create(RequestEvidenceSchema, {
            digest: input.planDigest,
            disposition: 'unknown',
            errorClass: 'provider_error',
          }),
        });
      else if (owner.plan) await finalizeAttempt(db, input, 'unknown');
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
