import { Code, ConnectError } from '@connectrpc/connect';

import {
  type GoAgentRuntimeDeployment,
  readGoAgentRuntimeDeployment,
} from '@/server/modules/GoAgentRuntime/configuration';

import { isUncertain, turnClient } from './client';

/** Somebody waits for the answer, and one that has a turn to look up gives it at once. */
const answerWithinMs = 3000;
const retryAfterMs = 200;

const silent = new Set([Code.DeadlineExceeded, Code.Unavailable]);

/**
 * Whether the Go engine answers at all, whatever it says about the turn. It decides whether a turn
 * may be ended without it, so one lost packet must not be enough.
 */
export async function isGoReachable(
  turnId: string,
  deployment: GoAgentRuntimeDeployment | undefined = readGoAgentRuntimeDeployment(),
): Promise<boolean> {
  if (!deployment) return false;
  const client = turnClient(deployment);
  for (const isLast of [false, true])
    try {
      await client.getView({ turnId, visibility: 'owner' }, { timeoutMs: answerWithinMs });
      return true;
    } catch (error) {
      if (!silent.has(ConnectError.from(error).code)) return true;
      if (!isLast)
        await new Promise((resolve) => {
          setTimeout(resolve, retryAfterMs);
        });
    }
  return false;
}

/** Go holds a call for up to five seconds. After that somebody asks whether it is there at all. */
const patienceMs = 6000;

/**
 * Tells a turn something its user must not have to wait for. False when the Go engine cannot be
 * reached, and the turn may be ended without it. Any other failure is thrown.
 */
export async function wasHeard(turnId: string, tell: () => Promise<unknown>): Promise<boolean> {
  const telling = tell();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isDone = await Promise.race([
    telling.then(
      () => true,
      (error) => {
        if (!isUncertain(error)) throw error;
        return false;
      },
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), patienceMs);
    }),
  ]).finally(() => clearTimeout(timer));
  if (isDone) return true;
  if (!(await isGoReachable(turnId))) return false;
  await telling;
  return true;
}
