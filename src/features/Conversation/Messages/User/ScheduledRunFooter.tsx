'use client';

import { ActionIcon, Button, cssVar, Flexbox, Icon, Text, toast } from '@lobehub/ui';
import dayjs from 'dayjs';
import { BanIcon, ClockIcon, LoaderCircleIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { saveDraft } from '@/features/ChatInput/draftStorage';
import { aiAgentService } from '@/services/aiAgent';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useFileStore } from '@/store/file';

import { useConversationStore, useConversationStoreApi } from '../../store';
import { buildRestoredInput } from '../components/MessageActionBar/actions/buildRestoredInput';

interface ScheduledRunFooterProps {
  id: string;
}

/**
 * Pending-run footer under the user bubble a deferred run is parked on.
 *
 * A `delayed_start` persists its prompt as a real user message and points
 * `scheduledRun.userMessageId` at it, so the promise ("this will run at …") is
 * shown exactly where the user left it, with the way out attached. Deliberately
 * unboxed and muted — it is a quiet status line under the message, not an alert
 * demanding attention. Renders nothing for any other message.
 */
const ScheduledRunFooter = memo<ScheduledRunFooterProps>(({ id }) => {
  const { t } = useTranslation('chat');
  const { t: tDevice } = useTranslation('device');
  const { t: tCommon } = useTranslation('common');
  const topicId = useConversationStore((s) => s.context.topicId);
  const [cancelling, setCancelling] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const run = useChatStore((s) => {
    if (!topicId) return;
    const topic = topicSelectors.getTopicById(topicId)(s);
    const scheduledRun = topic?.metadata?.scheduledRun;
    if (!scheduledRun || scheduledRun.userMessageId !== id) return;
    if (
      topic.status === 'scheduled' ||
      (topic.status === 'failed' &&
        scheduledRun.kind === 'worktree_start' &&
        scheduledRun.error !== undefined)
    )
      return scheduledRun;
  });

  const conversationStoreApi = useConversationStoreApi();
  const cancelScheduledRun = useConversationStore((s) => s.cancelScheduledRun);
  const cancelWaitingRunSlot = async () => {
    if (!topicId) return;
    setCancelling(true);
    try {
      const { context, dbMessages, deleteMessage, editor, updateInputMessage } =
        conversationStoreApi.getState();
      const outcome = await aiAgentService.cancelQueuedRun(topicId);
      const chatStore = useChatStore.getState();
      if (outcome.status === 'busy') {
        toast.info(t('input.concurrencyLimit.cancelTooLate'));
        await Promise.all([
          chatStore.refreshTopic().catch(() => undefined),
          chatStore.refreshTopicDetail(topicId, true).catch(() => undefined),
        ]);
        return;
      }
      if (outcome.status === 'cancelled') {
        const userMessageId = outcome.userMessageId;
        const pendingMessage = userMessageId
          ? dbMessages.find((message) => message.id === userMessageId)
          : undefined;
        const restored = pendingMessage ? buildRestoredInput(pendingMessage) : undefined;
        // Isolation threads exclude inherited parent-topic messages from `dbMessages`,
        // so only delete a single-message topic when cancelling on the main spine.
        const isOnlyMessage =
          !context.threadId && dbMessages.length === 1 && dbMessages[0]?.id === userMessageId;
        const targetContextKey = isOnlyMessage
          ? messageMapKey({ ...context, topicId: null })
          : messageMapKey(context);

        if (restored && editor) {
          if (restored.editorData) {
            editor.setJSONState(restored.editorData);
          } else if (restored.markdown) {
            editor.setDocument('markdown', restored.markdown);
          }

          if (restored.editorData || restored.markdown) {
            if (isOnlyMessage) {
              saveDraft(targetContextKey, editor.getJSONState());
            } else {
              updateInputMessage(restored.markdown);
              editor.focus();
            }
          }
        }

        if (restored?.files.length) {
          const fileStore = useFileStore.getState();
          fileStore.clearChatUploadFileList(targetContextKey);
          fileStore.dispatchChatUploadFileList(targetContextKey, {
            files: restored.files,
            type: 'addFiles',
          });
        }

        if (isOnlyMessage) {
          await chatStore.removeTopic(topicId);
          // Sync ConversationStore's inputMessage after the topic switch so the
          // restored draft is immediately sendable without waiting for an edit.
          if (restored?.markdown) {
            conversationStoreApi.getState().updateInputMessage(restored.markdown);
          }
        } else {
          const currentTopic = topicSelectors.getTopicById(topicId)(chatStore);
          if (currentTopic) {
            chatStore.internal_dispatchTopic({
              id: topicId,
              type: 'updateTopic',
              value: {
                metadata: { ...currentTopic.metadata, scheduledRun: null },
                status: 'active',
              },
            });
          }
          if (userMessageId) await deleteMessage(userMessageId);
          await Promise.all([
            chatStore.refreshTopic().catch(() => undefined),
            chatStore.refreshTopicDetail(topicId, true).catch(() => undefined),
          ]);
        }
        toast.success(t('input.concurrencyLimit.cancelled'));
      }
    } catch (error) {
      console.error('[ScheduledRunFooter] cancel queued run failed', error);
      toast.error(t('input.concurrencyLimit.cancelFailed'));
    } finally {
      setCancelling(false);
    }
  };
  const cancelWorktree = async () => {
    if (!topicId) return;
    setCancelling(true);
    try {
      const outcome = await aiAgentService.cancelWorktreeTurn(topicId);
      if (outcome === 'cancelled') {
        toast.success(tDevice('workingDirectory.worktreeSendCancelled'));
      } else {
        toast.info(tDevice('workingDirectory.worktreeCancelTooLate'));
      }
      await useChatStore
        .getState()
        .refreshTopicDetail(topicId, true)
        .catch((error) => {
          console.error('[ScheduledRunFooter] refresh after cancellation failed', error);
        });
    } catch (error) {
      console.error('[ScheduledRunFooter] cancel worktree send failed', error);
      toast.error(tDevice('workingDirectory.worktreeCancelFailed'));
    } finally {
      setCancelling(false);
    }
  };

  const retryWorktree = async () => {
    if (!topicId) return;
    setRetrying(true);
    try {
      await aiAgentService.retryWorktreeTurn(topicId);
      await useChatStore.getState().refreshTopicDetail(topicId, true);
    } catch (error) {
      console.error('[ScheduledRunFooter] retry worktree failed', error);
      toast.error(tDevice('workingDirectory.worktreeCreateFailed'));
    } finally {
      setRetrying(false);
    }
  };

  if (run?.kind === 'worktree_start') {
    if (run.error !== undefined) {
      return (
        <Flexbox horizontal justify={'flex-end'}>
          <AsyncError
            align={'start'}
            description={''}
            details={run.error}
            variant={'inline'}
            action={
              run.retryable && (
                <Button loading={retrying} size={'small'} variant={'ghost'} onClick={retryWorktree}>
                  {tCommon('retry')}
                </Button>
              )
            }
            title={
              <Text as={'span'} type={'danger'}>
                {tDevice('workingDirectory.worktreeCreateFailed')}
              </Text>
            }
          />
        </Flexbox>
      );
    }

    return (
      <Flexbox
        horizontal
        align={'center'}
        gap={6}
        justify={'flex-end'}
        paddingBlock={4}
        style={{ fontSize: 12 }}
      >
        <Icon spin icon={LoaderCircleIcon} />
        <Text role={'status'} style={{ fontSize: 12 }} type={'secondary'}>
          {run.waitingForDevice
            ? tDevice('workingDirectory.worktreeWaitingForDevice')
            : tDevice('workingDirectory.preparingWorktree')}
        </Text>
        {!run.claim && (
          <Button loading={cancelling} size={'small'} variant={'ghost'} onClick={cancelWorktree}>
            {tDevice('workingDirectory.cancelWorktreeSend')}
          </Button>
        )}
      </Flexbox>
    );
  }
  if (run?.kind === 'waiting_run_slot') {
    return (
      <Flexbox
        horizontal
        align={'center'}
        gap={6}
        justify={'flex-end'}
        paddingBlock={4}
        style={{ fontSize: 12 }}
      >
        <Icon spin icon={LoaderCircleIcon} style={{ color: cssVar.colorTextQuaternary }} />
        <Text role={'status'} style={{ fontSize: 12 }} type={'secondary'}>
          {run.scope === 'workspace'
            ? t('input.concurrencyLimit.queuedWorkspace')
            : t('input.concurrencyLimit.queuedPersonal')}
        </Text>
        {!run.claim && (
          <Button
            loading={cancelling}
            size={'small'}
            variant={'ghost'}
            onClick={cancelWaitingRunSlot}
          >
            {t('input.concurrencyLimit.cancelQueue')}
          </Button>
        )}
      </Flexbox>
    );
  }
  if (run?.kind !== 'delayed_start') return null;

  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={4}
      justify={'flex-end'}
      paddingBlock={4}
      style={{ fontSize: 12 }}
    >
      <Icon icon={ClockIcon} style={{ color: cssVar.colorTextQuaternary }} />
      <Text style={{ fontSize: 12 }} type={'secondary'}>
        {t('input.schedule.pending', { time: dayjs(run.runAt).format('MM-DD HH:mm') })}
      </Text>
      <ActionIcon
        icon={BanIcon}
        size={'small'}
        title={t('input.schedule.cancel')}
        onClick={() => void cancelScheduledRun()}
      />
    </Flexbox>
  );
});

ScheduledRunFooter.displayName = 'ScheduledRunFooter';

export default ScheduledRunFooter;
