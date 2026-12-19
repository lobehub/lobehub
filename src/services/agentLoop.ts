import {
  type LoopActionClaimInput,
  loopActionClaimInputSchema,
  loopActionClaimResultSchema,
  type LoopActionDecision,
  loopActionDecisionSchema,
  type LoopCommandInput,
  loopCommandInputSchema,
  loopCommandResultSchema,
  type LoopReceiptInput,
  loopReceiptInputSchema,
  loopReceiptResultSchema,
  loopViewSnapshotSchema,
} from '@lobechat/types';
import type { z } from 'zod';

import { getBusinessTrpcHeaders } from '@/business/client/trpc-headers';

import { createHeaderWithAuth } from './_auth';

export class LoopRequestError extends Error {
  constructor(public readonly status: number) {
    super(`Agent loop request failed (${status})`);
  }
}

/**
 * Pin the workspace of a subscribed operation. Background tabs can outlive
 * navigation to another workspace. Every write carries a stable command,
 * claim or receipt identity so a lost HTTP response can be retried once.
 */
export const createLoopClient = (workspaceId?: string | null) => {
  const request = async <T>(
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> => {
    const headers = new Headers(await createHeaderWithAuth());
    for (const [name, value] of Object.entries(await getBusinessTrpcHeaders()))
      headers.set(name, value);
    if (workspaceId) headers.set('X-Workspace-Id', workspaceId);
    else if (workspaceId === null) headers.delete('X-Workspace-Id');
    if (body) headers.set('Content-Type', 'application/json');
    const send = () =>
      fetch(`/api/loop/v1/${path}`, {
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        headers,
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        signal,
      });
    const first = await send().catch((error) => {
      if (signal?.aborted || !(error instanceof TypeError)) throw error;
      return undefined;
    });
    const response = !first || [502, 503, 504].includes(first.status) ? await send() : first;
    if (!response.ok) throw new LoopRequestError(response.status);
    return schema.parse(await response.json());
  };
  return {
    claim: (actionId: string, input: LoopActionClaimInput, signal?: AbortSignal) =>
      request(
        `actions/${encodeURIComponent(actionId)}/claim`,
        loopActionClaimResultSchema,
        loopActionClaimInputSchema.parse(input),
        signal,
      ),
    command: (turnId: string, input: LoopCommandInput, signal?: AbortSignal) =>
      request(
        `turns/${encodeURIComponent(turnId)}/commands`,
        loopCommandResultSchema,
        loopCommandInputSchema.parse(input),
        signal,
      ),
    decide: (actionId: string, input: LoopActionDecision, signal?: AbortSignal) =>
      request(
        `actions/${encodeURIComponent(actionId)}/decision`,
        loopCommandResultSchema,
        loopActionDecisionSchema.parse(input),
        signal,
      ),
    receipt: (actionId: string, input: LoopReceiptInput, signal?: AbortSignal) =>
      request(
        `actions/${encodeURIComponent(actionId)}/receipt`,
        loopReceiptResultSchema,
        loopReceiptInputSchema.parse(input),
        signal,
      ),
    view: (operationId: string, signal?: AbortSignal) =>
      request(
        `views/${encodeURIComponent(operationId)}`,
        loopViewSnapshotSchema,
        undefined,
        signal,
      ),
  };
};
export type LoopClient = ReturnType<typeof createLoopClient>;
