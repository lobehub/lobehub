import { z } from 'zod';

import type { TurnBrowserTiming } from './turnBrowserTiming';

// UTC milliseconds from the clock of the worker. What a provider does not report
// is missing, and never inherits another time.
const instant = z.number().int().positive().optional();
export const turnLlmCallTimingSchema = z.object({
  providerCompletedAtMs: instant,
  providerFirstEventAtMs: instant,
  providerSentAtMs: instant,
});
export type TurnLlmCallTiming = z.infer<typeof turnLlmCallTimingSchema>;

export interface TurnOperationTiming {
  acceptedAtMs?: number;
  browser?: TurnBrowserTiming;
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
    timing?: TurnLlmCallTiming;
  }[];
  nextOffset?: number;
  operationId: string;
  status: string;
  /** How long the turn waited for its user. */
  waitMs?: number;
}
