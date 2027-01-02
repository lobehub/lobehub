import { turnLog, type TurnLogFields } from '@/server/utils/goAgentRuntimeLog';
import { recordTimings } from '@/server/utils/workTimings';

/** Most reads for one request take less, so a line stands for one that somebody waited for. */
export const slowReadMs = 300;
/** A turn is usually accepted in a fifth of this. */
export const slowAcceptMs = 1000;

/**
 * Runs `work` and logs what each part of it took when it was slow, also when it
 * failed. The line has names, numbers and milliseconds only.
 */
export const logWhenSlow = <T>(
  msg: string,
  slowMs: number,
  work: () => Promise<T>,
  fields?: (result?: T) => TurnLogFields,
): Promise<T> =>
  recordTimings(work, ({ ms, parts }, result) => {
    if (ms >= slowMs) turnLog.info(msg, { ...fields?.(result), ms, parts });
  });
