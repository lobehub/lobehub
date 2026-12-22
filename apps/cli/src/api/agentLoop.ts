import { randomUUID } from 'node:crypto';

import type { LoopCommandInput, LoopToolAnswer, LoopViewSnapshot } from '@lobechat/types';
import {
  loopCommandResultSchema,
  loopPendingActionsSchema,
  loopToolAnswerResultSchema,
  loopToolInputSchema,
  loopViewSnapshotSchema,
} from '@lobechat/types';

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
  options: {
    body?: LoopCommandInput | LoopToolAnswer;
    signal?: AbortSignal;
    workspaceId?: string;
  } = {},
) {
  const auth = await resolveAgentStreamAuthInfo(options.workspaceId);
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

export async function readLoopThread(
  agentId: string,
  topicId: string,
  threadId: string,
  workspaceId?: string,
) {
  const query = new URLSearchParams({ topicId, threadId });
  const response = await request('actions?' + query.toString(), { workspaceId });
  if (!response.ok)
    throw new Error('Could not read the active thread (HTTP ' + response.status + ').');
  const { runningOperation: active } = loopPendingActionsSchema.parse(await response.json());
  if (
    active &&
    (active.agentId !== agentId || active.topicId !== topicId || active.threadId !== threadId)
  )
    throw new Error('Conversation changed while reading the active thread.');
  return active;
}

/** Only an explicit conflict permits another delivery attempt. A lost
 * response may already have queued the message on this turn. */
export async function queueLoopFollowUp(
  turnId: string,
  command: Extract<LoopCommandInput, { kind: 'followUp' }>,
  workspaceId?: string,
) {
  const response = await request(`turns/${encodeURIComponent(turnId)}/commands`, {
    body: command,
    workspaceId,
  });
  if (response.status === 409) return false;
  if (!response.ok)
    throw new Error(`Could not queue message on turn ${turnId} (HTTP ${response.status}).`);
  if (loopCommandResultSchema.parse(await response.json()).turnId !== turnId) {
    throw new Error('Unexpected turn in follow-up acknowledgement.');
  }
  return true;
}

export async function readOrAnswerToolInput(
  actionId: string,
  workspaceId?: string,
  body?: LoopToolAnswer,
) {
  if (!actionId || actionId === '.' || actionId === '..' || actionId.length > 512)
    throw new Error('Invalid action ID.');
  const response = await request('actions/' + encodeURIComponent(actionId) + '/input', {
    body,
    workspaceId,
  });
  if (!response.ok) throw new Error('MCP input request failed (HTTP ' + response.status + ').');
  const payload = await response.json();
  return body ? loopToolAnswerResultSchema.parse(payload) : loopToolInputSchema.parse(payload);
}
