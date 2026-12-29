import {
  type TurnBrowserTiming,
  turnBrowserTimingSchema,
  type TurnClaimInput,
  type TurnClientResult,
  turnClientResultSchema,
  turnClientToolSchema,
  type TurnCommandInput,
  turnCommandInputSchema,
  turnContextSchema,
  turnContextSummarySchema,
  turnThreadOperationSchema,
  turnViewSnapshotSchema,
} from '@lobechat/types';
import { z } from 'zod';

import { getBusinessTrpcHeaders } from '@/business/client/trpc-headers';
import { scopedLambdaClient } from '@/libs/trpc/client';

import { createHeaderWithAuth } from './_auth';
import { createClientHeaders } from './clientHeaders';

export interface TurnPreviewQuery {
  agentId: string;
  model: string;
  provider: string;
  threadId?: string | null;
  topicId?: string | null;
}

export class TurnRequestError extends Error {
  constructor(public readonly status: number) {
    super(`Agent Runtime request failed (${status})`);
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
        error instanceof TurnRequestError
          ? error.status
          : (transport?.data?.httpStatus ?? transport?.meta?.response?.status);
      const transient = status
        ? [502, 503, 504].includes(status)
        : error instanceof TypeError || transport?.cause instanceof TypeError;
      if (!attempt && transient) continue;
      throw new TurnRequestError(status ?? 503);
    }
    return schema.parse(result);
  }
}

/** A pagehide listener has to start fetch synchronously. Initiating
 * composers have pinned their workspace, including personal scope. */
async function sendTiming(
  workspaceId: string | null | undefined,
  operationId: string,
  timing: TurnBrowserTiming,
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
      const response = await fetch(
        `/api/agent-runtime/v1/views/${encodeURIComponent(operationId)}/timing`,
        {
          body: JSON.stringify(timing),
          cache: 'no-store',
          headers,
          keepalive: true,
          method: 'POST',
          redirect: 'error',
          signal,
        },
      );
      if (!response.ok) throw new TurnRequestError(response.status);
      return response.json();
    },
    z.object({ ok: z.literal(true) }),
    signal,
  );
}

/** Subscriptions may outlive navigation to another workspace. The existing
 * scoped client pins the subscription's workspace for all user operations. */
export const createTurnClient = (workspaceId?: string | null) => {
  const { goAgentRuntime } = scopedLambdaClient(workspaceId);
  return {
    timing: (operationId: string, timing: TurnBrowserTiming) =>
      sendTiming(workspaceId, operationId, turnBrowserTimingSchema.parse(timing)),
    claim: (input: TurnClaimInput, signal?: AbortSignal) =>
      request(
        () => goAgentRuntime.claim.mutate(input, { signal }),
        turnClientToolSchema.nullable(),
        signal,
      ),
    command: (turnId: string, input: TurnCommandInput, signal?: AbortSignal) => {
      const body = turnCommandInputSchema.parse(input);
      return request(
        () => goAgentRuntime.command.mutate({ turnId, body }, { signal }),
        z.object({ turnId: z.string() }),
        signal,
      );
    },
    context: (operationId: string, signal?: AbortSignal) =>
      request(
        () => goAgentRuntime.contextSummary.query(operationId, { signal }),
        turnContextSummarySchema,
        signal,
      ),
    preview: (
      { agentId, model, provider, topicId, threadId }: TurnPreviewQuery,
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
        () => goAgentRuntime.previewContext.query(query, { signal }),
        turnContextSchema,
        signal,
      );
    },
    receipt: (input: TurnClientResult, signal?: AbortSignal) => {
      const body = turnClientResultSchema.parse(input);
      return request(
        () => goAgentRuntime.receipt.mutate(body, { signal }),
        z.object({ taken: z.boolean() }),
        signal,
      );
    },
    threadRun: (thread: { threadId: string; topicId: string }, signal?: AbortSignal) =>
      request(
        () => goAgentRuntime.threadRun.query(thread, { signal }),
        z.object({ runningOperation: turnThreadOperationSchema.optional() }),
        signal,
      ),
    view: (operationId: string, signal?: AbortSignal) =>
      request(
        () => goAgentRuntime.view.query(operationId, { signal }),
        turnViewSnapshotSchema,
        signal,
      ),
  };
};
export type TurnClient = ReturnType<typeof createTurnClient>;
