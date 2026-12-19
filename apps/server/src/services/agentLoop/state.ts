import { createHash } from 'node:crypto';

import type { AgentTurnHead } from '@lobechat/types';
import { z } from 'zod';

/**
 * The operation is also the durable inbox and outbox for a single-model turn.
 * Keep these fields small. Messages, reasoning and usage have their own
 * canonical columns. The provider key never leaves the model adapter.
 */
const stateSchema = z.object({
  assistantMessageId: z.string(),
  attemptId: z.string().optional(),
  claimId: z.string().optional(),
  commandDigest: z.string(),
  commitDigest: z.string().optional(),
  commitId: z.string().optional(),
  deploymentId: z.string(),
  finishReason: z.string().optional(),
  historyCount: z.number().optional(),
  inputDigest: z.string().optional(),
  modelDeployment: z.string().optional(),
  needsReconciliation: z.boolean().optional(),
  pending: z.boolean(),
  phase: z.enum(['queued', 'claimed', 'dispatched', 'committed']),
  retryAfterMs: z.number().optional(),
  stopRequested: z.boolean().optional(),
  systemRole: z.string().optional(),
  workerId: z.string().optional(),
});

export type LoopState = z.infer<typeof stateSchema>;

export function loopState(row: Pick<AgentTurnHead, 'metadata'>, deploymentId: string) {
  const state = stateSchema.safeParse(row.metadata?.loop);
  return state.success && state.data.deploymentId === deploymentId ? state.data : undefined;
}

export const sha256 = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex');

export const attemptIdFor = (claimId: string) => 'attempt-' + claimId;
export const finalEventId = (turnId: string) => turnId + ':2';
