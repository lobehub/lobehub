'use client';

import { type VoiceMessageRecording } from '@lobechat/types';
import { type SlashOptions } from '@lobehub/editor';
import {
  type ChatInputActionsProps,
  type ChatInputProps as EditorChatInputProps,
} from '@lobehub/editor/react';
import { Flexbox } from '@lobehub/ui';
import { type ReactNode } from 'react';
import { memo, useCallback, useEffect, useMemo, useRef } from 'react';

import {
  getBusinessChatInputSendAreaPrefix,
  useBusinessChatInputAlerts,
} from '@/business/client/hooks/useBusinessChatInputSendAreaPrefix';
import type { ActionKeys, ChatInputFeature } from '@/features/ChatInput';
import { ChatInputProvider, DesktopChatInput } from '@/features/ChatInput';
import { TurnContextTrigger } from '@/features/ChatInput/ActionBar/Token/turnContextTrigger';
import {
  needsSendTimeGit,
  prepareComposerGitSend,
  snapshotDraftGit,
} from '@/features/ChatInput/ControlBar/DraftGit';
import {
  type SendButtonHandler,
  type SendButtonProps,
} from '@/features/ChatInput/store/initialState';
import dynamic from '@/libs/next/dynamic';
import { useAgentStore } from '@/store/agent';
import { chatConfigByIdSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { operationSelectors, topicSelectors } from '@/store/chat/selectors';
import { selectCurrentTurnTodosFromMessages } from '@/store/chat/slices/message/selectors/dbMessage';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';
import { fileChatSelectors, useFileStore } from '@/store/file';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';

import WideScreenContainer from '../../WideScreenContainer';
import { usePendingInterventions } from '../hooks/usePendingInterventions';
import { useQueueView } from '../hooks/useQueueView';
import { useRecoverClientMcpSteps } from '../hooks/useRecoverClientMcpSteps';
import InterventionBar from '../InterventionBar';
import { McpElicitationConnectionError } from '../InterventionBar/McpElicitationForm';
import {
  dataSelectors,
  messageStateSelectors,
  useConversationStore,
  useConversationStoreApi,
} from '../store';
import TodoProgress from '../TodoProgress';
import IdleCacheNotice from './IdleCacheNotice';
import InputCompletionErrorAlert from './InputCompletionErrorAlert';
import LinkedGoalTray from './LinkedGoalTray';
import { registerConversationInput } from './mountedInputs';
import OpStatusTray from './OpStatusTray';
import { isOpStatusVisible } from './OpStatusTray/visibility';
import QueueTray from './QueueTray';
import RunSlotQueueActivity, { selectWaitingRunSlot } from './RunSlotQueueActivity';
import { sendComposerDraft } from './sendComposerDraft';
import SendErrorAlert from './SendErrorAlert';
import { sendVoiceMessage } from './sendVoiceMessage';
import { transcribeVoiceMessage } from './transcribeVoiceMessage';
import { useConversationChatInputUiState } from './useConversationChatInputUiState';
import { useRestoreServerQueue } from './useRestoreServerQueue';
import { useThreadRun } from './useThreadRun';
import { useTurnContextCommand } from './useTurnContextCommand';
import {
  createSendPreflightGate,
  doesFollowUpWaitForRunEnd,
  getContextWindow,
  getConversationSendButtonProps,
  isLocalHeteroRunInContext,
  toChatInputMessages,
} from './utils';
import {
  canSendVoiceMessage,
  isVoiceMessageTranscribed,
  useCanSendVoiceMessage,
} from './voiceMessageCapability';

/** Max recent messages to feed into auto-complete context (≈10 conversation turns) */
const MAX_CONTEXT_MESSAGES = 25;

export interface ChatInputProps {
  /**
   * Custom style for the action bar container
   */
  actionBarStyle?: React.CSSProperties;
  /**
   * Whether to allow fullscreen expand button
   */
  allowExpand?: boolean;
  /**
   * Custom children to render instead of default Desktop component.
   * Use this to add custom UI like error alerts, MessageFromUrl, etc.
   */
  children?: ReactNode;
  /**
   * Render the editor as a single-row strip by dropping the action bar footer.
   * Send still works through Enter; pair with `showControlBar={false}` to also
   * drop the control bar. Defaults to false — other chat surfaces stay untouched.
   */
  compact?: boolean;
  /**
   * Custom node to render in place of the default ControlBar
   * (Local/Cloud/Approval). When provided, replaces the default bar.
   */
  controlBarSlot?: ReactNode;
  /**
   * Suppress the followUp placeholder variant (e.g. onboarding has no
   * follow-up design). When true, placeholder stays in default variant.
   */
  disableFollowUpVariant?: boolean;
  /**
   * Disable enqueuing follow-up messages while the agent is streaming.
   * Hides the QueueTray and gates handleSend so Enter does not enqueue.
   */
  disableQueue?: boolean;
  /**
   * Externally force the send action off, regardless of input content. Grays
   * out the send button and gates handleSend so Enter can't send either. Used
   * by host surfaces that are temporarily read-only (e.g. the Page Agent when
   * another member holds the page edit lock).
   */
  disableSend?: boolean;
  /**
   * Extra action items to append to the ActionBar
   */
  extraActionItems?: ChatInputActionsProps['items'];
  /**
   * Chat input capability switches. Omitted capabilities keep the default enabled state.
   */
  feature?: ChatInputFeature;
  /**
   * Props forwarded to the editor's input container (e.g. a smaller default height)
   */
  inputContainerProps?: EditorChatInputProps;
  /**
   * Swap the action bar and send area for skeleton placeholders while
   * the underlying agent/session config is still hydrating. The editor
   * itself stays usable.
   */
  isConfigLoading?: boolean;
  /**
   * Left action buttons configuration
   */
  leftActions?: ActionKeys[];
  /**
   * Custom left content to replace the default ActionBar entirely
   */
  leftContent?: ReactNode;
  /**
   * Mention items for @ mentions (for group chat)
   */
  mentionItems?: SlashOptions['items'];
  /**
   * Blocking notices (device offline, cloud not configured, …). They ride at the
   * top of the composer's floating stack — above the run-status / queue / todo
   * trays, which stay next to the input they annotate, and on the same inline
   * edges as those trays so the stack reads as one column. Rendered as a sibling
   * above `ChatInput` instead, a notice would be covered by those trays, since
   * the stack floats upward from the top of this column.
   */
  notices?: ReactNode;
  /**
   * Callback when editor instance is ready
   */
  onEditorReady?: (editor: any) => void;
  /**
   * Right action buttons configuration
   */
  rightActions?: ActionKeys[];
  /**
   * Custom content to render before the SendArea (right side of action bar)
   */
  sendAreaPrefix?: ReactNode;
  /**
   * Custom send button props override
   */
  sendButtonProps?: Partial<SendButtonProps>;
  /**
   * Whether to show the control bar (Local/Cloud/Auto Approve)
   */
  showControlBar?: boolean;
  /**
   * Remove a small margin when placed adjacent to the ChatList
   */
  skipScrollMarginWithList?: boolean;
}

/**
 * ChatInput component for Conversation
 *
 * Uses ConversationStore for state management instead of global ChatStore.
 * Reuses the UI components from @/features/ChatInput.
 */
const ChatInput = memo<ChatInputProps>(
  ({
    actionBarStyle,
    allowExpand,
    compact = false,
    disableFollowUpVariant,
    disableQueue,
    disableSend,
    feature,
    inputContainerProps,
    leftActions = [],
    leftContent,
    rightActions = [],
    children,
    extraActionItems,
    isConfigLoading = false,
    mentionItems,
    notices,
    controlBarSlot,
    sendAreaPrefix,
    sendButtonProps: customSendButtonProps,
    showControlBar = true,
    onEditorReady,
    skipScrollMarginWithList,
  }) => {
    useRecoverClientMcpSteps();
    // ConversationStore state
    const storeApi = useConversationStoreApi();
    const dbMessages = useConversationStore(dataSelectors.dbMessages);
    const context = useConversationStore((s) => s.context);
    const contextKey = useMemo(() => messageMapKey(context), [context]);
    useRestoreServerQueue(context, !disableQueue);
    const canRecordVoiceMessage = useCanSendVoiceMessage(context);
    // The composer's controls must resolve their topic from THIS conversation,
    // not the global `activeTopicId`: a page copilot embedded next to another
    // chat runs with `topicId: null` while the outer chat's topic is still the
    // global one (see PageAgentProvider). `null` is meaningful — it means "this
    // conversation has no topic" — so it is passed through as-is.
    const [agentId, topicId, inputMessage, sendMessage, stopGenerating] = useConversationStore(
      (s) => [
        s.context.agentId,
        s.context.topicId ?? null,
        s.inputMessage,
        s.sendMessage,
        s.stopGenerating,
      ],
    );
    const [enableHistoryCount, historyCount] = useAgentStore((s) => [
      chatConfigByIdSelectors.getEnableHistoryCountById(agentId || '')(s),
      chatConfigByIdSelectors.getHistoryCountById(agentId || '')(s),
    ]);
    const chatInputMessages = useMemo(() => toChatInputMessages(dbMessages), [dbMessages]);
    const contextWindow = useMemo(
      () =>
        getContextWindow(dbMessages, {
          enableHistoryCount,
          historyCount,
        }),
      [dbMessages, enableHistoryCount, historyCount],
    );
    const getMessages = useCallback(
      () => chatInputMessages.slice(-MAX_CONTEXT_MESSAGES),
      [chatInputMessages],
    );
    const updateInputMessage = useConversationStore((s) => s.updateInputMessage);
    const setEditor = useConversationStore((s) => s.setEditor);
    const unregisterInputRef = useRef<() => void>(undefined);
    const setChatInputOverlayHeight = useConversationStore((s) => s.setChatInputOverlayHeight);

    // Observe the floating overlay's height (TodoProgress + QueueTray) and
    // publish it so the ChatList container can reserve matching bottom
    // padding — keeps the overlay floating without occluding chat content.
    const overlayRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
      const node = overlayRef.current;
      if (!node) return;
      const observer = new ResizeObserver(([entry]) => {
        setChatInputOverlayHeight(Math.round(entry.contentRect.height));
      });
      observer.observe(node);
      return () => {
        observer.disconnect();
        setChatInputOverlayHeight(0);
      };
    }, [setChatInputOverlayHeight]);

    // Loading state from ConversationStore (bridged from ChatStore)
    const isInputQueueBlocked = useChatStore((s) =>
      operationSelectors.isInputLoadingByContext(context)(s),
    );
    const isSendDispatchPending = useChatStore((s) =>
      operationSelectors.isSendDispatchPendingByContext(context)(s),
    );
    const hasWaitingRunSlot = useChatStore((s) => Boolean(selectWaitingRunSlot(context)(s)));
    const isWorktreePending = useChatStore((s) => {
      if (selectWaitingRunSlot(context)(s)) return true;
      const topic = topicId ? topicSelectors.getTopicById(topicId)(s) : undefined;
      return (
        topic?.status === 'scheduled' && topic.metadata?.scheduledRun?.kind === 'worktree_start'
      );
    });

    const pendingInterventions = usePendingInterventions();
    const hasPendingInterventions = pendingInterventions.length > 0;

    // Send message error from ConversationStore
    const sendMessageErrorMsg = useConversationStore(messageStateSelectors.sendMessageError);
    const clearSendMessageError = useChatStore((s) => s.clearSendMessageError);

    // File store - for UI state only (disabled button, etc.)
    const fileList = useFileStore(fileChatSelectors.chatUploadFileList(contextKey));
    const contextList = useFileStore(fileChatSelectors.chatContextSelections(contextKey));

    // Queue state
    // Follow-ups that join the running turn show in the conversation, not here.
    const hasQueuedMessages = useQueueView().tray.length > 0;

    // Detect whether TodoProgress will render (mirrors its own gating) so we
    // can square the top corners of OpStatusTray when it sits flush below.
    const hasTodos = (selectCurrentTurnTodosFromMessages(dbMessages)?.items.length ?? 0) > 0;

    // Detect whether OpStatusTray will render so LinkedGoalTray — which sits flush
    // below it — can square its top corners and merge with the status strip instead
    // of showing a seam, and the send area can drop its duplicate running spinner.
    const hasOpStatus = useChatStore(isOpStatusVisible(context));

    // A run known to take no message mid-run keeps every follow-up in the tray until
    // it ends, unless "restart agents that can't steer" stops it for the message.
    // While a runtime-dependent run's capability is still unknown, follow the user's
    // setting instead of assuming it can't steer.
    const restartUnsteerableRun = useUserStore(userGeneralSettingsSelectors.restartUnsteerableRun);
    // So does a message ahead of it that waits, or an attachment/selection on a
    // local CLI run whose live-steer pump only takes plain text.
    const followUpBehavior = useUserStore(userGeneralSettingsSelectors.followUpBehavior);
    const hasDraftAttachments = fileList.length > 0 || contextList.length > 0;
    const followUpWaitsForRunEnd = useChatStore((s) =>
      doesFollowUpWaitForRunEnd({
        followUpBehavior,
        hasDraftAttachments,
        isLocalHeteroRun: isLocalHeteroRunInContext(context)(s),
        queuedMessages: operationSelectors.getQueuedMessages(context)(s),
        restartUnsteerableRun,
        steerUnsupported: operationSelectors.isRunSteerUnsupported(context)(s),
      }),
    );

    // Computed state
    const isInputEmpty = !inputMessage.trim() && fileList.length === 0 && contextList.length === 0;
    const { placeholderVariant, showSendWhileGenerating, showStopButton } =
      useConversationChatInputUiState({ disableFollowUpVariant, disableQueue, isInputEmpty });
    // Input stays enabled during agent execution — messages are queued.
    // When disableQueue is set (e.g. onboarding), block sending while loading.
    // disableSend hard-blocks regardless of content (host surface is read-only).
    // Uploads in flight do not block: the message is sent while they finish, or
    // queued until they settle (see `shouldQueueSendWhileUploading`).
    const disabled =
      isInputEmpty || isWorktreePending || (!!disableQueue && isInputQueueBlocked) || !!disableSend;

    // `disabled` above lags the editor: `inputMessage` mirrors content through
    // the editor's debounced onChange, so a fast type→Enter arrives while the
    // mirror still reads empty and the send would be silently dropped. Gate
    // Enter/click on live state instead — handleSend re-validates all of these
    // at trigger time, so this only mirrors the visual disabled semantics.
    const customDisabled = customSendButtonProps?.disabled;
    const resolveSendBlocked = useCallback(() => {
      if (disableSend || isWorktreePending) return true;

      const { context: liveContext, editor } = storeApi.getState();
      const liveContextKey = messageMapKey(liveContext);
      const fileStore = useFileStore.getState();
      if (customDisabled !== undefined) return customDisabled;

      if (
        disableQueue &&
        operationSelectors.isInputLoadingByContext(liveContext)(useChatStore.getState())
      )
        return true;

      const hasText = String(editor?.getMarkdownContent?.() || '').trim().length > 0;
      const hasFiles = fileChatSelectors.chatUploadFileList(liveContextKey)(fileStore).length > 0;
      const hasContextSelections =
        fileChatSelectors.chatContextSelections(liveContextKey)(fileStore).length > 0;
      return !hasText && !hasFiles && !hasContextSelections;
    }, [customDisabled, disableQueue, disableSend, isWorktreePending, storeApi]);
    /**
     * Cmd/Ctrl+Enter sends with the opposite Follow-up behavior while a run is
     * going here (the send would wait behind it). With nothing running the key
     * breaks the line as before.
     */
    const resolveAlternateSend = useCallback(() => {
      const { context: liveContext } = storeApi.getState();
      return operationSelectors.isInputLoadingByContext(liveContext)(useChatStore.getState());
    }, [storeApi]);
    /**
     * Uploads still running at Send: the message normally goes out at once and shows
     * in the conversation from the local previews while they finish. These sends
     * keep the composer until the uploads settle instead:
     * - a scheduled send, which persists the files' ids up front;
     * - a send with a send-time git step (a branch pick or a new worktree), which
     *   may ask for confirmation before the composer may be cleared;
     * - a send while the conversation is busy, which joins the queue tray anyway.
     */
    const shouldQueueSendWhileUploading = useCallback(
      ({ editorData }: { editorData?: Record<string, any> }) => {
        const { context: liveContext, scheduledSendAt } = storeApi.getState();
        if (scheduledSendAt) return true;
        if (needsSendTimeGit(snapshotDraftGit(liveContext, editorData))) return true;

        return operationSelectors.isInputLoadingByContext(liveContext)(useChatStore.getState());
      },
      [storeApi],
    );
    const businessAlerts = useBusinessChatInputAlerts();
    const businessSendAreaPrefix = getBusinessChatInputSendAreaPrefix(sendAreaPrefix);
    const sendGate = useMemo(createSendPreflightGate, []);
    const {
      close: closeBudget,
      intercept: inspectContext,
      open: openBudget,
      visible: showBudget,
    } = useTurnContextCommand(context, contextKey);
    useThreadRun(context);

    // Send handler - the composer's draft as it was when Send was pressed
    const handleSend: SendButtonHandler = useCallback(
      async (params) => {
        if (inspectContext(params)) return;
        // Host surface is read-only (e.g. page locked) — block Enter too, not
        // just the grayed-out button.
        if (disableSend || isWorktreePending) return;

        // Onboarding-style surfaces opt out of message queuing — pressing Enter
        // while the agent is streaming should be a no-op rather than enqueue.
        if (disableQueue && isInputQueueBlocked) return;

        await sendComposerDraft(params, { contextKey, gate: sendGate, sendMessage, storeApi });
      },
      [
        contextKey,
        inspectContext,
        sendGate,
        sendMessage,
        storeApi,
        disableQueue,
        disableSend,
        isInputQueueBlocked,
        isWorktreePending,
      ],
    );

    const sendButtonProps: SendButtonProps = getConversationSendButtonProps(
      {
        disabled,
        followUpWaitsForRunEnd,
        // While the message is still being created there is no run to stop yet:
        // Send shows as loading, and Stop takes over once the run starts.
        generating: showStopButton && !isSendDispatchPending,
        // Custom `children` replace the layout that mounts OpStatusTray.
        hideRunningIndicator: !children && hasOpStatus,
        loading: isSendDispatchPending,
        onStop: stopGenerating,
        showSendWhileGenerating: showSendWhileGenerating && !isSendDispatchPending,
      },
      customSendButtonProps,
    );

    const handleVoiceMessageSend = useCallback(
      (recording: VoiceMessageRecording) => {
        if (isWorktreePending) return false;
        if (operationSelectors.isInputVisiblyLoadingByContext(context)(useChatStore.getState())) {
          return false;
        }

        // Read the branch pick and worktree switch now: the send runs after
        // upload and transcription, by when the composer may show another
        // conversation.
        const gitSnapshot = snapshotDraftGit(context) ?? null;

        return Boolean(
          useChatStore.getState().sendVoiceMessage({
            canSend: canSendVoiceMessage,
            context,
            recording,
            send: (file, { context: targetContext, messageId, signal }) =>
              sendVoiceMessage(sendMessage, file, {
                context: targetContext,
                optimisticUserMessageId: messageId,
                // The same send-time git step as a typed first message.
                prepare: () =>
                  prepareComposerGitSend(targetContext ?? context, { snapshot: gitSnapshot }),
                signal,
                ...(isVoiceMessageTranscribed(targetContext)
                  ? {
                      transcribe: (uploaded, transcribeSignal) =>
                        transcribeVoiceMessage(uploaded.id, transcribeSignal),
                    }
                  : {}),
              }),
          }),
        );
      },
      [context, isWorktreePending, sendMessage],
    );

    const defaultContent = (
      <WideScreenContainer
        style={{ position: 'relative', ...(skipScrollMarginWithList ? { marginTop: -12 } : null) }}
      >
        {hasPendingInterventions && <InterventionBar interventions={pendingInterventions} />}
        {/* Keep the chat input mounted while an intervention panel is showing —
            unmounting would wipe the Lexical editor's in-memory document. */}
        <div style={{ display: hasPendingInterventions ? 'none' : 'contents' }}>
          <McpElicitationConnectionError />
          {sendMessageErrorMsg && (
            <SendErrorAlert errorMessage={sendMessageErrorMsg} onClose={clearSendMessageError} />
          )}
          {/* A refused send already says what to do next; a second notice with its
              own buttons beside it would compete for the same decision. */}
          {!sendMessageErrorMsg && businessAlerts}
          {/* About the next reply's cost, so it sits closest to the input. A send-area
              cost estimate should step aside while it shows: both would price the same send. */}
          {!sendMessageErrorMsg && <IdleCacheNotice />}
          <Flexbox
            paddingInline={12}
            ref={overlayRef}
            style={{
              bottom: '100%',
              left: 12,
              position: 'absolute',
              right: 12,
              zIndex: 10,
            }}
          >
            {/* A blocking notice outranks the run it is blocking, so it heads the
                stack. It takes the overlay's own inset like every tray below it,
                so the whole floating column shares one pair of edges. */}
            {notices}
            <InputCompletionErrorAlert />
            {!disableQueue && <QueueTray key={contextKey} />}
            <TodoProgress topAttached={!disableQueue && hasQueuedMessages} />
            <OpStatusTray topAttached={(!disableQueue && hasQueuedMessages) || hasTodos} />
            <RunSlotQueueActivity
              topAttached={(!disableQueue && hasQueuedMessages) || hasTodos || hasOpStatus}
            />
            {/* Goals this conversation planned; sits last so it rides flush on the input. */}
            <LinkedGoalTray
              topAttached={
                (!disableQueue && hasQueuedMessages) || hasTodos || hasOpStatus || hasWaitingRunSlot
              }
            />
          </Flexbox>
          <DesktopChatInput
            actionBarStyle={actionBarStyle}
            borderRadius={12}
            compact={compact}
            controlBarSlot={controlBarSlot}
            extraActionItems={extraActionItems}
            hidden={hasPendingInterventions}
            inputContainerProps={inputContainerProps}
            isConfigLoading={isConfigLoading}
            leftContent={leftContent}
            placeholderVariant={placeholderVariant}
            sendAreaPrefix={businessSendAreaPrefix}
            showControlBar={showControlBar}
          />
        </div>
      </WideScreenContainer>
    );

    return (
      <ChatInputProvider
        agentId={agentId}
        allowExpand={allowExpand}
        canRecordVoiceMessage={canRecordVoiceMessage}
        contextSelectionKey={contextKey}
        contextWindow={contextWindow}
        draftKey={contextKey}
        feature={feature}
        getMessages={getMessages}
        leftActions={leftActions}
        mentionItems={mentionItems}
        queueSendWhileUploading={shouldQueueSendWhileUploading}
        // A surface that blocks sends during a run has no follow-up to send another way.
        resolveAlternateSend={disableQueue ? undefined : resolveAlternateSend}
        resolveSendBlocked={resolveSendBlocked}
        rightActions={rightActions}
        sendButtonProps={sendButtonProps}
        slashPlacement="top"
        topicId={topicId}
        chatInputEditorRef={(instance) => {
          unregisterInputRef.current?.();
          unregisterInputRef.current = instance ? registerConversationInput(instance) : undefined;
          if (instance) {
            setEditor(instance);
            onEditorReady?.(instance);
          }
        }}
        onMarkdownContentChange={updateInputMessage}
        onSend={handleSend}
        onVoiceMessageSend={handleVoiceMessageSend}
      >
        <TurnContextTrigger.Provider value={openBudget}>
          {children ?? defaultContent}
          {showBudget && <ContextModal context={context} onClose={closeBudget} />}
        </TurnContextTrigger.Provider>
      </ChatInputProvider>
    );
  },
);

const ContextModal = dynamic(() => import('./ContextModal'), { ssr: false });

ChatInput.displayName = 'ConversationChatInput';

export default ChatInput;
