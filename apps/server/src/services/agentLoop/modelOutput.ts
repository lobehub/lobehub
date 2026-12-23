import { create } from '@bufbuild/protobuf';
import { buildMessageMetadata } from '@lobechat/agent-runtime';
import { tryCountRequestPayloadTokens } from '@lobechat/context-engine';
import {
  cacheTTLToSeconds,
  type ChatStreamPayload,
  type OnFinishData,
  resolveImplicitCacheTTLSeconds,
} from '@lobechat/model-runtime';
import {
  GroundingSearchSchema,
  type LoopAttemptTiming,
  type ModelPerformance,
  type ModelUsage,
  ModelUsageSchema,
} from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import { fileEnv } from '@/envs/file';
import { TokenUsageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { ServerBlobStore } from '@/server/modules/AgentRuntime/adapters/ServerBlobStore';
import { nanoid } from '@/utils/uuid';

type ExternalOutput = {
  answerSalvagedFromReasoning?: boolean;
  completion?: OnFinishData;
  fileIds?: string[];
  grounding?: unknown;
  usage?: ModelUsage;
};

/** Stream callbacks measure effective chunks only. A late usage trailer is
 * neither the first nor last output. Do not divide a whole generation by a
 * partial interval when the first block's cumulative count is unknown. */
export function modelPerformance(
  timing: LoopAttemptTiming,
  startedAt: number,
  speed?: ModelPerformance,
): ModelPerformance | undefined {
  const first = timing.providerFirstOutputAtMs ?? timing.firstUsefulAtMs;
  const last = timing.lastUsefulAtMs;
  const sent = timing.providerSentAtMs ?? startedAt;
  const finite = (value?: number) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const result: ModelPerformance = {};
  const ttft = first !== undefined && first >= sent ? first - sent : speed?.ttft;
  const duration =
    first !== undefined && last !== undefined && last > first ? last - first : speed?.duration;
  const latency = last !== undefined && last >= sent ? last - sent : speed?.latency;
  if (finite(ttft)) result.ttft = ttft;
  if (finite(duration)) result.duration = duration;
  if (finite(latency)) result.latency = latency;
  if (finite(speed?.tps) && duration && speed?.duration === duration) result.tps = speed.tps;
  return Object.keys(result).length ? result : undefined;
}

function counter(value?: number) {
  return value !== undefined && value >= 0 && Number.isSafeInteger(value)
    ? BigInt(value)
    : undefined;
}

export function toUsage(usage?: ModelUsage) {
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

export function modelOutput(
  payload: ChatStreamPayload,
  timing: LoopAttemptTiming,
  startedAt: number,
  output: ExternalOutput,
  finishReason?: string,
) {
  const { completion, fileIds, usage, answerSalvagedFromReasoning } = output;
  const ttlSeconds =
    cacheTTLToSeconds(completion?.pricingOptions?.lookupParams?.ttl) ??
    (usage?.inputCachedTokens ? resolveImplicitCacheTTLSeconds(payload.model) : undefined);
  const metadata = buildMessageMetadata({
    currentStepUsage: usage,
    currentStepSpeed: modelPerformance(timing, startedAt, completion?.speed),
    finishType: completion?.finishReason || finishReason,
    hasContentImages: !!fileIds?.length,
    promptCache: ttlSeconds ? { requestStartedAt: startedAt, ttlSeconds } : undefined,
    interruptedMidStream:
      completion?.finishReason === 'abort' ||
      finishReason === 'abort' ||
      (finishReason === 'error' && timing.firstUsefulAtMs !== undefined),
    answerSalvagedFromReasoning,
  });
  const search = GroundingSearchSchema.safeParse(output.grounding ?? completion?.grounding);
  const accounting = tryCountRequestPayloadTokens({
    messages: payload.messages,
    tools: payload.tools,
  });
  return {
    ...(metadata && { metadataJson: JSON.stringify(metadata) }),
    ...(search.success && { searchJson: JSON.stringify(search.data) }),
    ...(accounting && { contextAccountingJson: JSON.stringify(accounting) }),
    ...(fileIds?.length && { fileIds }),
  };
}

/** The file relation is durable. Neither the data URI nor a signed download
 * URL is an execution fact that may be persisted in Redis or provider logs. */
export async function saveGeneratedImage(
  db: LobeChatDatabase,
  owner: { userId: string; workspaceId?: string },
  data: string,
  mimeType?: string,
) {
  const mime = mimeType ?? /^data:([^;]+);/.exec(data)?.[1] ?? 'image/png';
  if (!/^image\/(?:png|jpeg|jpg|webp|gif|avif)$/i.test(mime))
    throw new Error('Unsupported generated image');
  const pathname =
    fileEnv.NEXT_PUBLIC_S3_FILE_PATH +
    '/generations/' +
    new Date().toISOString().slice(0, 10) +
    '/' +
    nanoid() +
    '.' +
    mime.split('/')[1];
  const { fileId } = await new ServerBlobStore(db, owner.userId, owner.workspaceId).persistBase64(
    data,
    pathname,
  );
  return fileId;
}
