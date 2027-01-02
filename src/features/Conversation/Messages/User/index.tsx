import { agentDisplayName } from '@lobechat/types';
import { Tag } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { type MouseEventHandler } from 'react';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { ChatItem } from '@/features/Conversation/ChatItem';
import { getMcpEventSource } from '@/features/Conversation/Markdown/plugins/McpEvent/parseMcpEvent';
import { getScmEventSource } from '@/features/Conversation/Markdown/plugins/ScmEvent/parseScmEvent';
import { getWebhookEventSource } from '@/features/Conversation/Markdown/plugins/WebhookEvent/parseWebhookEvent';
import { useMessageCommentCount } from '@/features/TopicComment/hooks';
import MessageCommentBadge from '@/features/TopicComment/MessageCommentBadge';
import { useUserAvatar } from '@/hooks/useUserAvatar';
import { useChatStore } from '@/store/chat';
import { isLocalOnlyMessage } from '@/store/chat/utils/localMessages';
import { useSessionStore } from '@/store/session';
import { sessionSelectors } from '@/store/session/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { useDoubleClickEdit } from '../../hooks/useDoubleClickEdit';
import { useSteerStopFeedback } from '../../hooks/useSteerStopFeedback';
import {
  contextSelectors,
  dataSelectors,
  messageStateSelectors,
  useConversationStore,
} from '../../store';
import { animateSteerBubble } from '../../utils/steerTransition';
import {
  useSetMessageItemActionElementPortialContext,
  useSetMessageItemActionTypeContext,
} from '../Contexts/message-action-context';
import Actions from './Actions';
import { readCardAction } from './cardAction';
import { CardActionSourceFooter } from './CardActionSourceFooter';
import AgentSenderSourceLink from './components/AgentSenderSourceLink';
import { McpEventAvatar, McpEventSenderTitle } from './components/McpEventSender';
import UserMessageContent from './components/MessageContent';
import PendingSteerActions from './components/PendingSteerActions';
import PendingUploadActions from './components/PendingUploadActions';
import ReplyHeaderLine from './components/ReplyHeaderLine';
import { resolveReplyLine } from './components/replyLine';
import { ScmEventAvatar, ScmEventSenderTitle } from './components/ScmEventSender';
import SteerMarker from './components/SteerMarker';
import { WebhookEventAvatar, WebhookEventSenderTitle } from './components/WebhookEventSender';
import { UserMessageExtra } from './Extra';
import { McpAppSourceFooter } from './McpAppSourceFooter';
import { getAgentSender, getBotSender, resolveSenderIdentity } from './resolveSenderIdentity';
import ScheduledRunFooter from './ScheduledRunFooter';
import { resolveSenderVisibility } from './senderVisibility';
import {
  SubAgentSenderTags,
  SubAgentThreadLink,
  useSubAgentSenderIdentity,
} from './SubAgentSender';

interface UserMessageProps {
  disableEditing?: boolean;
  id: string;
  index: number;
}

const UserMessage = memo<UserMessageProps>(({ id, disableEditing, index }) => {
  const item = useConversationStore(dataSelectors.getDisplayMessageById(id), isEqual)!;
  const { content, createdAt, error, role, extra, targetId, sender, metadata } = item;
  const botSender = getBotSender(item);
  const replyLine = useMemo(
    () => resolveReplyLine(content, metadata?.contextSelections),
    [content, metadata?.contextSelections],
  );
  // An agent → agent turn (a sibling agent's `lh agent run`): the row belongs to
  // the receiving agent's topic, so the sending agent — not the human owner —
  // is who the bubble must be attributed to.
  const agentSender = getAgentSender(item);
  // A wake-up message from the SCM integration is authored by the pull
  // request, so GitHub takes the sender slot instead of the card's header.
  const scmSource = useMemo(() => getScmEventSource(content), [content]);
  // Same for an MCP event subscription: the connector the event came from is
  // the sender.
  const mcpSource = useMemo(() => getMcpEventSource(content), [content]);
  // And for a generic webhook call: the webhook is the sender.
  const webhookSource = useMemo(() => getWebhookEventSource(content), [content]);
  const cardAction = useMemo(() => readCardAction(content), [content]);
  // A background sub-agent reporting back speaks in a user turn of its own.
  const subAgentCallback = metadata?.subAgentCallback;
  const subAgentSender = useSubAgentSenderIdentity(subAgentCallback);
  const editingDisabled = disableEditing || !!subAgentCallback;

  const { t } = useTranslation('chat');
  const selfAvatar = useUserAvatar();
  const selfTitle = useUserStore(userProfileSelectors.displayUserName);
  const activeWorkspaceId = useActiveWorkspaceId();
  const uploadKind = useChatStore((s) => s.voiceMessageUploadMap[id]?.kind);
  const isUploadPending = uploadKind === 'attachments';
  // Taken out of the queue by "Send now", shown here until the run it interrupts has stopped.
  const conversationKey = useConversationStore(contextSelectors.composerKey);
  const feedback = useSteerStopFeedback(
    metadata?.steer && !uploadKind && isLocalOnlyMessage(item) ? conversationKey : undefined,
  );
  const { count: commentCount, topicId: commentTopicId } = useMessageCommentCount(id);

  // In workspaces every user bubble shows its sender avatar so ownership is
  // visible even during single-user testing; personal mode keeps the legacy
  // hidden-avatar behavior. Self identity applies only to the viewer's own
  // rows — see resolveSenderIdentity.
  // A bot-channel row is authored by someone else even in personal mode, so
  // its sender is always shown. Same for an agent → agent turn, a background
  // sub-agent's report, and an event source (SCM, MCP, webhook), whose header
  // addon stands in for the title.
  const { showAvatar: showSender, showTitle } = resolveSenderVisibility({
    hasAgentSender: !!agentSender,
    hasBotSender: !!botSender,
    hasMcpSource: !!mcpSource,
    hasScmSource: !!scmSource,
    hasSubAgentSender: !!subAgentSender,
    hasWebhookSource: !!webhookSource,
    inWorkspace: Boolean(activeWorkspaceId),
  });
  const currentUserId = useUserStore(userProfileSelectors.userId);
  const { avatar, title } = resolveSenderIdentity({
    currentUserId,
    message: item,
    selfAvatar,
    selfTitle,
    sender,
    subAgentSender,
    unknownLabel: t('sender.unknownMember'),
  });

  // Get editing and loading state from ConversationStore
  const editing = useConversationStore(messageStateSelectors.isMessageEditing(id));

  // Get target name for DM indicator
  const userName = useUserStore(userProfileSelectors.nickName) || 'User';
  const agents = useSessionStore(sessionSelectors.currentGroupAgents);

  const dmIndicator = useMemo(() => {
    if (!targetId) return undefined;

    const targetName =
      targetId === 'user'
        ? userName
        : agentDisplayName(
            agents?.find((agent) => agent.id === targetId),
            targetId,
          );

    return <Tag>{t('dm.visibleTo', { target: targetName })}</Tag>;
  }, [targetId, userName, agents, t]);

  const onDoubleClick = useDoubleClickEdit({ disableEditing: editingDisabled, error, id, role });

  const setMessageItemActionElementPortialContext = useSetMessageItemActionElementPortialContext();
  const setMessageItemActionTypeContext = useSetMessageItemActionTypeContext();

  const onMouseEnter: MouseEventHandler<HTMLDivElement> = useCallback(
    (e) => {
      if (editingDisabled) return;
      setMessageItemActionElementPortialContext(e.currentTarget);
      setMessageItemActionTypeContext({ id, index, type: 'user' });
    },
    [
      editingDisabled,
      id,
      index,
      setMessageItemActionElementPortialContext,
      setMessageItemActionTypeContext,
    ],
  );

  return (
    <ChatItem
      actions={<Actions data={item} disableEditing={editingDisabled} id={id} />}
      avatar={{ avatar, title }}
      editing={editing}
      headerLine={replyLine && <ReplyHeaderLine line={replyLine} />}
      id={id}
      message={content}
      messageExtra={<UserMessageExtra extra={extra} id={id} />}
      messageLeading={metadata?.steer ? <SteerMarker feedback={feedback} /> : undefined}
      placement={'right'}
      ref={metadata?.steer ? animateSteerBubble : undefined}
      showAvatar={showSender}
      showTitle={showTitle}
      time={createdAt}
      actionAddon={
        isUploadPending ? (
          <PendingUploadActions imageList={item.imageList} messageId={id} />
        ) : commentCount > 0 && commentTopicId ? (
          <MessageCommentBadge count={commentCount} messageId={id} topicId={commentTopicId} />
        ) : metadata?.steer ? (
          <PendingSteerActions
            showStopHint={feedback === 'slow'}
            state={feedback ? 'stopping' : 'landing'}
          />
        ) : undefined
      }
      belowMessage={
        <>
          {subAgentCallback && <SubAgentThreadLink callback={subAgentCallback} />}
          {metadata?.mcpAppSource && <McpAppSourceFooter source={metadata.mcpAppSource} />}
          {cardAction && <CardActionSourceFooter title={cardAction.title} />}
          <ScheduledRunFooter id={id} />
        </>
      }
      customAvatarRender={
        scmSource
          ? () => <ScmEventAvatar />
          : mcpSource
            ? () => <McpEventAvatar source={mcpSource} />
            : webhookSource
              ? () => <WebhookEventAvatar />
              : undefined
      }
      headerAddon={
        scmSource ? (
          <ScmEventSenderTitle source={scmSource} />
        ) : mcpSource ? (
          <McpEventSenderTitle source={mcpSource} />
        ) : webhookSource ? (
          <WebhookEventSenderTitle source={webhookSource} />
        ) : undefined
      }
      titleAddon={
        subAgentCallback ? (
          <SubAgentSenderTags callback={subAgentCallback} />
        ) : dmIndicator || agentSender?.topicId ? (
          <>
            {dmIndicator}
            {agentSender?.topicId && (
              <AgentSenderSourceLink
                chatGroupId={agentSender.chatGroupId}
                threadId={agentSender.threadId}
                topicAgentId={agentSender.topicAgentId ?? agentSender.agentId}
                topicId={agentSender.topicId}
                topicTitle={agentSender.topicTitle}
              />
            )}
          </>
        ) : undefined
      }
      onDoubleClick={onDoubleClick}
      onMouseEnter={onMouseEnter}
    >
      <UserMessageContent {...item} />
    </ChatItem>
  );
}, isEqual);

export default UserMessage;
