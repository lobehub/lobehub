import { randomUUID } from 'node:crypto';

import type { LoopToolAnswer, LoopViewSnapshot } from '@lobechat/types';
import {
  loopToolAnswerResultSchema,
  loopToolInputSchema,
  loopViewSnapshotSchema,
} from '@lobechat/types';

import { getTrpcClient, type TrpcClient } from './client';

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

export async function readLoopView(
  operationId: string,
  signal?: AbortSignal,
): Promise<LoopViewSnapshot> {
  const client = await getTrpcClient();
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const view = loopViewSnapshotSchema.parse(
    await client.agentLoop.view.query(operationId, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    }),
  );
  if (view.operationId !== operationId) throw new Error('Unexpected operation in turn snapshot.');
  return view;
}

export async function readOrAnswerToolInput(
  actionId: string,
  workspaceId?: string,
  body?: LoopToolAnswer,
) {
  if (!actionId || actionId === '.' || actionId === '..' || actionId.length > 512)
    throw new Error('Invalid action ID.');
  const { agentLoop } = await getTrpcClient(workspaceId);
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return body
    ? loopToolAnswerResultSchema.parse(
        await agentLoop.answerInput.mutate({ actionId, body }, { signal }),
      )
    : loopToolInputSchema.parse(await agentLoop.getInput.query({ actionId }, { signal }));
}
