import { Code, ConnectError } from '@connectrpc/connect';
import { loopContextSchema } from '@lobechat/types';

import type { ContextEstimate, Route } from '@/server/modules/AgentLoop/proto/plan_pb';

function count(value: bigint) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new ConnectError('Invalid context count', Code.OutOfRange);
  return Number(value);
}

export function publicEstimate(estimate: ContextEstimate, route?: Route) {
  const input = count(estimate.input),
    budget = count(estimate.budget);
  const receipt = estimate.manualCompaction;
  const manualCompaction = receipt?.messageCount
    ? {
        firstMessageId: receipt.firstMessageId,
        lastMessageId: receipt.lastMessageId,
        messageCount: receipt.messageCount,
        beforeTokens: count(receipt.beforeTokens),
        afterTokens: count(receipt.afterTokens),
      }
    : undefined;
  return loopContextSchema.parse({
    model: estimate.model,
    provider: estimate.provider,
    input,
    rawInput: manualCompaction?.beforeTokens ?? input,
    manualCompaction,
    budget,
    window: count(estimate.window),
    reserved: count(estimate.reserved),
    remaining: budget - input,
    overage: Math.max(0, input - budget),
    estimated: true,
    estimator: estimate.estimator,
    unknown: estimate.unknown,
    media: count(estimate.media),
    pendingActions: estimate.pendingActions,
    compression: estimate.compression,
    // The worker compares the effective budget with the configured threshold.
    // Keep the independent input limit and output reservation out of this difference.
    compressionThreshold: route
      ? Math.min(budget, count(route.compressionThreshold ?? estimate.budget))
      : undefined,
    safetyMargin: route ? count(route.safetyMargin) : undefined,
    sections: estimate.sections.map(({ id, label, estimated, tokens }) => ({
      id,
      label,
      estimated,
      tokens: count(tokens),
    })),
  });
}
