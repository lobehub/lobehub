import {
  type LoopActionClaimInput,
  loopActionClaimInputSchema,
  loopActionClaimResultSchema,
  type LoopActionDecision,
  loopActionDecisionSchema,
  loopActionSchema,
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

import { createClientHeaders, createHeaderWithAuth } from './_auth';

const pendingActionSchema = z.object({
  items: z.array(z.object({ action: loopActionSchema, operationId: z.string().min(1) })),
});

export type PendingLoopAction = z.infer<typeof pendingActionSchema>['items'][number];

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

/**
 * Pin the workspace of a subscribed operation. Background tabs can outlive
 * navigation to another workspace. Only retry idempotent calls. A manual
 * compaction has no stable command ID and must not be replayed.
 */
export const createLoopClient = (workspaceId?: string | null) => {
  const request = async <T>(
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    signal?: AbortSignal,
    policy: 'once' | 'retry' | 'timing' = 'retry',
  ): Promise<T> => {
    // A pagehide listener has to start fetch synchronously. Initiating
    // composers already pinned their workspace (including personal scope).
    // Use the same client version and same-origin session cookie without
    // loading the active workspace store in a departing document.
    const pinnedTiming = policy === 'timing' && workspaceId !== undefined;
    const headers = pinnedTiming
      ? createClientHeaders()
      : new Headers(await createHeaderWithAuth());
    if (!pinnedTiming) {
      for (const [name, value] of Object.entries(await getBusinessTrpcHeaders()))
        headers.set(name, value);
    }
    if (workspaceId) headers.set('X-Workspace-Id', workspaceId);
    else if (workspaceId === null) headers.delete('X-Workspace-Id');
    if (body) headers.set('Content-Type', 'application/json');
    const send = () =>
      fetch(`/api/loop/v1/${path}`, {
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        headers,
        // Only the bounded diagnostic offsets may outlive the document.
        keepalive: policy === 'timing',
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        signal,
      });
    const first = await send().catch((error) => {
      if (policy === 'once' || signal?.aborted || !(error instanceof TypeError)) throw error;
      return undefined;
    });
    const response =
      !first || (policy !== 'once' && [502, 503, 504].includes(first.status))
        ? await send()
        : first;
    if (!response.ok) throw new LoopRequestError(response.status);
    return schema.parse(await response.json());
  };
  return {
    timing: (operationId: string, timing: LoopBrowserTiming) =>
      request(
        `views/${encodeURIComponent(operationId)}/timing`,
        z.object({ ok: z.literal(true) }),
        loopBrowserTimingSchema.parse(timing),
        AbortSignal.timeout(5000),
        'timing',
      ),
    actions: (topicId: string, threadId?: string | null, signal?: AbortSignal) => {
      const query = new URLSearchParams({ topicId });
      if (threadId) query.set('threadId', threadId);
      return request(`actions?${query.toString()}`, pendingActionSchema, undefined, signal);
    },
    toolInput: (actionId: string, signal?: AbortSignal) =>
      request(
        `actions/${encodeURIComponent(actionId)}/input`,
        loopToolInputSchema,
        undefined,
        signal,
      ),
    answer: (actionId: string, input: LoopToolAnswer, signal?: AbortSignal) =>
      request(
        `actions/${encodeURIComponent(actionId)}/input`,
        loopToolAnswerResultSchema,
        loopToolAnswerSchema.parse(input),
        signal,
      ),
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
    compact: (input: LoopCompactionInput, signal?: AbortSignal) =>
      request(
        'context/compact',
        loopCompactionResultSchema,
        loopCompactionInputSchema.parse(input),
        signal,
        'once',
      ),
    context: (operationId: string, signal?: AbortSignal) =>
      request(
        `context/${encodeURIComponent(operationId)}`,
        loopContextSummarySchema,
        undefined,
        signal,
      ),
    preview: (
      { agentId, model, provider, topicId, threadId, parentMessageId }: LoopPreviewQuery,
      signal?: AbortSignal,
    ) => {
      // Explicit allowlist: the unsent prompt and attachment contents stay in the editor.
      const query = new URLSearchParams({ agentId, model, provider });
      if (topicId) query.set('topicId', topicId);
      if (threadId) query.set('threadId', threadId);
      if (topicId && parentMessageId) query.set('parentMessageId', parentMessageId);
      return request(`context?${query.toString()}`, loopContextSchema, undefined, signal);
    },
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
