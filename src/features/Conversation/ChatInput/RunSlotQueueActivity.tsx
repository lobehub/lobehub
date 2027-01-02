'use client';

import { agentDisplayName, type WaitingRunSlotRun } from '@lobechat/types';
import { Button, textStyles, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { saveDraft } from '@/features/ChatInput/draftStorage';
import { useScheduledRunWatch } from '@/hooks/useScheduledRunWatch';
import { aiAgentService } from '@/services/aiAgent';
import { messageService } from '@/services/message';
import { type ChatStoreState, useChatStore } from '@/store/chat';
import { operationSelectors, topicSelectors } from '@/store/chat/selectors';
import { messageMapKey, type MessageMapKeyInput } from '@/store/chat/utils/messageMapKey';
import { useFileStore } from '@/store/file';
import { shinyTextStyles } from '@/styles';
import { sx } from '@/styles/sx';

import { useAgentMeta } from '../hooks/useAgentMeta';
import {
  buildRestoredInput,
  type RestoredInput,
} from '../Messages/components/MessageActionBar/actions/buildRestoredInput';
import { useConversationStore, useConversationStoreApi } from '../store';
import { isOpStatusVisible } from './OpStatusTray/visibility';

const NARROW = '@container (max-width: 440px)';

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
  /**
   * Drop the attached card chrome so the queue row reads inline above a
   * collapsed or view-only composer (mirrors `OpStatusTray`'s `seamless` prop).
   */
  seamless?: boolean;
  /**
   * Square the top corners when another tray sits flush above this one in the
   * composer's floating stack.
   */
  topAttached?: boolean;
}

/**
 * Resolves the active `waiting_run_slot` metadata for a main-spine conversation
 * context, suppressing it whenever a live run or `runningOperation` marker has
 * already taken over so queue and running indicators never coexist.
 */
export const selectWaitingRunSlot =
  (context: MessageMapKeyInput | undefined) =>
  (s: ChatStoreState): WaitingRunSlotRun | undefined => {
    const topicId = context?.topicId;
    if (!context || !topicId || context.threadId) return undefined;
    const topic = topicSelectors.getTopicById(topicId)(s);
    const scheduledRun = topic?.metadata?.scheduledRun;
    if (topic?.status !== 'scheduled' || scheduledRun?.kind !== 'waiting_run_slot')
      return undefined;
    if (topic.metadata?.runningOperation) return undefined;
    if (isOpStatusVisible(context)(s) || operationSelectors.isInputLoadingByContext(context)(s))
      return undefined;
    return scheduledRun;
  };

const styles = stylex.create({
  bar: {
    containerType: 'inline-size',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
    minHeight: 34,
    paddingBlock: 6,
    paddingInlineStart: 14,
    paddingInlineEnd: 10,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorFillSecondary,
    borderBlockEndWidth: 0,
    borderBlockEndStyle: 'none',
    borderBlockEndColor: 'currentcolor',
    borderStartStartRadius: '12px',
    borderStartEndRadius: '12px',
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
  },
  barTopAttached: { borderStartStartRadius: 0, borderStartEndRadius: 0 },
  barSeamless: {
    minHeight: 28,
    paddingBlock: 4,
    paddingInline: 4,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderStartStartRadius: 0,
    borderStartEndRadius: 0,
    borderEndStartRadius: 0,
    borderEndEndRadius: 0,
    backgroundColor: 'transparent',
  },
  line: {
    display: 'inline-flex',
    flex: '1',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  label: {
    overflow: 'hidden',
    minWidth: 0,
    fontWeight: 500,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  labelFull: {
    display: { default: 'inline', [NARROW]: 'none' },
  },
  labelCompact: {
    display: { default: 'none', [NARROW]: 'inline' },
  },
  cancelButton: {
    flex: 'none',
    height: 22,
    paddingInline: 6,
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorTextSecondary,
  },
});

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
 * Concurrency-queue status tray docked flush on the composer inside the
 * floating tray stack (mirroring `OpStatusTray` before a run starts). Keeps the
 * waiting state visible even when the user's message scrolls out of view, with
 * a one-click cancel that restores the draft back into the editor.
 */
const RunSlotQueueActivity = memo<RunSlotQueueActivityProps>(
  ({ editor: editorOverride, onRestored, readOnly = false, seamless, topAttached }) => {
    const { t } = useTranslation('chat');
    const context = useConversationStore((s) => s.context);
    const agentId = context?.agentId;
    const topicId = context?.topicId;
    const threadId = context?.threadId;
    const conversationStoreApi = useConversationStoreApi();
    const agentMeta = useAgentMeta();
    const [cancelling, setCancelling] = useState(false);

    // Track whether the store still thinks this topic is waiting for a slot so
    // non-main surfaces (FloatingChatPanel, Portal, GoalChat, TopicChatDrawer)
    // also watch for automatic dispatch and self-heal stale `scheduled` rows.
    const rawWaitingTopicId = useChatStore((s) => {
      if (!topicId || threadId) return undefined;
      const topic = topicSelectors.getTopicById(topicId)(s);
      return topic?.status === 'scheduled' &&
        topic.metadata?.scheduledRun?.kind === 'waiting_run_slot'
        ? topicId
        : undefined;
    });
    useScheduledRunWatch(rawWaitingTopicId);

    const run = useChatStore(selectWaitingRunSlot(context));

    // If a live run already owns this conversation while topicDataMap still
    // holds a stale `scheduled` waiting_run_slot row, reconcile immediately so
    // sidebar indicators and composer gates clear without waiting for a poll.
    useEffect(() => {
      if (!rawWaitingTopicId || run) return;
      void useChatStore
        .getState()
        .syncScheduledTopicRun(rawWaitingTopicId)
        .catch(() => undefined);
    }, [rawWaitingTopicId, run]);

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
    const compactStatusText =
      run.scope === 'workspace'
        ? t('input.concurrencyLimit.queuedWorkspaceShort')
        : t('input.concurrencyLimit.queuedPersonalShort');
    const fullLabel = displayName ? `${displayName} · ${statusText}` : statusText;
    const compactLabel = displayName ? `${displayName} · ${compactStatusText}` : compactStatusText;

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
      <div
        data-testid={'run-slot-queue-activity'}
        {...stylex.props(
          styles.bar,
          topAttached && styles.barTopAttached,
          seamless && styles.barSeamless,
        )}
      >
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
          <span
            aria-label={fullLabel}
            role={'status'}
            title={fullLabel}
            {...stylex.props(styles.label)}
          >
            <span {...stylex.props(styles.labelFull)}>
              <span {...sx(shinyTextStyles.shinyText, textStyles.shiny)}>{fullLabel}</span>
            </span>
            <span aria-hidden {...stylex.props(styles.labelCompact)}>
              <span {...sx(shinyTextStyles.shinyText, textStyles.shiny)}>{compactLabel}</span>
            </span>
          </span>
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
