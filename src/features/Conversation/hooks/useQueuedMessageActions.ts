import { toast } from '@lobehub/ui';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { operationSelectors } from '@/store/chat/selectors';
import { sendQueuedMessagesNow } from '@/store/chat/slices/agentRun/actions/lifecycle/sendQueuedNow';
import {
  reclaimLocalSteer,
  withdrawLocalSteer,
} from '@/store/chat/slices/agentRun/actions/transports/hetero/localSteer';
import {
  isDeliveringQueuedMessage,
  type QueuedMessage,
  reconstructUploadFilesFromQueue,
} from '@/store/chat/slices/operation/types';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useFileStore } from '@/store/file';

import { putQueuedMessageInEditor } from '../ChatInput/utils';
import { useConversationStore } from '../store';
import { beginSteerTransition } from '../utils/steerTransition';

/** What the user can do with a queued follow-up, wherever it shows. */
export const useQueuedMessageActions = () => {
  const { t } = useTranslation('chat');
  const context = useConversationStore((s) => s.context);
  const getScrollElement = useConversationStore((s) => s.virtuaScrollMethods?.getScrollElement);
  const editor = useConversationStore((s) => s.editor);
  // The FULL context: a reduced agentId/groupId/topicId key would name the
  // wrong queue for thread / page / group_agent conversations.
  const contextKey = messageMapKey(context);

  const isSending = useChatStore((s) => !!s.sendingNow[contextKey]);
  const serverRunWithdraws = useChatStore(operationSelectors.isClaudeCodeServerRun(context));
  const dispatchChatUploadFileList = useFileStore((s) => s.dispatchChatUploadFileList);

  // Still queued: a run took it and the agent has not read it yet.
  // Gone: it already landed in the conversation.
  const toastAlreadyDelivered = useCallback(
    (id: string) => {
      const queued = useChatStore
        .getState()
        .queuedMessages[contextKey]?.find((message) => message.id === id);
      toast.info(
        t(
          queued && isDeliveringQueuedMessage(queued)
            ? 'inputQueue.alreadyDelivering'
            : 'inputQueue.alreadyDelivered',
        ),
      );
    },
    [contextKey, t],
  );

  const [withdrawing, setWithdrawing] = useState<{ action: 'delete' | 'edit'; id: string }>();
  const withdraw = useCallback(
    async (msg: QueuedMessage, action: 'delete' | 'edit') => {
      setWithdrawing({ action, id: msg.id });
      const taking =
        msg.localSteer === 'delivering'
          ? withdrawLocalSteer(msg.id)
          : useChatStore
              .getState()
              .withdrawQueuedMessage(
                contextKey,
                msg.id,
                serverRunWithdraws ? { cancelDelivery: true } : undefined,
              );
      const withdrawn = await taking
        .catch((error) => {
          console.error('[queuedMessage] withdrawing failed:', error);
          toast.error(t('inputQueue.withdrawFailed'));
          return undefined;
        })
        .finally(() => setWithdrawing(undefined));
      if (withdrawn === false) toastAlreadyDelivered(msg.id);
      return !!withdrawn;
    },
    [contextKey, serverRunWithdraws, t, toastAlreadyDelivered],
  );

  const remove = useCallback((msg: QueuedMessage) => withdraw(msg, 'delete'), [withdraw]);

  // Edit puts the text and the attached files back in the composer.
  const edit = useCallback(
    async (msg: QueuedMessage) => {
      if (!(await withdraw(msg, 'edit'))) return;
      if (editor) putQueuedMessageInEditor(editor, msg);
      editor?.focus();
      if (msg.filesPreview?.length) {
        const restored = reconstructUploadFilesFromQueue(msg.filesPreview);
        dispatchChatUploadFileList(contextKey, { files: restored, type: 'addFiles' });
      }
    },
    [contextKey, dispatchChatUploadFileList, editor, withdraw],
  );

  /**
   * Stop the running run and send these as the next turn; the rest of the queue
   * stays. One at a time per conversation: a second one would stop the turn the
   * first is starting. It is noted in the store, as the tray and the
   * conversation both offer it, until the message is in the conversation; the
   * send itself can last as long as the run it starts.
   */
  const sendNow = useCallback(
    async (msgs: QueuedMessage[], source?: HTMLElement) => {
      const { setSendingNow, withdrawQueuedMessage } = useChatStore.getState();
      if (msgs.length === 0 || useChatStore.getState().sendingNow[contextKey]) return;
      const transition =
        source && beginSteerTransition(getScrollElement?.() ?? null, source, msgs[0].id);
      setSendingNow(contextKey, msgs);
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        transition?.finish();
        // A later one may have started since this send was accepted.
        if (useChatStore.getState().sendingNow[contextKey]?.[0]?.id === msgs[0].id)
          setSendingNow(contextKey);
      };

      try {
        const outcome = await sendQueuedMessagesNow({
          context,
          contextKey,
          getChat: useChatStore.getState,
          msgs,
          onAccepted: settle,
          onPreview: transition?.onPreview,
          withdraw: async (msg, stopped) => {
            const queued = useChatStore
              .getState()
              .queuedMessages[contextKey]?.find((message) => message.id === msg.id);
            if (queued?.localSteer === 'delivering')
              return stopped ? reclaimLocalSteer(msg.id) : withdrawLocalSteer(msg.id);
            return withdrawQueuedMessage(contextKey, msg.id);
          },
        });
        if (outcome === 'delivered') toastAlreadyDelivered(msgs[0].id);
      } catch (error) {
        console.error('[queuedMessage] sending now failed:', error);
        toast.error(t('inputQueue.sendNowFailed'));
      } finally {
        settle();
      }
    },
    [context, contextKey, getScrollElement, t, toastAlreadyDelivered],
  );

  return { edit, isSending, remove, sendNow, withdrawing };
};
