/**
 * A workflow step has to answer within 120 seconds: CloudFront gives up on the origin then, and QStash
 * delivers the step again while this one is still waiting. A longer QStash timeout would not help.
 * Without a limit here a provider that never answers holds the call for 300 seconds per SDK attempt.
 * The rest of the 120 seconds is for loading the topic and saving the result.
 */
const TOTAL_TIMEOUT_MS = 90_000;

/**
 * A hung request rarely means a hung provider: in production the next request was answered within
 * 30 seconds. The router does not try another request once its signal is aborted, so the first
 * request gets half of the time and a second one the rest.
 */
const FIRST_TIMEOUT_MS = 45_000;

/**
 * Run a model call under the time limit, once more if the first request got no answer. Any other
 * error is thrown at once.
 *
 * @param deadline - ends the whole call; aborted when the failure is the time limit
 */
export const callWithinTimeLimit = async <T>(
  call: (signal: AbortSignal) => Promise<T>,
  deadline: AbortSignal,
): Promise<T> => {
  const first = AbortSignal.timeout(FIRST_TIMEOUT_MS);
  try {
    return await call(first);
  } catch (error) {
    if (!first.aborted || deadline.aborted) throw error;
    return call(deadline);
  }
};

export const createDeadline = () => AbortSignal.timeout(TOTAL_TIMEOUT_MS);
