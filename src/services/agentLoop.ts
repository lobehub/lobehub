import {
  type LoopBrowserTiming,
  loopBrowserTimingSchema,
  type LoopClaimInput,
  type LoopClientResult,
  loopClientResultSchema,
  loopClientToolSchema,
  type LoopCommandInput,
  loopCommandInputSchema,
  loopContextSchema,
  loopContextSummarySchema,
  loopThreadOperationSchema,
  loopViewSnapshotSchema,
} from '@lobechat/types';
import { z } from 'zod';

import { getBusinessTrpcHeaders } from '@/business/client/trpc-headers';
import { scopedLambdaClient } from '@/libs/trpc/client';

import { createClientHeaders, createHeaderWithAuth } from './_auth';

export interface LoopPreviewQuery {
  agentId: string;
  model: string;
  provider: string;
  threadId?: string | null;
  topicId?: string | null;
}

export class LoopRequestError extends Error {
  constructor(public readonly status: number) {
    super(`Agent loop request failed (${status})`);
  }
}

// Collapse tRPC transport errors to status only. What the engine answered
// does not belong in a displayed error.
async function request<T>(
  send: () => Promise<unknown>,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let result: unknown;
    try {
      result = await send();
    } catch (error) {
      if (signal?.aborted) throw error;
      const transport = error as {
        cause?: unknown;
        data?: { httpStatus?: number };
        meta?: { response?: Response };
      };
      const status =
        error instanceof LoopRequestError
          ? error.status
          : (transport?.data?.httpStatus ?? transport?.meta?.response?.status);
      const transient = status
        ? [502, 503, 504].includes(status)
        : error instanceof TypeError || transport?.cause instanceof TypeError;
      if (!attempt && transient) continue;
      throw new LoopRequestError(status ?? 503);
    }
    return schema.parse(result);
  }
}

/** A pagehide listener has to start fetch synchronously. Initiating
 * composers have pinned their workspace, including personal scope. */
async function sendTiming(
  workspaceId: string | null | undefined,
  operationId: string,
  timing: LoopBrowserTiming,
) {
  const headers =
    workspaceId === undefined ? new Headers(await createHeaderWithAuth()) : createClientHeaders();
  if (workspaceId === undefined) {
    for (const [key, value] of Object.entries(await getBusinessTrpcHeaders()))
      headers.set(key, value);
  } else if (workspaceId) headers.set('X-Workspace-Id', workspaceId);
  else headers.delete('X-Workspace-Id');
  headers.set('Content-Type', 'application/json');
  const signal = AbortSignal.timeout(5000);
  return request(
    async () => {
      const response = await fetch(`/api/loop/v1/views/${encodeURIComponent(operationId)}/timing`, {
        body: JSON.stringify(timing),
        cache: 'no-store',
        headers,
        keepalive: true,
        method: 'POST',
        redirect: 'error',
        signal,
      });
      if (!response.ok) throw new LoopRequestError(response.status);
      return response.json();
    },
    z.object({ ok: z.literal(true) }),
    signal,
  );
}

/** Subscriptions may outlive navigation to another workspace. The existing
 * scoped client pins the subscription's workspace for all user operations. */
export const createLoopClient = (workspaceId?: string | null) => {
  const { agentLoop } = scopedLambdaClient(workspaceId);
  return {
    timing: (operationId: string, timing: LoopBrowserTiming) =>
      sendTiming(workspaceId, operationId, loopBrowserTimingSchema.parse(timing)),
    claim: (input: LoopClaimInput, signal?: AbortSignal) =>
      request(
        () => agentLoop.claim.mutate(input, { signal }),
        loopClientToolSchema.nullable(),
        signal,
      ),
    command: (turnId: string, input: LoopCommandInput, signal?: AbortSignal) => {
      const body = loopCommandInputSchema.parse(input);
      return request(
        () => agentLoop.command.mutate({ turnId, body }, { signal }),
        z.object({ turnId: z.string() }),
        signal,
      );
    },
    context: (operationId: string, signal?: AbortSignal) =>
      request(
        () => agentLoop.contextSummary.query(operationId, { signal }),
        loopContextSummarySchema,
        signal,
      ),
    preview: (
      { agentId, model, provider, topicId, threadId }: LoopPreviewQuery,
      signal?: AbortSignal,
    ) => {
      // Keep the unsent prompt and attachment contents in the editor.
      const query = {
        agentId,
        model,
        provider,
        topicId: topicId || undefined,
        threadId: threadId || undefined,
      };
      return request(
        () => agentLoop.previewContext.query(query, { signal }),
        loopContextSchema,
        signal,
      );
    },
    receipt: (input: LoopClientResult, signal?: AbortSignal) => {
      const body = loopClientResultSchema.parse(input);
      return request(
        () => agentLoop.receipt.mutate(body, { signal }),
        z.object({ taken: z.boolean() }),
        signal,
      );
    },
    threadRun: (thread: { threadId: string; topicId: string }, signal?: AbortSignal) =>
      request(
        () => agentLoop.threadRun.query(thread, { signal }),
        z.object({ runningOperation: loopThreadOperationSchema.optional() }),
        signal,
      ),
    view: (operationId: string, signal?: AbortSignal) =>
      request(() => agentLoop.view.query(operationId, { signal }), loopViewSnapshotSchema, signal),
  };
};
export type LoopClient = ReturnType<typeof createLoopClient>;
