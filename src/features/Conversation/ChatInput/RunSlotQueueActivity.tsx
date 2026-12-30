'use client';

import { agentDisplayName } from '@lobechat/types';
import { Button, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { saveDraft } from '@/features/ChatInput/draftStorage';
import { aiAgentService } from '@/services/aiAgent';
import { messageService } from '@/services/message';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { useFileStore } from '@/store/file';

import { useAgentMeta } from '../hooks/useAgentMeta';
import {
  buildRestoredInput,
  type RestoredInput,
} from '../Messages/components/MessageActionBar/actions/buildRestoredInput';
import { useConversationStore, useConversationStoreApi } from '../store';

export interface RunSlotQueueActivityProps {
  /**
   * Optional editor override for custom composers (such as the Task topic
   * drawer's `FeedbackInput`) that own a local editor instead of registering
   * one with `ConversationStore`.
   */
  editor?: any | null;
  /**
   * Invoked after cancelling a queued run restores draft content, letting
   * custom composers sync local editor state or expand a collapsed input.
   */
  onRestored?: (restored: RestoredInput | undefined) => void;
  /** Hide the cancel button on view-only surfaces. */
  readOnly?: boolean;
}

const blink = stylex.keyframes({
  '0%, 80%, 100%': { opacity: 0.25 },
  '40%': { opacity: 1 },
});

const styles = stylex.create({
  bar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
    minHeight: 24,
    paddingBlockStart: 0,
    paddingBlockEnd: 6,
    paddingInline: 4,
  },
  line: {
    display: 'inline-flex',
    flex: '1',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorTextSecondary,
  },
  label: {
    overflow: 'hidden',
    minWidth: 0,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  dots: {
    display: 'inline-flex',
    flex: 'none',
    gap: 3,
    alignItems: 'center',
  },
  typingDot: {
    width: 4,
    height: 4,
    borderRadius: '50%',
    backgroundColor: 'currentcolor',
    animationName: {
      'default': blink,
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    animationDuration: '1.2s',
    animationIterationCount: 'infinite',
  },
  delay: (index: number) => ({ animationDelay: `${index * 160}ms` }),
  cancelButton: {
    flex: 'none',
    height: 24,
    paddingInline: 6,
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorTextSecondary,
  },
});

const TypingDots = () => (
  <span aria-hidden {...stylex.props(styles.dots)}>
    {[0, 1, 2].map((index) => (
      <span key={index} {...stylex.props(styles.typingDot, styles.delay(index))} />
    ))}
  </span>
);

const toPlainTextDraftJson = (text: string): Record<string, unknown> => ({
  root: {
    children: text.split('\n').map((line) => ({
      children: line
        ? [
            {
              detail: 0,
              format: 0,
              mode: 'normal',
              style: '',
              text: line,
              type: 'text',
              version: 1,
            },
          ]
        : [],
      direction: null,
      format: '',
      indent: 0,
      textFormat: 0,
      textStyle: '',
      type: 'paragraph',
      version: 1,
    })),
    direction: null,
    format: '',
    indent: 0,
    type: 'root',
    version: 1,
  },
});

/**
 * Concurrency-queue status line docked above the composer, mirroring Channel's
 * `ReplyActivity` typing strip. Keeps the waiting state visible even when the
 * user's message scrolls out of view, with a one-click cancel that restores the
 * draft back into the editor.
 */
const RunSlotQueueActivity = memo<RunSlotQueueActivityProps>(
  ({ editor: editorOverride, onRestored, readOnly = false }) => {
    const { t } = useTranslation('chat');
    const [agentId, topicId, threadId] = useConversationStore((s) => [
      s.context?.agentId,
      s.context?.topicId,
      s.context?.threadId,
    ]);
    const conversationStoreApi = useConversationStoreApi();
    const agentMeta = useAgentMeta();
    const [cancelling, setCancelling] = useState(false);

    const run = useChatStore((s) => {
      if (!topicId || threadId) return;
      const topic = topicSelectors.getTopicById(topicId)(s);
      const scheduledRun = topic?.metadata?.scheduledRun;
      if (topic?.status !== 'scheduled' || scheduledRun?.kind !== 'waiting_run_slot') return;
      return scheduledRun;
    });
    const hasPendingMessage = useConversationStore((s) => {
      const targetId = run?.userMessageId;
      if (!targetId) return true;
      return (s.dbMessages ?? []).some((message) => message.id === targetId);
    });

    if (!run || !topicId) return null;

    const displayName = agentDisplayName(agentMeta);
    const statusText =
      run.scope === 'workspace'
        ? t('input.concurrencyLimit.queuedWorkspace')
        : t('input.concurrencyLimit.queuedPersonal');
    const label = displayName ? `${displayName} · ${statusText}` : statusText;

    const handleCancel = async () => {
      const preCancelState = conversationStoreApi.getState();
      const originContext = preCancelState.context;
      const originContextKey = messageMapKey(originContext);
      const originDbMessages = preCancelState.dbMessages ?? [];
      const preCancelMessage = run.userMessageId
        ? originDbMessages.find((message) => message.id === run.userMessageId)
        : undefined;
      if (run.userMessageId && !preCancelMessage) return;

      setCancelling(true);
      try {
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
          const latestState = conversationStoreApi.getState();
          const sameConversation =
            !!latestState.context && messageMapKey(latestState.context) === originContextKey;
          const effectiveMessages = sameConversation
            ? (latestState.dbMessages ?? [])
            : originDbMessages;
          const activeEditor = editorOverride !== undefined ? editorOverride : latestState.editor;
          const userMessageId = outcome.userMessageId;
          const pendingMessage =
            (userMessageId
              ? effectiveMessages.find((message) => message.id === userMessageId)
              : undefined) ?? preCancelMessage;
          const restored = pendingMessage ? buildRestoredInput(pendingMessage) : undefined;
          const isOnlyMessage =
            !originContext.threadId &&
            effectiveMessages.length === 1 &&
            effectiveMessages[0]?.id === userMessageId;
          const targetContextKey = isOnlyMessage
            ? messageMapKey({ ...originContext, topicId: null })
            : originContextKey;

          if (restored) {
            if (sameConversation && activeEditor) {
              if (restored.editorData) {
                activeEditor.setJSONState(restored.editorData);
              } else if (restored.markdown) {
                activeEditor.setDocument('markdown', restored.markdown);
              }

              if (restored.editorData || restored.markdown) {
                if (isOnlyMessage) {
                  saveDraft(targetContextKey, activeEditor.getJSONState());
                } else {
                  latestState.updateInputMessage(restored.markdown);
                  activeEditor.focus();
                }
              }
            } else if (!sameConversation) {
              const draftJson =
                restored.editorData ??
                (restored.markdown ? toPlainTextDraftJson(restored.markdown) : undefined);
              if (draftJson) saveDraft(targetContextKey, draftJson);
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
            if (sameConversation && restored?.markdown) {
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
            if (userMessageId) {
              if (sameConversation) {
                await latestState.deleteMessage(userMessageId);
              } else {
                await messageService.removeMessage(userMessageId, originContext);
              }
            }
            await Promise.all([
              chatStore.refreshTopic().catch(() => undefined),
              chatStore.refreshTopicDetail(topicId, true).catch(() => undefined),
            ]);
          }
          if (sameConversation) onRestored?.(restored);
          toast.success(t('input.concurrencyLimit.cancelled'));
        }
      } catch (error) {
        console.error('[RunSlotQueueActivity] cancel queued run failed', error);
        toast.error(t('input.concurrencyLimit.cancelFailed'));
      } finally {
        setCancelling(false);
      }
    };

    return (
      <div data-testid={'run-slot-queue-activity'} {...stylex.props(styles.bar)}>
        <span {...stylex.props(styles.line)}>
          <AgentAvatar
            agentId={agentId}
            avatar={agentMeta.avatar}
            background={agentMeta.backgroundColor}
            name={displayName}
            shape={'circle'}
            size={16}
            title={displayName}
          />
          <span role={'status'} title={label} {...stylex.props(styles.label)}>
            {label}
          </span>
          <TypingDots />
        </span>
        {!readOnly && !run.claim && (
          <Button
            {...stylex.props(styles.cancelButton)}
            disabled={!hasPendingMessage}
            loading={cancelling}
            size={'small'}
            variant={'ghost'}
            onClick={handleCancel}
          >
            {t('input.concurrencyLimit.cancelQueue')}
          </Button>
        )}
      </div>
    );
  },
);

RunSlotQueueActivity.displayName = 'RunSlotQueueActivity';

export default RunSlotQueueActivity;
