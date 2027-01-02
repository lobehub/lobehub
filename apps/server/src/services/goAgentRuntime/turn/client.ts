import { Code, ConnectError } from '@connectrpc/connect';
import type { SignalResponse } from '@lobechat/proto/agent-runtime/signal';
import { TurnService } from '@lobechat/proto/agent-runtime/turn';
import { createGoClient, type Interceptor } from '@lobechat/proto/client';

import { internalTls } from '@/libs/internalTls';
import type { GoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { hostCall } from '@/server/utils/agentRuntimeHostObservation';

/**
 * The text of an error may name an internal address or quote what was sent, and
 * some callers show it to a user. Only the code goes on, with the failure of the
 * network as the cause, whose code the logs name.
 */
const conceal: Interceptor = (next) => async (request) => {
  try {
    return await next(request);
  } catch (error) {
    const { cause, code } = ConnectError.from(error);
    const known = new ConnectError('The execution service did not take the request', code);
    known.cause = cause;
    throw known;
  }
};

/**
 * LobeHub Server -> Go. Go holds a call up to five seconds while the turn it is
 * about commits its end, so the deadline has to be longer.
 */
export const turnClient = (deployment: GoAgentRuntimeDeployment) =>
  createGoClient(TurnService, {
    baseUrl: deployment.AGENT_RUNTIME_WORKER_URL,
    interceptors: [conceal],
    onCall: (method, ms, error) =>
      hostCall(method, ms, error === undefined ? 'ok' : Code[ConnectError.from(error).code]),
    timeoutMs: 15_000,
    tls: internalTls(),
    token: deployment.AGENT_RUNTIME_SERVICE_TOKEN,
  });

const passing = new Set([
  Code.Aborted,
  Code.DeadlineExceeded,
  Code.ResourceExhausted,
  Code.Unavailable,
]);

/** Go may or may not have done what it was asked. */
export const isUncertain = (error: unknown) => passing.has(ConnectError.from(error).code);

const pausesMs = [200, 1000];

/**
 * Repeats a call Go recognizes by its ID, for as long as a user may wait.
 * Resolves to undefined when Go has no record of the turn.
 */
export async function insist<T>(call: () => Promise<T>): Promise<T | undefined> {
  for (const pause of [...pausesMs, undefined])
    try {
      return await call();
    } catch (error) {
      if (ConnectError.from(error).code === Code.NotFound) return;
      if (pause === undefined || !isUncertain(error)) throw error;
      await new Promise((resolve) => {
        setTimeout(resolve, pause);
      });
    }
}

/** Why a signal with the status `CONFLICT` was refused. */
export const conflictOf = ({ currentJson }: Pick<SignalResponse, 'currentJson'>) =>
  (JSON.parse(currentJson || '{}') as { conflict?: string }).conflict;
