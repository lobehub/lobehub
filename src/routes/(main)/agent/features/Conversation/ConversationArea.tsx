'use client';

// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the virtua list ChatList renders, and its -webkit-scrollbar parts, have no prop
import { createStaticStyles, cssVar, Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, Suspense, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useBusinessConversationAnalytics } from '@/business/client/hooks/useBusinessConversationAnalytics';
import { RenderProfiler } from '@/components/RenderProfiler';
import AgentHome from '@/features/AgentHome';
import { useSlugRouteSendGuard } from '@/features/AgentRoute/useSlugRouteSendGuard';
import {
  TopicMigrationPlaceholder,
  useTopicMigrationPending,
} from '@/features/AgentTransferMigration';
import GuestRunHint from '@/features/ChannelRunTopics/GuestRunHint';
import { renderReadOnlyMessage } from '@/features/ChannelRunTopics/renderReadOnlyMessage';
import { useGuestRun } from '@/features/ChannelRunTopics/useGuestRun';
import ModelFromUrl from '@/features/ChatInput/modelDeepLink/ModelFromUrl';
import ChatMiniMap from '@/features/ChatMiniMap';
import { ChatList, type ChatListProps, ConversationProvider } from '@/features/Conversation';
import { VLIST_CLASS_NAME } from '@/features/Conversation/ChatList/constants';
import { useMessageDeepLink } from '@/features/Conversation/ChatList/hooks/useMessageDeepLink';
import ComposerDraftReceiver from '@/features/Conversation/ComposerDraftReceiver';
import { useChatFollowUp } from '@/features/Conversation/hooks/useChatFollowUp';
import { useConversationManagedDeviceKeepAlive } from '@/features/Conversation/hooks/useConversationManagedDevice';
import { useNextMessageSuggestion } from '@/features/Conversation/hooks/useNextMessageSuggestion';
import { useTopicDetailSendGuard } from '@/features/Conversation/hooks/useTopicDetailSendGuard';
import {
  ForwardMessageDispatcher,
  MessageForwardFooter,
} from '@/features/Conversation/MessageForward';
import SplitDropZone from '@/features/Conversation/SplitDropZone';
import { useAgentContext } from '@/features/Conversation/useAgentContext';
import { mergeConversationHooks } from '@/features/Conversation/utils/mergeConversationHooks';
import { useHomeComposerHandoff } from '@/features/Home/composerHandoff';
import { useGatewayReconnect } from '@/hooks/useGatewayReconnect';
import { useOperationState } from '@/hooks/useOperationState';
import { useScheduledRunWatch } from '@/hooks/useScheduledRunWatch';
import { useTopicRunEvents } from '@/hooks/useTopicRunEvents';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, chatConfigByIdSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { operationSelectors, threadSelectors, topicSelectors } from '@/store/chat/selectors';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import ExposeMainEditor from './ExposeMainEditor';
import HeterogeneousChatInput from './HeterogeneousChatInput';
import MainChatInput from './MainChatInput';
import MessageFromUrl from './MainChatInput/MessageFromUrl';
import SkillCaptureBar from './SkillCaptureBar';
import ThreadHydration from './ThreadHydration';
import { useActionsBarConfig } from './useActionsBarConfig';
import { useSkillCaptureSuggestion } from './useSkillCaptureSuggestion';

const FLOATING_HEADER_SPACE = 44;
const HEADER_CONTENT_GAP = 16;

const styles = stylex.create({
  // When the chat column is wide enough for the header to float above the
  // full-bleed list (see Conversation/Header), this in-list spacer keeps the
  // first message clear of it while still letting content scroll underneath.
  // A list row is used instead of scroller padding, which breaks virtua's
  // offset math. Height matches the 44px NavHeader plus a small gap so the
  // first message never hugs the header; when the header sits in flow (narrow
  // column) the spacer still leaves that gap under the header's bottom border.
  floatingHeaderSpacer: {
    height: {
      'default': `${HEADER_CONTENT_GAP}px`,
      '@container agent-chat-layout (min-width: 1200px)': `${FLOATING_HEADER_SPACE + HEADER_CONTENT_GAP}px`,
    },
  },
});

const fallback = createStaticStyles(({ css }) => ({
  // The standard scrollbar-width / scrollbar-color have no track inset, so the
  // floating list opts back into the -webkit- scrollbar to start its track at
  // the first message instead of under the floating header.
  messageViewport: css`
    @container agent-chat-layout (min-width: 1200px) {
      .${VLIST_CLASS_NAME} {
        scrollbar-width: auto;
        scrollbar-color: auto;
      }

      .${VLIST_CLASS_NAME}::-webkit-scrollbar {
        width: 0.75em;
      }

      .${VLIST_CLASS_NAME}::-webkit-scrollbar-track {
        margin-block-start: ${FLOATING_HEADER_SPACE + HEADER_CONTENT_GAP}px;
        background-color: transparent;
      }

      .${VLIST_CLASS_NAME}::-webkit-scrollbar-thumb {
        border: 3px solid transparent;
        border-radius: 10px;
        background-clip: content-box;
      }

      .${VLIST_CLASS_NAME}:hover::-webkit-scrollbar-thumb {
        background-color: ${cssVar.colorFill};
      }

      .${VLIST_CLASS_NAME}::-webkit-scrollbar-thumb:hover {
        background-color: ${cssVar.colorFillSecondary};
      }
    }
  `,
}));

// Topic hydration updates the composer and operation state independently of the
// transcript. Keep those updates from recreating the list's header and welcome slots.
const ConversationMessages = memo<
  Pick<ChatListProps, 'disableActionsBar' | 'footerSlot' | 'itemContent' | 'messageDeepLink'>
>((props) => (
  <RenderProfiler region={'messages'}>
    <ChatList
      enableTopicFind
      printable
      headerSlot={<div aria-hidden {...stylex.props(styles.floatingHeaderSpacer)} />}
      welcome={<AgentHome />}
      {...props}
    />
  </RenderProfiler>
));

ConversationMessages.displayName = 'ConversationMessages';

/**
 * ConversationArea
 *
 * Main conversation area component using the new ConversationStore architecture.
 * Uses ChatList from @/features/Conversation and MainChatInput for custom features.
 */
const Conversation = memo(() => {
  const { t } = useTranslation('chat');
  const context = useAgentContext();
  const messageDeepLink = useMessageDeepLink();
  // A send from Home lands here: the composer slides down from where Home had it.
  const composerRef = useRef<HTMLDivElement>(null);
  const messageViewportRef = useRef<HTMLDivElement>(null);
  useHomeComposerHandoff(composerRef, messageViewportRef);

  // Get raw dbMessages from ChatStore for this context
  // ConversationStore will parse them internally to generate displayMessages
  const chatKey = messageMapKey(context);

  // Get operation state from ChatStore for reactive updates
  const operationState = useOperationState(context);

  // Get actionsBar config with branching support from ChatStore
  const actionsBarConfig = useActionsBarConfig();

  // Heterogeneous agents (Claude Code, etc.) use a simplified input — their
  // toolchain/memory/model are managed by the external runtime, so LobeHub's
  // model/tools/memory/KB/MCP/runtime-mode pickers don't apply.
  const isHeterogeneousAgent = useAgentStore(
    agentByIdSelectors.isAgentHeterogeneousById(context.agentId),
  );

  // Subagent threads (spawned by an external agent's subagent tool call) are
  // read-only — the parent agent drives their execution, so hide the input.
  const isSubagentThread = useChatStore(threadSelectors.isActiveThreadSubagent);

  // A guest's Channel run is read here and continued by the guest in the Channel: the server
  // refuses every write to it.
  const guestRun = useGuestRun(context.topicId);

  // Auto-reconnect to running Gateway operation on topic load
  const runningOperation = useChatStore((s) =>
    context.topicId
      ? topicSelectors.getTopicById(context.topicId)(s)?.metadata?.runningOperation
      : undefined,
  );
  useGatewayReconnect(context.topicId, runningOperation, context.agentId);

  // The "Save as skill" entry belongs to a finished main-line run of a LobeHub agent (a CLI
  // agent's tools are not LobeHub skills); it is re-checked each time a reply finishes.
  const isGenerating = useChatStore(operationSelectors.isAgentRuntimeRunningByContext(context));
  const skillCapture = useSkillCaptureSuggestion({
    agentId: context.agentId,
    enabled:
      !isGenerating &&
      !runningOperation &&
      !isSubagentThread &&
      !guestRun &&
      !isHeterogeneousAgent &&
      !context.threadId,
    topicId: context.topicId,
  });

  // A run started on another device pushes here, so it streams without a refetch.
  useTopicRunEvents(context.topicId, context.agentId);

  // While the topic is parked as `scheduled`, pull the cron dispatch into the
  // store when `runAt` passes — nothing pushes it, and the reconnect above
  // can't fire until the synced `runningOperation` lands in the topic map.
  useScheduledRunWatch(context.topicId);

  const agentChatConfig = useAgentStore(chatConfigByIdSelectors.getChatConfigById(context.agentId));
  const chatFollowUpHooks = useChatFollowUp({
    agentChatConfig,
    conversationKey: chatKey,
    threadId: context.threadId ?? undefined,
    topicId: context.topicId ?? undefined,
  });
  const businessAnalyticsHooks = useBusinessConversationAnalytics(context);
  // First in the chain: a send on an unconfirmed `/agent/<slug>` must not reach
  // the agent painted from the local copy before the server confirms it.
  const slugRouteSendGuard = useSlugRouteSendGuard();
  // A run reads the topic's pinned model and routing from the store, so a send
  // into a topic the store has not loaded yet waits for its detail.
  const topicDetailSendGuard = useTopicDetailSendGuard(context.topicId);

  // A topic still awaiting its transfer backfill shows a placeholder instead
  // of an empty (not-yet-migrated) history, and blocks sending — the server
  // could not assemble the missing context anyway. Opening it jumps it to the
  // front of the backfill queue, so the wait is typically a few seconds.
  const { job: migrationJob, topicPending } = useTopicMigrationPending(
    { agentId: context.agentId },
    context.topicId,
  );
  const nextMessageSuggestionHooks = useNextMessageSuggestion({
    agentId: context.agentId,
    conversationKey: chatKey,
    enabled: !isSubagentThread && !guestRun && !topicPending,
    topicId: context.topicId ?? undefined,
  });
  const { reportActivity } = useConversationManagedDeviceKeepAlive({
    agentId: context.agentId,
    topicId: context.topicId,
  });

  const hooks = useMemo(
    () =>
      mergeConversationHooks(
        slugRouteSendGuard,
        topicDetailSendGuard,
        businessAnalyticsHooks,
        chatFollowUpHooks,
        nextMessageSuggestionHooks,
      ),
    [
      slugRouteSendGuard,
      topicDetailSendGuard,
      businessAnalyticsHooks,
      chatFollowUpHooks,
      nextMessageSuggestionHooks,
    ],
  );

  return (
    <ConversationProvider
      actionsBar={actionsBarConfig}
      context={context}
      hooks={hooks}
      operationState={operationState}
    >
      <SplitDropZone>
        <Flexbox
          className={fallback.messageViewport}
          flex={1}
          ref={messageViewportRef}
          width={'100%'}
          style={{
            overflowX: 'hidden',
            overflowY: 'auto',
            position: 'relative',
          }}
          onKeyDownCapture={reportActivity}
          onPointerDownCapture={reportActivity}
          onWheelCapture={reportActivity}
        >
          {topicPending ? (
            <TopicMigrationPlaceholder agentId={context.agentId} topicId={context.topicId} />
          ) : (
            <ConversationMessages
              disableActionsBar={!!guestRun}
              itemContent={guestRun ? renderReadOnlyMessage : undefined}
              messageDeepLink={messageDeepLink}
              footerSlot={
                guestRun ? (
                  <GuestRunHint run={guestRun} />
                ) : skillCapture.suggestion ? (
                  <SkillCaptureBar
                    agentId={context.agentId!}
                    mutate={skillCapture.mutate}
                    suggestion={skillCapture.suggestion}
                    topicId={context.topicId!}
                  />
                ) : isSubagentThread ? (
                  <Flexbox
                    horizontal
                    align={'center'}
                    justify={'center'}
                    paddingBlock={6}
                    paddingInline={16}
                  >
                    <span
                      style={{
                        color: cssVar.colorTextDescription,
                        fontSize: 12,
                        textAlign: 'center',
                      }}
                    >
                      {t('thread.subagentReadOnlyHint')}
                    </span>
                  </Flexbox>
                ) : undefined
              }
            />
          )}
        </Flexbox>
      </SplitDropZone>
      {!isSubagentThread && !guestRun && !topicPending && (
        <div
          style={{ display: 'contents' }}
          onKeyDownCapture={reportActivity}
          onPointerDownCapture={reportActivity}
        >
          <MessageForwardFooter>
            <div ref={composerRef} style={{ flex: 'none' }}>
              {isHeterogeneousAgent ? <HeterogeneousChatInput /> : <MainChatInput />}
            </div>
          </MessageForwardFooter>
        </div>
      )}
      {topicPending && (
        <Flexbox horizontal align={'center'} justify={'center'} paddingBlock={6} paddingInline={16}>
          <span style={{ color: cssVar.colorTextDescription, fontSize: 12, textAlign: 'center' }}>
            {t(
              migrationJob?.type === 'copy'
                ? 'transferMigration.inputDisabledHintCopy'
                : 'transferMigration.inputDisabledHint',
            )}
          </span>
        </Flexbox>
      )}
      <ExposeMainEditor />
      <ComposerDraftReceiver />
      <ThreadHydration />
      <ChatMiniMap />
      <ForwardMessageDispatcher />
      {/* Held back while the topic is still migrating: the composer above is
          already disabled, and letting `?message=` through would send into the
          not-yet-migrated history this screen is waiting for. The param stays
          in the URL, so the send fires once the backfill lands. */}
      {!topicPending && (
        <Suspense>
          <ModelFromUrl />
          <MessageFromUrl />
        </Suspense>
      )}
    </ConversationProvider>
  );
});

Conversation.displayName = 'ConversationArea';

export default Conversation;
