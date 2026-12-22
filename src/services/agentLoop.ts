import {
  type LoopActionClaimInput,
  loopActionClaimInputSchema,
  loopActionClaimResultSchema,
  type LoopActionDecision,
  loopActionDecisionSchema,
  type LoopBrowserTiming,
  loopBrowserTimingSchema,
  type LoopCommandInput,
  loopCommandInputSchema,
  loopCommandResultSchema,
  type LoopCompactionInput,
  loopCompactionInputSchema,
  loopCompactionResultSchema,
  loopContextSchema,
  loopContextSummarySchema,
  loopPendingActionsSchema,
  type LoopReceiptInput,
  loopReceiptInputSchema,
  loopReceiptResultSchema,
  type LoopToolAnswer,
  loopToolAnswerResultSchema,
  loopToolAnswerSchema,
  loopToolInputSchema,
  loopViewSnapshotSchema,
} from '@lobechat/types';
import { z } from 'zod';

import { getBusinessTrpcHeaders } from '@/business/client/trpc-headers';
import { scopedLambdaClient } from '@/libs/trpc/client';

import { createClientHeaders, createHeaderWithAuth } from './_auth';

export type PendingLoopAction = z.infer<typeof loopPendingActionsSchema>['items'][number];

export interface LoopPreviewQuery {
  agentId: string;
  model: string;
  parentMessageId?: string;
  provider: string;
  threadId?: string | null;
  topicId?: string | null;
}

export class LoopRequestError extends Error {
  constructor(public readonly status: number) {
    super(`Agent loop request failed (${status})`);
  }
}

// Collapse tRPC transport errors to status only. An input challenge can
// contain a private URL or schema, neither belongs in a displayed error.
async function request<T>(
  send: () => Promise<unknown>,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
  retry = true,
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
      if (!attempt && retry && transient) continue;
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
    actions: (topicId: string, threadId?: string | null, signal?: AbortSignal) =>
      request(
        () =>
          agentLoop.pendingActions.query({ topicId, threadId: threadId ?? undefined }, { signal }),
        loopPendingActionsSchema,
        signal,
      ),
    toolInput: (actionId: string, signal?: AbortSignal) =>
      request(
        () => agentLoop.getInput.query({ actionId }, { signal }),
        loopToolInputSchema,
        signal,
      ),
    answer: (actionId: string, input: LoopToolAnswer, signal?: AbortSignal) => {
      const body = loopToolAnswerSchema.parse(input);
      return request(
        () => agentLoop.answerInput.mutate({ actionId, body }, { signal }),
        loopToolAnswerResultSchema,
        signal,
      );
    },
    claim: (actionId: string, input: LoopActionClaimInput, signal?: AbortSignal) => {
      const body = loopActionClaimInputSchema.parse(input);
      return request(
        () => agentLoop.claim.mutate({ actionId, body }, { signal }),
        loopActionClaimResultSchema,
        signal,
      );
    },
    command: (turnId: string, input: LoopCommandInput, signal?: AbortSignal) => {
      const body = loopCommandInputSchema.parse(input);
      return request(
        () => agentLoop.command.mutate({ turnId, body }, { signal }),
        loopCommandResultSchema,
        signal,
      );
    },
    compact: (input: LoopCompactionInput, signal?: AbortSignal) => {
      const body = loopCompactionInputSchema.parse(input);
      // Manual compaction has no stable command ID.
      return request(
        () => agentLoop.compactContext.mutate(body, { signal }),
        loopCompactionResultSchema,
        signal,
        false,
      );
    },
    context: (operationId: string, signal?: AbortSignal) =>
      request(
        () => agentLoop.contextSummary.query(operationId, { signal }),
        loopContextSummarySchema,
        signal,
      ),
    preview: (
      { agentId, model, provider, topicId, threadId, parentMessageId }: LoopPreviewQuery,
      signal?: AbortSignal,
    ) => {
      // Keep the unsent prompt and attachment contents in the editor.
      const query = {
        agentId,
        model,
        provider,
        topicId: topicId || undefined,
        threadId: threadId || undefined,
        parentMessageId: topicId ? parentMessageId : undefined,
      };
      return request(
        () => agentLoop.previewContext.query(query, { signal }),
        loopContextSchema,
        signal,
      );
    },
    decide: (actionId: string, input: LoopActionDecision, signal?: AbortSignal) => {
      const body = loopActionDecisionSchema.parse(input);
      return request(
        () => agentLoop.decision.mutate({ actionId, body }, { signal }),
        loopCommandResultSchema,
        signal,
      );
    },
    receipt: (actionId: string, input: LoopReceiptInput, signal?: AbortSignal) => {
      const body = loopReceiptInputSchema.parse(input);
      return request(
        () => agentLoop.receipt.mutate({ actionId, body }, { signal }),
        loopReceiptResultSchema,
        signal,
      );
    },
    view: (operationId: string, signal?: AbortSignal) =>
      request(() => agentLoop.view.query(operationId, { signal }), loopViewSnapshotSchema, signal),
  };
};
export type LoopClient = ReturnType<typeof createLoopClient>;
