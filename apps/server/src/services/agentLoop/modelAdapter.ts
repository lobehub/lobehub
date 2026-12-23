import { create } from '@bufbuild/protobuf';
import { ModelEmptyError, type OnFinishData } from '@lobechat/model-runtime';
import {
  type LoopAttemptTiming,
  type ModelUsage,
  ModelUsageSchema,
  RequestTrigger,
} from '@lobechat/types';

import { loopAttemptMetadata } from '@/business/server/agent-run/loopAccounting';
import type { LobeChatDatabase } from '@/database/type';
import {
  type StreamModelRequest,
  type StreamModelResponse,
  StreamModelResponseSchema,
  TokenUsageSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { ToolCallSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { formatErrorForState } from '@/server/modules/AgentRuntime/formatErrorForState';
import {
  initModelRuntimeFromDB,
  resolveProviderResponseApiMode,
} from '@/server/modules/ModelRuntime';
import { hostPhase, observeAttemptTiming } from '@/server/utils/loopHostObservation';

import { ClientRelayUnavailable } from './admissionError';
import {
  type AttemptOutput,
  OutputParts,
  restoreReasoningItems,
  storedReasoning,
} from './attemptOutput';
import { finalizeAttempt } from './attempts';
import { finishTiming, noteOutput } from './attemptTiming';
import { notifyStep } from './hostHooks';
import { type AttemptBoundary, classifyFailure, evidenceFor } from './modelEvidence';
import {
  comparePrefix,
  evidencePrefix,
  expandPrefix,
  payloadFor,
  priorTools,
  rememberPrefix,
} from './modelInput';
import { NativePolicy } from './modelNative';
import { modelOutput, saveGeneratedImage } from './modelOutput';
import { modelTail, ModelTailTimeout } from './modelTail';
import { ToolChanges } from './modelToolChanges';
import { PlanChanged } from './sources';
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
type Attempt = AttemptBoundary & {
  usage?: ModelUsage;
  upstreamId?: string;
  completion?: OnFinishData;
  grounding?: unknown;
  fileIds?: string[];
  stored?: AttemptOutput;
  answerSalvagedFromReasoning?: boolean;
};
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
    | 'toolCalls'
    | 'metadataJson'
    | 'fileIds'
    | 'searchJson'
    | 'contextAccountingJson'
  >
>;

async function callModel(
  db: LobeChatDatabase,
  owner: Owner,
  input: StreamModelRequest,
  signal: AbortSignal,
  emit: (frame: Frame) => Promise<void>,
  boundary: Attempt,
  timing: LoopAttemptTiming,
) {
  const { userId, agentId, operationId, topicId } = owner;
  const { provider } = input;
  const { readProviderConfig, workspaceId } = owner;
  const [runtime, apiMode, payload] = await hostPhase('adapter.prepare', () =>
    Promise.all([
      initModelRuntimeFromDB(db, userId, provider, workspaceId, readProviderConfig, {
        ...(boundary.comparison?.fetch && { fetch: boundary.comparison.fetch }),
        maxRetries: 0,
      }),
      resolveProviderResponseApiMode(db, userId, provider, workspaceId, readProviderConfig),
      hostPhase('adapter.render', () => payloadFor(db, owner, input)),
    ]),
  );
  await restoreReasoningItems(db, operationId, input, payload);
  boundary.payload = payload;
  const changes = await ToolChanges.prepare(input, owner, payload, priorTools(input));
  const native = new NativePolicy(payload, changes);
  boundary.native = native;
  // With no explicit preference the SDK chooses per model. Keep that unknown
  // unless the provider diagnostics actually identify the outgoing protocol.
  boundary.protocol = apiMode;
  let provisional: OnFinishData['toolsCalling'];
  let completion: OnFinishData | undefined;
  let failed = false;
  let failure: unknown;
  let streamedText = false;
  let streamedReasoning = false;
  let thinking = '';
  const answerParts = new OutputParts();
  const thoughtParts = new OutputParts();
  const image = (parts: OutputParts, data: string, mimeType?: string) => {
    if (!data) return;
    timing.firstUsefulAtMs ??= Date.now();
    timing.lastUsefulAtMs = Date.now();
    boundary.output = true;
    parts.image(saveGeneratedImage(db, owner, data, mimeType));
  };
  const textDelta = async (text: string) => {
    if (!text) return;
    if (text.trim()) noteOutput(timing, 'text');
    streamedText = true;
    boundary.output = true;
    answerParts.text(text);
    await emit({ textDelta: text });
  };
  const thinkingDelta = async (reasoning: string) => {
    if (!reasoning) return;
    if (reasoning.trim()) noteOutput(timing, 'reasoning');
    thinking += reasoning;
    streamedReasoning = true;
    boundary.output = true;
    thoughtParts.text(reasoning);
    await emit({ reasoningDelta: reasoning });
  };
  // The provider can report usage before a failed trailer, or repeat only
  // part of it on completion. These are cumulative snapshots for one
  // reserved attempt. Billing and settlement stay in the runtime hooks.
  const noteUsage = (snapshot: ModelUsage) => {
    boundary.output = true;
    timing.usageAtMs ??= Date.now();
    const fields = Object.entries(ModelUsageSchema.parse(snapshot));
    boundary.usage = {
      ...boundary.usage,
      ...Object.fromEntries(fields.filter(([, value]) => value !== undefined)),
    };
  };
  signal.throwIfAborted();
  boundary.startedAt = Date.now();
  boundary.called = true;
  const tail = modelTail(signal);
  const response = runtime.chat(
    { ...payload, apiMode },
    {
      diagnostics: boundary.diagnostics,
      ...changes?.options,
      beforeProviderRequest: native.validate,
      callback: {
        onProviderAction: native.providerAction,
        onGrounding: async (value) => {
          boundary.grounding = value;
        },
        onBase64Image: async ({ image: value }) => {
          image(answerParts, value.data);
        },
        onContentPart: async (part) => {
          if (part.partType === 'image') image(answerParts, part.content, part.mimeType);
          else await textDelta(part.content);
        },
        onReasoningPart: async (part) => {
          if (part.partType === 'image') image(thoughtParts, part.content, part.mimeType);
          else await thinkingDelta(part.content);
        },
        onUsage: noteUsage,
        onFinishReason: () => {
          boundary.output = true;
          tail.start();
        },
        onCompletion: async (data) => {
          // The provider is finished. Do not time out billing or other
          // finalization hooks that run after this callback.
          tail.finish();
          completion = data;
          boundary.completion = data;
          boundary.upstreamId = data.routeAttempt?.requestId ?? boundary.upstreamId;
          if (data.usage) noteUsage(data.usage);
          if (data.toolsCalling?.length && !provisional?.length) noteOutput(timing, 'tool');
          if (data.error) {
            failed = true;
            failure = data.error;
          }
          if (data.text || data.reasoning?.content || data.toolsCalling?.length)
            boundary.output = true;
        },
        onToolsCalling: ({ toolsCalling }) => {
          if (!toolsCalling.length) return;
          noteOutput(timing, 'tool');
          boundary.output = true;
          if (toolsCalling.length >= (provisional?.length ?? 0)) provisional = toolsCalling;
        },
        onError: async (error: unknown) => {
          failure = error;
          failed = true;
        },
        onText: textDelta,
        onThinking: thinkingDelta,
      },
      metadata: {
        billingAgentId: owner.billingAgentId ?? agentId,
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
            iterationNo: input.iterationNo,
            userId,
            workspaceId: owner.workspaceId,
          })),
      },
      signal: tail.signal,
      user: userId,
    },
  );
  await tail.consume(response);
  timing.streamEndedAtMs = Date.now();
  signal.throwIfAborted();
  // A syntactically valid tool fragment is still provisional. Only the
  // completion can authorize the assembled parameters for this attempt.
  const calls = completion?.toolsCalling;
  if (answerParts.hasImages) boundary.fileIds = await answerParts.fileIds();
  await thoughtParts.fileIds();
  // Match the server runtime's terminal answer-in-thinking recovery. Never
  // promote a partial stream, a tool call, or a failed completion.
  const answer = completion?.reasoning?.content ?? thinking;
  if (
    completion &&
    (completion.finishReason === 'stop' || completion.finishReason === 'end_turn') &&
    !calls?.length &&
    !provisional?.length &&
    !failed &&
    !streamedText &&
    !completion.text?.trim() &&
    !boundary.fileIds?.length &&
    !thoughtParts.hasImages &&
    answer.trim()
  ) {
    boundary.answerSalvagedFromReasoning = true;
    completion = { ...completion, text: answer, reasoning: undefined };
  }
  native.observe(boundary.diagnostics, calls, provisional);
  if (
    native.failure ||
    failed ||
    !completion ||
    (!streamedText && !completion.text && !calls?.length && !boundary.fileIds?.length)
  ) {
    const evidence = evidenceFor(
      boundary,
      native.failure ??
        (failed
          ? classifyFailure(boundary, failure)
          : { errorClass: 'empty', disposition: 'unknown' }),
    );
    boundary.stored = {
      error: formatErrorForState(
        failed
          ? failure
          : new ModelEmptyError(undefined, {
              finishReason: completion?.finishReason,
              model: input.model,
              provider,
            }),
      ),
    };
    await emit({
      complete: true,
      errorMessage: 'Model request failed',
      finishReason: 'error',
      evidence,
    });
    return;
  }
  const reasoning = storedReasoning(thoughtParts, completion.reasoning);
  if (reasoning || answerParts.hasImages)
    boundary.stored = {
      ...(reasoning && { reasoning }),
      ...(answerParts.hasImages && { content: answerParts.serialize() }),
    };
  if (!streamedReasoning && completion.reasoning?.content) {
    noteOutput(timing, 'reasoning');
    await emit({ reasoningDelta: completion.reasoning.content });
  }
  if (!streamedText && completion.text) {
    noteOutput(timing, 'text');
    await emit({ textDelta: completion.text });
  }
  const evidence = evidenceFor(boundary);
  // Progress hooks are notifications. A failed delivery must not reclassify
  // a completed provider request or permit another billable attempt.
  const data = {
    agentId,
    userId,
    operationId,
    topicId,
    content: completion.text,
    reasoning: completion.reasoning?.content,
    shouldContinue: !!calls?.length,
    toolsCalling: calls,
    executionTimeMs: Date.now() - boundary.startedAt,
    totalTokens: boundary.usage?.totalTokens,
    stepCost: boundary.usage?.cost,
    stepType: 'call_llm',
    stepIndex: input.iterationNo,
    totalSteps: input.iterationNo,
  } satisfies Parameters<typeof notifyStep>[2];
  await hostPhase('adapter.notify', () => notifyStep(db, !!owner.hasHooks, data)).catch(() =>
    console.warn('[AgentLoop] Progress delivery failed', { operationId }),
  );
  await emit({
    complete: true,
    evidence,
    reasoningSignature: completion.reasoning?.signature,
    finishReason:
      calls?.length &&
      (!completion.finishReason ||
        ['tool_use', 'STOP', 'completed'].includes(completion.finishReason))
        ? 'tool_calls'
        : !calls?.length &&
            ['end_turn', 'STOP', 'completed'].includes(completion.finishReason ?? '')
          ? 'stop'
          : completion.finishReason || 'stop',
    toolCalls: calls?.map((call, index) =>
      create(ToolCallSchema, {
        name: call.function.name,
        argumentsJson: call.function.arguments,
        id: call.id,
        index,
        signature: call.thoughtSignature,
      }),
    ),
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
  const timing: LoopAttemptTiming = { adapterReceivedAtMs: Date.now() };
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
  let owner: Awaited<ReturnType<TurnStore['dispatch']>>;
  try {
    owner = await hostPhase('adapter.reserve', () => store.dispatch(input));
    timing.admittedAtMs = Date.now();
  } catch (error) {
    // The route can become client-only after admission. A planned worker
    // can distinguish this definitive refusal from a lost provider reply.
    // An older worker without evidence still needs the RPC failure.
    const relay = input.plan !== undefined && error instanceof ClientRelayUnavailable;
    if (!relay && !(error instanceof PlanChanged)) throw error;
    yield create(StreamModelResponseSchema, {
      attemptId: input.attemptId,
      complete: true,
      seq: 1n,
      finishReason: 'error',
      errorMessage: relay
        ? 'A server-side model is required.'
        : 'The authorized input plan changed.',
      evidence: {
        digest: input.planDigest,
        errorClass: relay ? 'client_relay_unavailable' : 'plan_changed',
        disposition: 'not_sent',
      },
    });
    return;
  }
  const bridge = new TransformStream<StreamModelResponse, StreamModelResponse>();
  const reader = bridge.readable.getReader();
  const writer = bridge.writable.getWriter();
  let seq = 0n;
  let finished = false;
  const finish = (status: 'unknown' | 'completed' | 'failed', frame?: Frame) => {
    const clocks = finishTiming(timing, boundary.diagnostics, boundary.startedAt);
    observeAttemptTiming(clocks);
    return hostPhase('adapter.finalize', () =>
      finalizeAttempt(
        db,
        input,
        status,
        frame?.usage ?? toUsage(boundary.usage),
        boundary.upstreamId ??
          frame?.evidence?.upstreamId ??
          boundary.diagnostics.providerResponse?.requestId,
        clocks,
        frame?.evidence?.disposition ?? 'unknown',
        boundary.stored,
      ),
    );
  };
  const emit = async (frame: Frame) => {
    if (frame.complete) {
      frame.usage = toUsage(boundary.usage);
      if (boundary.payload && boundary.startedAt) {
        Object.assign(
          frame,
          modelOutput(
            boundary.payload,
            finishTiming(timing, boundary.diagnostics, boundary.startedAt),
            boundary.startedAt,
            boundary,
            frame.finishReason,
          ),
        );
      }
      if (frame.evidence && boundary.upstreamId) frame.evidence.upstreamId = boundary.upstreamId;
    }
    if (frame.complete && owner.plan) {
      await finish(
        frame.evidence?.disposition === 'unknown'
          ? 'unknown'
          : frame.errorMessage
            ? 'failed'
            : 'completed',
        frame,
      );
      finished = true;
      if (!frame.errorMessage)
        rememberPrefix(
          input,
          owner,
          frame.evidence?.projectionCursor,
          boundary.comparison?.sample,
          boundary.native?.baseline(frame.toolCalls ?? []),
        );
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
  const boundary: Attempt = {
    comparison: comparePrefix(input, owner),
    base:
      input.acceptEvidenceDelta && owner.plan?.tracePolicy === 'full'
        ? input.evidenceBase
        : undefined,
    called: false,
    diagnostics: {},
    digest: input.planDigest,
    historyOmissions: owner.historyOmissions,
    output: false,
    prefix: evidencePrefix(input, owner),
    route: owner.plan?.route?.routeRef,
    trace: owner.plan?.tracePolicy === 'full',
  };
  const producer = callModel(db, owner, input, cancellation, emit, boundary, timing)
    .catch(async (error: unknown) => {
      if (finished) return;
      if (!cancellation.aborted) {
        boundary.stored = { error: formatErrorForState(error) };
        await emit({
          complete: true,
          errorMessage: 'Model request failed',
          finishReason: 'error',
          evidence: evidenceFor(
            boundary,
            error instanceof ModelTailTimeout
              ? { errorClass: 'model_tail_timeout', disposition: 'unknown' }
              : classifyFailure(boundary, error),
          ),
        });
      } else if (owner.plan) await finish('unknown');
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
