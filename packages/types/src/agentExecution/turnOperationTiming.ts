import { z } from 'zod';

import type { LoopBrowserTiming } from './loopBrowserTiming';

// UTC milliseconds from the clock of the worker. What a provider does not report
// is missing, and never inherits another time.
const instant = z.number().int().positive().optional();
export const loopLlmCallTimingSchema = z.object({
  providerCompletedAtMs: instant,
  providerFirstEventAtMs: instant,
  providerSentAtMs: instant,
});
export type LoopLlmCallTiming = z.infer<typeof loopLlmCallTimingSchema>;

export interface LoopOperationTiming {
  acceptedAtMs?: number;
  browser?: LoopBrowserTiming;
  completedAtMs?: number;
  engine: 'go-v1' | 'legacy';
  legacyStartedAtMs?: number;
  /** Every request to a model, including retries and summaries. */
  llmCalls: {
    completedAtMs?: number;
    epoch: number;
    iterationNo: number;
    llmCallId: string;
    model: string;
    provider: string;
    reservedAtMs: number;
    status: string;
    timing?: LoopLlmCallTiming;
  }[];
  nextOffset?: number;
  operationId: string;
  status: string;
  /** How long the turn waited for its user. */
  waitMs?: number;
}
