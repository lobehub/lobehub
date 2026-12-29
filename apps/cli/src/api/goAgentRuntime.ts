import { randomUUID } from 'node:crypto';

import { type TurnViewSnapshot, turnViewSnapshotSchema } from '@lobechat/types';

import { getTrpcClient, type TrpcClient } from './client';

const REQUEST_TIMEOUT_MS = 10_000;

/** Older servers can reject optional keys before dispatch. Only repeat a
 * schema rejection, stripping the exact extensions named by the server.
 * A transport error or a runtime refusal must never switch engines. */
export async function startCliTurn(client: TrpcClient, input: Record<string, unknown>) {
  const request: Record<string, unknown> = {
    commandId: randomUUID(),
    ...input,
    clientCapabilities: ['go-v1'],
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

/** The gateway of the new engine, or nothing when this server does not have that engine. */
export async function readGoGatewayUrl(client: TrpcClient): Promise<string | undefined> {
  const { serverConfig } = await client.config.getGlobalConfig.query(undefined, {
    signal: AbortSignal.timeout(5000),
  });
  return serverConfig.goAgentGatewayUrl;
}

export async function readTurnView(
  operationId: string,
  signal?: AbortSignal,
): Promise<TurnViewSnapshot> {
  const client = await getTrpcClient();
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const view = turnViewSnapshotSchema.parse(
    await client.goAgentRuntime.view.query(operationId, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    }),
  );
  if (view.operationId !== operationId) throw new Error('Unexpected operation in turn snapshot.');
  return view;
}
