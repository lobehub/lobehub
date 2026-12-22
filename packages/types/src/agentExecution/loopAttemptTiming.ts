import { z } from 'zod';

import type { LoopBrowserTiming } from './loopBrowserTiming';

// UTC milliseconds from the adapter clock. Each provider reports a different
// subset. Missing native observations never inherit local fallback times.
const instant = z.number().int().positive().optional();
export const loopAttemptTimingSchema = z.object({
  adapterReceivedAtMs: instant,
  admittedAtMs: instant,
  runtimeCalledAtMs: instant,
  providerSentAtMs: instant,
  providerResponseAtMs: instant,
  providerFirstEventAtMs: instant,
  providerFirstOutputAtMs: instant,
  providerCompletedAtMs: instant,
  firstUsefulAtMs: instant,
  firstTextAtMs: instant,
  lastUsefulAtMs: instant,
  usageAtMs: instant,
  streamEndedAtMs: instant,
  evidenceReadyAtMs: instant,
});
export type LoopAttemptTiming = z.infer<typeof loopAttemptTimingSchema>;

export interface LoopOperationTiming {
  acceptedAtMs?: number;
  attempts: {
    attemptId: string;
    completedAtMs?: number;
    epoch: number;
    model: string;
    provider: string;
    reservedAtMs: number;
    iterationNo: number;
    status: string;
    timing?: LoopAttemptTiming;
  }[];
  browser?: LoopBrowserTiming;
  claimedAtMs?: number;
  completedAtMs?: number;
  engine: 'go-v1' | 'legacy';
  legacyStartedAtMs?: number;
  nextOffset?: number;
  operationId: string;
  status: string;
  waitMs?: number;
  workerStartedAtMs?: number;
}
