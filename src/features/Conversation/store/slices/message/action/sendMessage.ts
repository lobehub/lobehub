import { type ConversationContext, type SendMessageParams } from '@lobechat/types';

import { useChatStore } from '@/store/chat';
import { resolveSendHarness } from '@/store/chat/slices/agentRun/actions/entries/conversationLifecycle/sendHarness';
import { isLocalOnlyMessage } from '@/store/chat/utils/localMessages';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { mcpAppContext } from '@/store/mcpApp/context';

import { type Store as ConversationStore } from '../../../action';

const throwIfAborted = (signal?: AbortSignal) => {
  if (!signal?.aborted) return;

  throw signal.reason instanceof Error
    ? signal.reason
    : new DOMException('Message send was cancelled', 'AbortError');
};

export interface ConversationSendMessageParams extends SendMessageParams {
  /** The branch seen when a send to a Go topic was submitted, before the composer's checks. */
  branchAtSend?: Pick<ConversationStore, 'context' | 'dbMessages' | 'displayMessages'>;
  /** Monotonic composer submission time, kept only in this tab. */
  browserSubmittedAt?: number;
  /**
   * The composer was not cleared for this send: it went on to a newer draft, or
   * to another conversation, while the send waited. The send then neither clears
   * the composer's mirror nor writes a refused draft back over what it holds;
   * `onPreflightFailure` still hands back what was taken out of it.
   */
  composerKept?: boolean;
  /** Internal override used by long-lived media transactions after a topic is created. */
  conversationContext?: ConversationContext;
  onPreflightFailure?: () => void;
}

/**
 * Send a message in this conversation
 *
 * This is a simplified wrapper that:
 * 1. Calls lifecycle hooks
 * 2. Forwards to ChatStore.sendMessage with context
 * 3. Passes displayMessages while the provider still owns the target context
 *
 * All actual message sending logic lives in ChatStore.
 */
export const sendMessage = (
  set: (partial: Partial<ConversationStore>) => void,
  get: () => ConversationStore,
) => {
  return async (params: ConversationSendMessageParams) => {
    const { branchAtSend, composerKept, conversationContext, ...sendParams } = params;
    throwIfAborted(sendParams.signal);
    const state = get();
    const { context, editor, hooks } = state;
    const targetContext = conversationContext ?? context;
    const { preserveComposer } = sendParams;

    // ===== Hook: onBeforeSendMessage =====
    if (hooks.onBeforeSendMessage) {
      let result: boolean | void;
      try {
        result = await hooks.onBeforeSendMessage(sendParams);
      } catch (error) {
        sendParams.onPreflightFailure?.();
        throw error;
      }
      if (result === false) {
        console.info('[ConversationStore] sendMessage blocked by onBeforeSendMessage hook');
        sendParams.onPreflightFailure?.();
        return;
      }

      throwIfAborted(sendParams.signal);
    }

    // The hook may have awaited while the provider moved to another conversation.
    // A send that resumes for a conversation the composer no longer shows does
    // not own the composer: its mirror and editor hold the other draft now.
    const ownsComposer =
      !preserveComposer &&
      !composerKept &&
      messageMapKey(targetContext) === messageMapKey(get().context);

    // Keep ConversationStore in sync with the editor, which is cleared immediately on send.
    // Do this before awaiting the full streaming lifecycle so drafts typed during generation
    // are not overwritten when the request completes.
    if (ownsComposer) set({ inputMessage: '' });

    // Get global chat store
    const chatStore = useChatStore.getState();
    // Upload transactions can migrate to a new topic. A prior branch is usable
    // only when the target still matches that exact conversation bucket.
    const key = messageMapKey(targetContext);
    const usesSubmittedBranch =
      !!branchAtSend &&
      messageMapKey(branchAtSend.context) === key &&
      resolveSendHarness(useChatStore.getState, targetContext).go;
    const branch = usesSubmittedBranch
      ? branchAtSend
      : messageMapKey(context) === key
        ? state
        : undefined;
    const sourceMessages = sendParams.messages ?? branch?.displayMessages;
    const messages = sourceMessages?.filter((message) => !isLocalOnlyMessage(message));

    // Forward to ChatStore.sendMessage with context and messages
    // Pass displayMessages only while this provider still owns the target context. A migrated
    // media transaction must let ChatStore read the real topic bucket instead of forwarding the
    // unmounted `_new` provider's stale snapshot.
    // `onTopicCreated` is invoked from inside ChatStore.sendMessage as soon as
    // the backend reports a new topic id (only under isolatedTopic contexts),
    // not here after the full streaming lifecycle — otherwise the isolated
    // UI would not see the AI response while it is still streaming.
    const appContext = mcpAppContext.take(messageMapKey(targetContext));
    // The app context is spent only on a message the conversation accepts
    let accepted = false;
    const result = await chatStore
      .sendMessage({
        ...sendParams,
        ...(appContext.selections.length > 0 && {
          contextSelections: [...(sendParams.contextSelections ?? []), ...appContext.selections],
          onMessageAccepted: () => {
            accepted = true;
            sendParams.onMessageAccepted?.();
          },
          onPreflightFailure: () => {
            appContext.restore();
            sendParams.onPreflightFailure?.();
          },
        }),
        context: targetContext,
        // A failed send must not write its text into a composer another
        // conversation took over meanwhile.
        inputEditor: preserveComposer || ownsComposer ? editor : null,
        ...(messages ? { messages } : undefined),
        ...(branch && messages && { historyAtSend: branch.dbMessages }),
        onTopicCreated: hooks.onTopicCreated,
      })
      .catch((error) => {
        appContext.restore();
        throw error;
      });
    // A command that stores no message (`/compact`) leaves it for the next one
    if (appContext.selections.length > 0 && !accepted) appContext.restore();

    // ===== Hook: onAfterMessageCreate =====
    // Called after messages are created but before AI response is complete
    if (result && hooks.onAfterMessageCreate) {
      await hooks.onAfterMessageCreate({
        assistantMessageId: result.assistantMessageId,
        createdThreadId: result.createdThreadId,
        userMessageId: result.userMessageId,
      });
    }

    // ===== Hook: onAfterSendMessage =====
    if (hooks.onAfterSendMessage) {
      await hooks.onAfterSendMessage();
    }
  };
};
