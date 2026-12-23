import { Code, ConnectError } from '@connectrpc/connect';
import { loopContextSchema } from '@lobechat/types';

import type { ContextEstimate, Route } from '@/server/modules/AgentLoop/proto/plan_pb';

function count(value: bigint) {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new ConnectError('Invalid context count', Code.OutOfRange);
  return Number(value);
}

/** `compactsAt` is the size at which this conversation is summarized. */
export function publicEstimate(estimate: ContextEstimate, route?: Route, compactsAt?: number) {
  const input = count(estimate.input),
    budget = count(estimate.budget);
  return loopContextSchema.parse({
    model: estimate.model,
    provider: estimate.provider,
    input,
    rawInput: input,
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
    // The host decides this, so the worker's own estimate of it does not count.
    compression: compactsAt !== undefined && input > compactsAt ? 'may_compress' : 'none',
    compressionThreshold: compactsAt,
    safetyMargin: route ? count(route.safetyMargin) : undefined,
    sections: estimate.sections.map(({ id, label, estimated, tokens }) => ({
      id,
      label,
      estimated,
      tokens: count(tokens),
    })),
  });
}
