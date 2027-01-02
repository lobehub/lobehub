'use client';

import { LOADING_FLAT } from '@lobechat/const';
import type { EmojiReaction } from '@lobechat/types';
import { Text } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import type { MouseEventHandler, ReactNode } from 'react';
import { memo, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AssistantMessageNotice from '@/business/client/components/AssistantMessageNotice';
import { MESSAGE_ACTION_BAR_PORTAL_ATTRIBUTES } from '@/const/messageActionPortal';
import { ChatItem } from '@/features/Conversation/ChatItem';
import { selectionStyles } from '@/features/Conversation/MessageForward/selectionStyles';
import { useMessageCommentCount } from '@/features/TopicComment/hooks';
import MessageCommentBadge from '@/features/TopicComment/MessageCommentBadge';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { sx } from '@/styles/sx';

import { ReactionDisplay } from '../../components/Reaction';
import ErrorMessageExtra, { useErrorContent } from '../../Error';
import { useAgentMeta, useDoubleClickEdit } from '../../hooks';
import { dataSelectors, messageStateSelectors, useConversationStore } from '../../store';
import { normalizeThinkTags, processWithArtifact } from '../../utils/markdown';
import ActionRowSpacer from '../components/ActionRowSpacer';
import MessageBranch from '../components/MessageBranch';
import Reasoning from '../components/Reasoning';
import RefreshingIndicator from '../components/RefreshingIndicator';
import { useGroupLeader } from '../components/useGroupLeader';
import {
  useSetMessageItemActionElementPortialContext,
  useSetMessageItemActionTypeContext,
} from '../Contexts/message-action-context';
import CredentialRequests from '../CredentialRequests';
import MessageWorks from '../MessageWorks';
import DirectMentionProgress, { DirectMentionStatus } from './components/DirectMentionProgress';
import InterruptedHint from './components/InterruptedHint';
import MessageContent from './components/MessageContent';
import ThreadExecutionSummary from './components/ThreadExecutionSummary';
import { AssistantMessageExtra } from './Extra';
import { shouldShowReasoningAboveError } from './reasoningAboveError';

const actionBarHolder = (
  <div
    {...{ [MESSAGE_ACTION_BAR_PORTAL_ATTRIBUTES.assistant]: '' }}
    {...sx(selectionStyles.hidden, { height: '28px' })}
  />
);

interface AssistantMessageProps {
  disableEditing?: boolean;
  footerRender?: ReactNode;
  id: string;
  index: number;
  isLatestItem?: boolean;
}

const AssistantMessage = memo<AssistantMessageProps>(
  ({ id, index, disableEditing, footerRender, isLatestItem }) => {
    // Get message and actionsConfig from ConversationStore
    const item = useConversationStore(dataSelectors.getDisplayMessageById(id), isEqual)!;

    const {
      agentId,
      branch,
      error,
      role,
      content,
      createdAt,
      tools,
      extra,
      model,
      provider,
      performance,
      usage,
      metadata,
      reasoning,
      taskDetail,
    } = item;

    const avatar = useAgentMeta(agentId);
    const { t } = useTranslation('chat');
    const leader = useGroupLeader(agentId, avatar, metadata);
    const credentialMessageIds = useMemo(() => [id], [id]);

    // Get editing, generating, creating, and interrupted state from ConversationStore
    const editing = useConversationStore(messageStateSelectors.isMessageEditing(id));
    const generating = useConversationStore(messageStateSelectors.isMessageGenerating(id));
    const isCreating = useConversationStore(messageStateSelectors.isMessageCreating(id));
    const interrupted = useConversationStore(messageStateSelectors.isMessageInterrupted(id));
    const addReaction = useConversationStore((s) => s.addReaction);
    const removeReaction = useConversationStore((s) => s.removeReaction);
    const userId = useUserStore(userProfileSelectors.userId)!;
    const reactions = useMemo<EmojiReaction[]>(
      () => metadata?.reactions || [],
      [metadata?.reactions],
    );

    const handleReactionClick = useCallback(
      (emoji: string) => {
        const existing = reactions.find((reaction) => reaction.emoji === emoji);
        if (existing?.users.includes(userId)) {
          removeReaction(id, emoji);
        } else {
          addReaction(id, emoji);
        }
      },
      [addReaction, id, reactions, removeReaction, userId],
    );

    const isReactionActive = useCallback(
      (emoji: string) => {
        const reaction = reactions.find((item) => item.emoji === emoji);
        return !!reaction && reaction.users.includes(userId);
      },
      [reactions, userId],
    );

    const errorContent = useErrorContent(error);

    // remove line breaks in artifact tag to make the ast transform easier
    const message = !editing ? normalizeThinkTags(processWithArtifact(content)) : content;

    const onDoubleClick = useDoubleClickEdit({ disableEditing, error, id, role });
    const setMessageItemActionElementPortialContext =
      useSetMessageItemActionElementPortialContext();
    const setMessageItemActionTypeContext = useSetMessageItemActionTypeContext();

    const { count: commentCount, topicId: commentTopicId } = useMessageCommentCount(id);

    const onMouseEnter: MouseEventHandler<HTMLDivElement> = useCallback(
      (e) => {
        setMessageItemActionElementPortialContext(e.currentTarget);
        setMessageItemActionTypeContext({ id, index, type: 'assistant' });
      },
      [id, index, setMessageItemActionElementPortialContext, setMessageItemActionTypeContext],
    );

    // A direct @Agent reply still being written in its thread: show its live
    // progress instead of an empty bubble until the answer lands here.
    const processing = useConversationStore(messageStateSelectors.isMessageProcessing(id));
    const runningThreadId =
      processing && agentId && taskDetail?.threadId && (!content || content === LOADING_FLAT)
        ? taskDetail.threadId
        : undefined;

    const hasEmptyErrorMessage = Boolean(
      errorContent &&
      error &&
      (message === LOADING_FLAT || !message || String(message).trim() === ''),
    );

    return (
      <ChatItem
        showTitle
        aboveMessage={
          runningThreadId ? undefined : (
            <>
              <ThreadExecutionSummary messageId={id} />
              {shouldShowReasoningAboveError({ hasEmptyErrorMessage, reasoning }) && (
                <Reasoning {...reasoning} id={id} />
              )}
            </>
          )
        }
        // ChatItem renders this as the primary block when the message is empty,
        // or inside messageExtra (below the content) when the turn streamed
        // content before erroring — so don't gate it on empty content.
        agentId={agentId ?? null}
        avatar={leader.avatar}
        customAvatarRender={leader.customAvatarRender}
        customErrorRender={(error) => <ErrorMessageExtra data={item} error={error} />}
        editing={editing}
        error={errorContent && error ? errorContent : undefined}
        id={id}
        loading={generating || isCreating || !!runningThreadId}
        message={message}
        placement={'left'}
        time={runningThreadId ? undefined : createdAt}
        actionAddon={
          reactions.length > 0 || (commentCount > 0 && commentTopicId) ? (
            <>
              {reactions.length > 0 && (
                <ReactionDisplay
                  isActive={isReactionActive}
                  reactions={reactions}
                  onReactionClick={handleReactionClick}
                />
              )}
              {commentCount > 0 && commentTopicId && (
                <MessageCommentBadge count={commentCount} messageId={id} topicId={commentTopicId} />
              )}
            </>
          ) : undefined
        }
        actions={
          <>
            {branch && (
              <MessageBranch
                activeBranchIndex={branch.activeBranchIndex}
                count={branch.count}
                messageId={id}
              />
            )}
            {disableEditing ? <ActionRowSpacer /> : actionBarHolder}
          </>
        }
        afterActions={
          metadata?.work?.rootOperationId ? (
            <MessageWorks rootOperationId={metadata.work.rootOperationId} />
          ) : undefined
        }
        belowMessage={
          <>
            {hasEmptyErrorMessage ? footerRender : undefined}
            <CredentialRequests agentId={agentId} messageIds={credentialMessageIds} />
          </>
        }
        messageExtra={
          <>
            {interrupted && <InterruptedHint />}
            <AssistantMessageNotice finishType={metadata?.finishType} />
            <AssistantMessageExtra
              content={content}
              extra={extra}
              id={id}
              model={model!}
              performance={performance! || metadata}
              provider={provider!}
              tools={tools}
              usage={usage! || metadata}
            />
            {footerRender}
          </>
        }
        titleAddon={
          runningThreadId ? (
            <DirectMentionStatus
              startedAt={
                taskDetail?.startedAt ? Date.parse(taskDetail.startedAt) : Number(createdAt)
              }
            />
          ) : (
            <>
              {leader.isLeader && (
                <Text fontSize={12} type={'secondary'}>
                  {t('supervisor.label')}
                </Text>
              )}
              <RefreshingIndicator messageId={id} />
            </>
          )
        }
        onDoubleClick={onDoubleClick}
        onMouseEnter={onMouseEnter}
      >
        {runningThreadId ? (
          <DirectMentionProgress agentId={agentId!} messageId={id} threadId={runningThreadId} />
        ) : (
          <MessageContent {...item} isLatestItem={isLatestItem} />
        )}
      </ChatItem>
    );
  },
  isEqual,
);

AssistantMessage.displayName = 'AssistantMessage';

export default AssistantMessage;
