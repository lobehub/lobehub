import type {
  AgentStreamEvent,
  StreamChunkData,
  StreamStartData,
} from '@lobechat/agent-gateway-client';
import type { ConversationContext, UIChatMessage } from '@lobechat/types';

import type { ChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { isDiscardedAttemptStreamRetry } from './gatewayEventHandler/streamLifecycle';
import { createModelWaitTracker } from './modelWait';

export interface GatewayMemberStreamHandlerParams {
  /**
   * The shared group conversation context (groupId / topicId / scope='group').
   * Members render in the same `messageMapKey` bucket as the supervisor — the
   * key is derived from groupId, not agentId — so this resolves the member's
   * assistant row to the supervisor's bucket for dispatch.
   */
  context: ConversationContext;
  /**
   * Pull the full canonical group tree into the store unless it already holds the
   * given row (one read at a time, shared across all member handlers); without an
   * id, wait for a read on its way. This is what makes the
   * members render as a parallel AgentCouncil rather than a stack: the council
   * only forms when the `agentCouncil` tool message AND the member rows are all
   * present so `collectCouncilMembers` can group them. Inserting bare member
   * rows is not enough. Shared so concurrent members don't repeatedly
   * `replaceMessages` and clobber each other's in-flight streamed content.
   */
  ensureGroupHydrated: (messageId?: string) => Promise<void>;
  /**
   * Assistant rows currently being streamed by this run's member handlers,
   * shared across them. A group re-read keeps these rows' in-memory copies:
   * chunk persistence lags the socket, so the database snapshot would roll a
   * sibling's live column back.
   */
  liveMessageIds: Set<string>;
  /**
   * The member's server-side operationId (the op whose events are forwarded
   * onto the supervisor's WebSocket).
   */
  memberOperationId: string;
  /**
   * The supervisor's LOCAL operation id, so the member's local loading op is
   * recorded as its child for lineage.
   */
  parentOperationId?: string;
  /**
   * Re-read the group tree unconditionally (not memoized; rejects on failure so
   * the caller can retry). Used when a member parks on a human approval: the
   * supervisor keeps waiting on it, so no terminal refetch comes, and the
   * pending tool row (the approval card) only lands with a read of its own.
   */
  refreshGroup: () => Promise<void>;
}

/**
 * A render-only handler for a broadcast council member whose streaming events
 * are multiplexed onto the supervisor's Gateway WebSocket (server forwards
 * member events onto the supervisor op channel, single-connection
 * multiplexing).
 *
 * Scope is deliberately narrow — it owns ONLY the member's live text/reasoning/
 * tool-call streaming into its council column. It does NOT drive any run
 * lifecycle (the supervisor op owns the K=N barrier, unread, queue drain and
 * notification).
 *
 * Structure availability: during the streaming window the supervisor is parked
 * on the broadcast tool, so the client store has neither the `agentCouncil` tool
 * message nor the member rows — and without the council tool message the members
 * would render as a vertical stack instead of parallel columns. On the first
 * member `stream_start` we therefore hydrate the full canonical group tree once
 * (`ensureGroupHydrated`, shared across members) so the council forms, then
 * stream content into the member row via targeted `updateMessage`. Because we
 * dispatch the full accumulated content (not deltas), any chunk that lands
 * before hydration completes is repainted once the row exists — self-healing.
 */
/**
 * Merge a group re-read into the bucket without rolling back live member
 * streams: rows in `liveMessageIds` keep their in-memory copy when one exists;
 * every other row takes the fetched snapshot.
 */
export const mergeGroupSnapshot = (
  fetched: UIChatMessage[],
  current: UIChatMessage[],
  liveMessageIds: ReadonlySet<string>,
): UIChatMessage[] => {
  if (liveMessageIds.size === 0) return fetched;
  const currentById = new Map(current.map((message) => [message.id, message]));
  return fetched.map((message) =>
    liveMessageIds.has(message.id) ? (currentById.get(message.id) ?? message) : message,
  );
};

/**
 * Reads the group tree when a member streams into a row the store does not hold
 * yet, one read at a time. The leader can send members out more than once in a
 * run, so rows of a later batch need a read of their own.
 */
export const createGroupHydration = ({
  hasMessage,
  refreshGroup,
}: {
  hasMessage: (id: string) => boolean;
  refreshGroup: () => Promise<void>;
}): GatewayMemberStreamHandlerParams['ensureGroupHydrated'] => {
  let hydration: Promise<void> | undefined;

  return async (messageId) => {
    if (hydration) await hydration;
    if (!messageId || hasMessage(messageId)) return;
    hydration ??= refreshGroup()
      .catch(() => {})
      .finally(() => {
        hydration = undefined;
      });
    await hydration;
  };
};

const APPROVAL_REFRESH_ATTEMPTS = 3;
const APPROVAL_REFRESH_BASE_DELAY_MS = 500;

export const createGatewayMemberStreamHandler = (
  get: () => ChatStore,
  params: GatewayMemberStreamHandlerParams,
): ((event: AgentStreamEvent) => void) => {
  const {
    context,
    ensureGroupHydrated,
    liveMessageIds,
    memberOperationId,
    parentOperationId,
    refreshGroup,
  } = params;

  // A failed read would leave the parked turn without its approval card and
  // nothing else to fetch it until a focus or reload, so retry with backoff.
  const refreshApprovalWithRetry = async () => {
    for (let attempt = 0; attempt < APPROVAL_REFRESH_ATTEMPTS; attempt += 1) {
      try {
        await refreshGroup();
        return;
      } catch {
        if (attempt < APPROVAL_REFRESH_ATTEMPTS - 1) {
          await new Promise((resolve) =>
            setTimeout(resolve, APPROVAL_REFRESH_BASE_DELAY_MS * 2 ** attempt),
          );
        }
      }
    }
  };

  const bucketKey = messageMapKey({
    agentId: context.agentId ?? '',
    groupId: context.groupId,
    scope: context.scope,
    threadId: context.threadId,
    topicId: context.topicId,
  });

  let localOperationId: string | undefined;
  let currentAssistantMessageId: string | undefined;
  let accumulatedContent = '';
  let accumulatedReasoning = '';
  let hasStreamedTools = false;
  let ended = false;

  const isMessageInStore = (id: string): boolean =>
    (get().dbMessagesMap[bucketKey] ?? []).some((m) => m.id === id);

  const dispatch = (value: Partial<UIChatMessage>) => {
    if (!currentAssistantMessageId || !localOperationId) return;
    // Self-healing guard: skip until the member row lands in the store (via the
    // shared group hydration). The next chunk repaints the full accumulated
    // content once it's present.
    if (!isMessageInStore(currentAssistantMessageId)) return;
    get().internal_dispatchMessage(
      { id: currentAssistantMessageId, type: 'updateMessage', value },
      { operationId: localOperationId },
    );
  };

  const ensureLocalOp = () => {
    if (localOperationId) return;
    const { operationId } = get().startOperation({
      context,
      metadata: { serverOperationId: memberOperationId },
      parentOperationId,
      type: 'execServerAgentRuntime',
    });
    localOperationId = operationId;
  };

  const trackWait = createModelWaitTracker(get, () => [
    localOperationId,
    currentAssistantMessageId,
  ]);

  return (event: AgentStreamEvent) => {
    if (ended) return;
    trackWait(event);

    switch (event.type) {
      case 'stream_start': {
        const data = event.data as StreamStartData | undefined;
        const id = data?.assistantMessage?.id;
        if (!id) break;

        ensureLocalOp();
        if (currentAssistantMessageId) liveMessageIds.delete(currentAssistantMessageId);
        currentAssistantMessageId = id;
        liveMessageIds.add(id);
        if (localOperationId) get().associateMessageWithOperation(id, localOperationId);
        accumulatedContent = '';
        accumulatedReasoning = '';
        hasStreamedTools = false;
        // Bring in the council structure (tool message + all member rows) so the
        // members render as parallel columns, then repaint anything already
        // accumulated.
        void ensureGroupHydrated(id).then(() => {
          if (ended) return;
          if (accumulatedContent) dispatch({ content: accumulatedContent });
          if (accumulatedReasoning) dispatch({ reasoning: { content: accumulatedReasoning } });
        });
        break;
      }

      case 'stream_retry': {
        if (!isDiscardedAttemptStreamRetry(event.data)) break;
        if (accumulatedContent || accumulatedReasoning || hasStreamedTools) {
          accumulatedContent = '';
          accumulatedReasoning = '';
          hasStreamedTools = false;
          dispatch({ content: '', reasoning: null, tools: [] });
        }
        break;
      }

      case 'stream_chunk': {
        const data = event.data as StreamChunkData | undefined;
        if (!data) break;

        if (data.chunkType === 'text' && data.content) {
          accumulatedContent += data.content;
          dispatch({ content: accumulatedContent });
        }
        if (data.chunkType === 'reasoning' && data.reasoning) {
          accumulatedReasoning += data.reasoning;
          dispatch({ reasoning: { content: accumulatedReasoning } });
        }
        if (data.chunkType === 'tools_calling' && data.toolsCalling) {
          hasStreamedTools = true;
          dispatch({ tools: data.toolsCalling });
        }
        break;
      }

      case 'visible_output_end': {
        // Example: forwarded member streams can finish text before the
        // supervisor's terminal barrier refetches the group tree. Clear only
        // the member column's visible loading; terminal reconciliation still
        // belongs to agent_runtime_end/error.
        //
        // Same guard as the main handler: if the member row isn't
        // in the store yet (group hydration in flight) or its streamed text
        // hasn't landed, clearing loading would show a "done" column with no
        // text — skip the hint and let the terminal barrier reconcile both.
        if (currentAssistantMessageId) {
          const stored = (get().dbMessagesMap[bucketKey] ?? []).find(
            (m) => m.id === currentAssistantMessageId,
          );
          if (!stored || (accumulatedContent && !stored.content)) break;
        }
        if (localOperationId) {
          get().updateOperationMetadata(localOperationId, { visibleLoadingDone: true });
        }
        break;
      }

      // `member_runtime_end` is how the server mirrors a member's terminal onto
      // the supervisor's channel; `agent_runtime_end` is the pre-rename shape
      // older servers still send.
      case 'member_runtime_end':
      case 'agent_runtime_end':
      case 'error': {
        ended = true;
        if (currentAssistantMessageId) liveMessageIds.delete(currentAssistantMessageId);
        // The member row's final structure (tools, content, metadata) is
        // reconciled by the supervisor op's terminal refetch / council barrier.
        // This handler owns only the live text, so just retire the loading op.
        // A member parked on a human approval is the exception (see `refreshGroup`).
        if (
          event.type !== 'error' &&
          (event.data as { reason?: string } | undefined)?.reason === 'waiting_for_human'
        ) {
          // Chained after the stream_start hydration: both reads replace the
          // whole bucket, so an older in-flight snapshot landing last would
          // drop the pending row again.
          void ensureGroupHydrated().then(refreshApprovalWithRetry);
        }
        if (localOperationId) get().completeOperation(localOperationId);
        break;
      }
    }
  };
};
