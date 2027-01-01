import type { ModelUsage } from '@lobechat/types';

import type { RouteAttemptFinished, RouteAttemptStart } from './routeAttempt';

type NonStreamOutcome = Extract<
  RouteAttemptFinished['outcome'],
  'cancelled' | 'completed' | 'failed'
>;

type UsageOptions = { onUsage?: (usage: ModelUsage, ...rest: any[]) => void | Promise<void> };

/**
 * Lets RouterRuntime see the usage a non-streaming method reports, while the caller's own
 * `onUsage` still runs unchanged. Providers only report usage when `onUsage` is set, so the
 * wrapper is installed even when the caller passed none.
 */
export const withRecordedUsage = <T extends UsageOptions>(
  options: T | undefined,
  recordUsage: ((usage: ModelUsage) => void) | undefined,
): T | undefined => {
  if (!recordUsage) return options;

  return {
    ...options,
    onUsage: (usage: ModelUsage, ...rest: any[]) => {
      recordUsage(usage);
      return options?.onUsage?.(usage, ...rest);
    },
  } as T;
};

/**
 * Terminal report for a routed method that returns one complete result instead of a stream
 * (generateObject, embeddings, images, speech, transcription, decisions). Chat attempts get theirs from
 * `observeChatAttempt`; without this, such attempts only had their call-return record, so their
 * usage and outcome never reached route metrics.
 */
export const createNonStreamAttemptReporter = (
  attempt: RouteAttemptStart,
  onFinished: (result: RouteAttemptFinished) => Promise<void>,
) => {
  let usage: ModelUsage | undefined;

  const report = async (result: RouteAttemptFinished) => {
    try {
      await onFinished(result);
    } catch (error) {
      // Observability failures must never retry a provider call or suppress its result.
      console.error('[RouterRuntime] Failed to report attempt completion:', error);
    }
  };

  return {
    finish: (outcome: NonStreamOutcome, completedAt: number, error?: unknown) => {
      void report({
        ...attempt,
        completedAt,
        diagnostics: {},
        durationMs: completedAt - attempt.startedAt,
        error,
        outcome,
        /**
         * No `speed`: a non-streaming response arrives whole, so it has no first-token time
         * separate from its total latency. Reporting the total as TTFT or generation time would
         * make these calls look slower to start than streamed traffic on the same model.
         */
        streaming: false,
        success: outcome === 'completed',
        usage,
      });
    },
    recordUsage: (next: ModelUsage) => {
      usage = { ...usage, ...next };
    },
  };
};
