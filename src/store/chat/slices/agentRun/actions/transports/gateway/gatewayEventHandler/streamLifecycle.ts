import { pickNonEmptyString, toRecord } from '@lobechat/utils/object';

import { dbMessageSelectors } from '@/store/chat/slices/message/selectors';
import type { ChatStore } from '@/store/chat/store';

/**
 * Whether a `stream_retry` event comes from the server agent loop discarding a
 * failed LLM attempt (both TS `callLlm` and Go `engine/model.go` emit
 * `kind: 'retry'` without an external `agentType`). External-agent reconnect
 * and API-retry notices (e.g. Codex `Reconnecting...` or Claude Code
 * `api_retry`) omit `kind: 'retry'` and preserve active turns and live tool
 * cards, so they must not clear the current assistant message.
 */
export const isDiscardedAttemptStreamRetry = (data: unknown): boolean => {
  const record = toRecord(data);
  return record?.kind === 'retry' && typeof record.agentType !== 'string';
};

/**
 * Reset any partial content/reasoning/tools streamed by a failed attempt so the
 * retried attempt renders cleanly instead of concatenating onto the cut-off reply.
 */
export const applyStreamRetryReset = (
  get: () => ChatStore,
  params: {
    assistantMessageId: string;
    dispatchContext: { operationId: string };
  },
) => {
  const { assistantMessageId, dispatchContext } = params;
  if (!assistantMessageId) return;

  get().internal_toggleToolCallingStreaming(assistantMessageId, undefined);
  const stored = dbMessageSelectors.getDbMessageById(assistantMessageId)(get());
  if (stored && (stored.content || stored.reasoning?.content || stored.tools?.length)) {
    get().internal_dispatchMessage(
      {
        id: assistantMessageId,
        type: 'updateMessage',
        value: {
          content: '',
          ...(stored.reasoning ? { reasoning: null } : {}),
          ...(stored.tools?.length ? { tools: [] } : {}),
        },
      },
      dispatchContext,
    );
  }
};

/**
 * Apply `stream_end.finalContent` (e.g. reasoning-only answer promoted to text)
 * and stop tool-calling streaming before the caller closes any active reasoning op.
 */
export const applyStreamEnd = (
  get: () => ChatStore,
  params: {
    assistantMessageId: string;
    data: unknown;
    dispatchContext: { operationId: string };
  },
): string | undefined => {
  const { assistantMessageId, dispatchContext } = params;
  const finalContent = pickNonEmptyString(toRecord(params.data)?.finalContent);
  if (finalContent !== undefined) {
    get().internal_dispatchMessage(
      { id: assistantMessageId, type: 'updateMessage', value: { content: finalContent } },
      dispatchContext,
    );
  }
  get().internal_toggleToolCallingStreaming(assistantMessageId, undefined);
  return finalContent;
};

/**
 * Clear visible loading once the streamed text has landed in the store; returns
 * false when the guard skips the hint so terminal reconciliation handles both.
 */
export const applyVisibleOutputEnd = (
  get: () => ChatStore,
  params: {
    accumulatedContent: string;
    assistantMessageId: string;
    endReasoningIfNeeded: () => void;
    operationId: string;
  },
) => {
  const { accumulatedContent, assistantMessageId, endReasoningIfNeeded, operationId } = params;
  const stored = dbMessageSelectors.getDbMessageById(assistantMessageId)(get());
  if (!stored || (accumulatedContent && !stored.content)) return;

  get().internal_toggleToolCallingStreaming(assistantMessageId, undefined);
  endReasoningIfNeeded();
  get().updateOperationMetadata(operationId, { visibleLoadingDone: true });
};
