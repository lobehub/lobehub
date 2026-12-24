import { Code, ConnectError, createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { SignalResponse } from '@/server/modules/AgentLoop/proto/signal_pb';
import { TurnService } from '@/server/modules/AgentLoop/proto/turn_pb';

/**
 * LobeHub Server -> Go. Go holds a call up to five seconds while the turn it is
 * about commits its end, so the deadline has to be longer.
 */
export const turnClient = (deployment: LoopDeployment) =>
  createClient(
    TurnService,
    createConnectTransport({
      baseUrl: deployment.LOOP_WORKER_URL,
      defaultTimeoutMs: 15_000,
      httpVersion: '1.1',
      interceptors: [
        (next) => (request) => {
          request.header.set('Authorization', `Bearer ${deployment.LOOP_SERVICE_TOKEN}`);
          return next(request);
        },
      ],
      readMaxBytes: 64 * 1024 * 1024,
      useBinaryFormat: true,
    }),
  );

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
