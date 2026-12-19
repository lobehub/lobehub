import { randomUUID } from 'node:crypto';

import type { LoopCommandInput, LoopViewSnapshot } from '@lobechat/types';
import { loopCommandResultSchema, loopViewSnapshotSchema } from '@lobechat/types';

import type { TrpcClient } from './client';
import { resolveAgentStreamAuthInfo } from './http';

const REQUEST_TIMEOUT_MS = 10_000;

/** Older servers can reject optional keys before dispatch. Only repeat a
 * schema rejection, stripping the exact extensions named by the server.
 * A transport error or a runtime refusal must never switch engines. */
export async function startCliTurn(client: TrpcClient, input: Record<string, unknown>) {
  const request: Record<string, unknown> = {
    ...input,
    clientCapabilities: ['go-v1'],
    commandId: randomUUID(),
  };
  try {
    return await client.aiAgent.execAgent.mutate(request as any);
  } catch (error) {
    const { data, message } = (error ?? {}) as { data?: { code?: string }; message?: unknown };
    if (
      data?.code !== 'BAD_REQUEST' ||
      typeof message !== 'string' ||
      !message.includes('unrecognized_keys')
    )
      throw error;
    const rejected = ['streamFeatures', 'clientCapabilities', 'commandId'].filter(
      (key) => key in request && message.includes(key),
    );
    if (!rejected.length) throw error;
    const compatible = { ...request };
    for (const key of rejected) delete compatible[key];
    return await client.aiAgent.execAgent.mutate(compatible as any);
  }
}

async function request(
  path: string,
  options: { body?: LoopCommandInput; signal?: AbortSignal } = {},
) {
  const auth = await resolveAgentStreamAuthInfo();
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return fetch(`${auth.serverUrl}/api/loop/v1/${path}`, {
    body: options.body && JSON.stringify(options.body),
    headers: { ...auth.headers, ...(options.body && { 'Content-Type': 'application/json' }) },
    method: options.body ? 'POST' : 'GET',
    redirect: 'error',
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  });
}

export async function readLoopView(
  operationId: string,
  signal?: AbortSignal,
): Promise<LoopViewSnapshot> {
  const response = await request(`views/${encodeURIComponent(operationId)}`, { signal });
  if (!response.ok)
    throw new Error(`Could not read turn ${operationId} (HTTP ${response.status}).`);
  const view = loopViewSnapshotSchema.parse(await response.json());
  if (view.operationId !== operationId) throw new Error('Unexpected operation in turn snapshot.');
  return view;
}

/** Only an explicit conflict permits another delivery attempt. A lost
 * response may already have queued the message on this turn. */
export async function queueLoopFollowUp(
  turnId: string,
  command: Extract<LoopCommandInput, { kind: 'followUp' }>,
) {
  const response = await request(`turns/${encodeURIComponent(turnId)}/commands`, { body: command });
  if (response.status === 409) return false;
  if (!response.ok)
    throw new Error(`Could not queue message on turn ${turnId} (HTTP ${response.status}).`);
  if (loopCommandResultSchema.parse(await response.json()).turnId !== turnId) {
    throw new Error('Unexpected turn in follow-up acknowledgement.');
  }
  return true;
}
