import type { ChannelPublicMessage } from '@lobechat/types';
import { Button, Empty, Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { useMemoizedFn } from 'ahooks';
import { MessageSquare } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import AsyncError from '@/components/AsyncError';
import { ChannelConversationSkeleton } from '@/components/Skeleton/Channel';
import { delayed } from '@/components/Skeleton/Delayed';
import { createStore, Provider } from '@/features/Conversation/store';
import WideScreenContainer from '@/features/WideScreenContainer';
import { cacheScope } from '@/libs/replica';
import { channelActions, channelSelectors, useChannelStore } from '@/store/channel';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { ArchivedNotice } from './ArchivedNotice';
import { visibleChannelDetail } from './channelAccess';
import { ChannelMessage, ThreadRootMessage } from './ChannelMessage';
import { Composer } from './Composer';
import { useFeedFollow } from './feedFollow';
import { hasReplyActivity, replyFailurePlacement } from './jobStatus';
import { JoinEventLine } from './JoinEventLine';
import { channelJoinEvents, channelTimeline } from './joinEvents';
import { isCurrentUserMember } from './memberName';
import { channelTimeFormatters, presentChannelTimeline } from './messagePresentation';
import { presentOutgoingMessage, timelineTail } from './outgoing';
import { OutgoingStatus } from './OutgoingStatus';
import { ReadOnlyNotice } from './ReadOnlyNotice';
import { ReplyActivity } from './ReplyActivity';
import { ReplyFailureRow } from './ReplyFailure';
import type { ReplyTopic } from './ReplyTopicPanel';
import { withoutShareRefusals } from './shareRefusal';
import { styles } from './styles';
import type { ChannelThreadDraft } from './threadDraft';
import { channelDraftKey } from './useComposerDraft';
import { useFollowSent } from './useFollowSent';
import { type ChannelReplyTarget, useReplyTarget } from './useReplyTarget';

interface ChannelConversationProps {
  channelId: string;
  /** Mounted beside a thread panel that covers it, so keep it out of the tab order. */
  inert?: boolean;
  /**
   * Fills the main conversation's blank start in place of the empty state, and leaves with the
   * first message (sent or received) so it never sits above the conversation itself.
   */
  intro?: ReactNode;
  /**
   * Caps the feed and composer column width, centered. A Channel spans the full width by default;
   * a standalone chat page (an Agent share) caps it like a regular Agent conversation.
   */
  maxWidth?: number;
  onOpenThread?: (threadId: string, toggle?: boolean) => void;
  onOpenTopic?: (topic: ReplyTopic) => void;
  onStartThread?: (draft: ChannelThreadDraft) => void;
  /** Markdown filling the main composer when nothing is saved for it; never sent by itself. */
  starter?: string;
  threadId?: string | null;
}

const Timeline = ({
  channelId,
  inert,
  intro,
  maxWidth,
  starter,
  threadId = null,
  onOpenThread,
  onOpenTopic,
  onStartThread,
}: ChannelConversationProps) => {
  const { t, i18n } = useTranslation('channel');
  const timeFormats = useMemo(() => channelTimeFormatters(i18n.language), [i18n.language]);
  const [before, setBefore] = useState<number>();
  const reply = useReplyTarget(channelDraftKey(channelId, threadId));
  const [jumpTarget, setJumpTarget] = useState<ChannelReplyTarget | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const followSent = useFollowSent(threadId, onOpenThread);
  useEffect(() => {
    if (!highlighted) return;
    const timer = setTimeout(() => setHighlighted(null), 1600);
    return () => clearTimeout(timer);
  }, [highlighted]);
  const params = { before, channelId, threadId };
  const sync = channelActions.useFetchDetail(params);
  const cached = useChannelStore(channelSelectors.detail(params));
  const detail = visibleChannelDetail(cached, sync.error);
  const scope = cacheScope.use();
  useEffect(() => channelActions.restoreOutbox(scope), [scope]);
  const userId = useUserStore(userProfileSelectors.userId);
  const queued = useChannelStore(channelSelectors.outgoing(channelId, threadId));
  // Sent from this tab and not on a loaded page yet; they follow the latest page only.
  const outgoing = useMemo(() => {
    if (!detail || before !== undefined) return [];
    const member = detail.members.find((entry) => isCurrentUserMember(entry, userId));
    return queued
      .filter((entry) => entry.scope === scope)
      .map((entry) => ({ entry, message: presentOutgoingMessage(entry, { member, userId }) }));
  }, [before, detail, queued, scope, userId]);
  const outgoingById = new Map(outgoing.map((item) => [item.message.id, item.entry]));
  const feedRef = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  // Rows keep growing after they were appended (a card's chart settles its height after the first
  // paint), so the feed follows its content's size, not just a new tail.
  const feedFollowRef = useFeedFollow(feedRef, () => followLatest.current && before === undefined);
  const feedTail = timelineTail(detail?.messages, outgoing);
  const sequence = detail?.channel.sequence;
  // Stable, like every callback handed to the memoized message rows.
  const jumpToMessage = useMemoizedFn((target: ChannelReplyTarget) => {
    followLatest.current = false;
    setJumpTarget(target);
    if (!feedRef.current?.querySelector(`[data-message-id="${target.id}"]`))
      setBefore(target.sequence + 1);
  });
  useEffect(() => {
    if (!jumpTarget) return;
    const node = feedRef.current?.querySelector(`[data-message-id="${jumpTarget.id}"]`);
    if (!node) return;
    node.scrollIntoView({ block: 'center' });
    setHighlighted(jumpTarget.id);
    setJumpTarget(null);
  }, [detail, jumpTarget]);

  useEffect(() => {
    const feed = feedRef.current;
    if (feed && followLatest.current && before === undefined) feed.scrollTop = feed.scrollHeight;
  }, [feedTail, before]);

  // Someone reading an open project Channel without joining has no read position to move.
  const joined = detail?.joined !== false;
  useEffect(() => {
    if (!joined || threadId || sequence === undefined || before !== undefined) return;
    void channelActions
      .markRead(channelId, sequence)
      .catch((error: unknown) => console.error('Failed to mark Channel read', error));
  }, [channelId, joined, threadId, sequence, before]);

  const activeMembers = detail?.members.filter((member) => member.status === 'active') ?? [];
  const thread = threadId ? detail?.threads.find((entry) => entry.id === threadId) : undefined;
  const selectReply = useMemoizedFn((message: ChannelPublicMessage) => reply.select(message));
  const channelArchived = detail?.channel.status === 'archived';
  // A shared Agent's owner reading a visitor's conversation: nothing to send, reply to or branch.
  const readOnly = !!detail?.readOnly;
  const direct = !!detail?.channel.agentId;
  // Join lines belong to the main conversation; a thread starts from its root message. A direct
  // conversation reads like a chat with its Agent, so it has no "invited" lines at all.
  const timeline = detail
    ? channelTimeline(
        outgoing.length
          ? [...detail.messages, ...outgoing.map((item) => item.message)]
          : detail.messages,
        threadId || direct ? [] : channelJoinEvents(detail.members),
        !detail.hasMore && before === undefined,
      )
    : [];
  const failures = replyFailurePlacement(
    detail ? withoutShareRefusals(detail, detail.jobs ?? []) : [],
    new Set([
      ...timeline.flatMap((item) => (item.kind === 'message' ? [item.message.id] : [])),
      ...(detail?.rootMessage ? [detail.rootMessage.id] : []),
    ]),
    threadId,
  );
  const failureRows = (messageId: string) =>
    detail &&
    failures.afterMessage
      .get(messageId)
      ?.map((job) => <ReplyFailureRow detail={detail} job={job} key={job.id} />);

  return (
    <Flexbox
      data-channel-conversation={threadId || 'main'}
      inert={inert}
      {...stylex.props(styles.body)}
    >
      <AsyncBoundary
        data={detail}
        error={sync.error}
        errorVariant="page"
        isLoading={!detail && !sync.error}
        // Delayed so a fast fetch (switching Channels, opening a thread) paints no placeholder;
        // right after the route skeleton it hands over immediately.
        loading={delayed(<ChannelConversationSkeleton maxWidth={maxWidth} />)}
        onRetry={() => void channelActions.refreshDetail(params)}
      >
        {detail && (
          <>
            {!!sync.error && (
              <AsyncError
                error={sync.error}
                variant="inline"
                onRetry={() => void channelActions.refreshDetail(params)}
              />
            )}
            <Flexbox
              aria-label={t(threadId ? 'thread' : 'main')}
              justify={!threadId && !timeline.length ? 'center' : undefined}
              ref={feedFollowRef}
              onScroll={(event) => {
                const feed = event.currentTarget;
                followLatest.current = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 64;
              }}
              {...stylex.props(styles.feed)}
            >
              <WideScreenContainer fullWidth paddingInline={16} style={{ maxWidth }}>
                {(detail.hasMore || before !== undefined) && (
                  <Flexbox horizontal align="center" gap={8} justify="center" paddingBlock={8}>
                    <Button
                      disabled={!detail.hasMore}
                      size="small"
                      onClick={() => setBefore(detail.messages[0]?.sequence)}
                    >
                      {t('olderMessages')}
                    </Button>
                    {before !== undefined && (
                      <Button
                        size="small"
                        variant="ghost"
                        onClick={() => {
                          followLatest.current = true;
                          setBefore(undefined);
                        }}
                      >
                        {t('latestMessages')}
                      </Button>
                    )}
                  </Flexbox>
                )}
                {detail.rootMessage && (
                  <>
                    <ThreadRootMessage
                      detail={detail}
                      failures={failures.underMessage.get(detail.rootMessage.id)}
                      highlighted={highlighted === detail.rootMessage.id}
                      root={detail.rootMessage}
                      onReply={
                        channelArchived || readOnly || thread?.status === 'archived'
                          ? undefined
                          : selectReply
                      }
                    />
                    {failureRows(detail.rootMessage.id)}
                  </>
                )}
                {/* A new direct conversation starts blank, like an IM chat, unless the host fills it. */}
                {!timeline.length &&
                  (threadId ? (
                    <p {...stylex.props(styles.muted)}>{t('threadEmpty')}</p>
                  ) : (
                    (intro ??
                    (direct ? null : <Empty icon={MessageSquare} title={t('conversationEmpty')} />))
                  ))}
                {presentChannelTimeline(timeline, new Set(failures.afterMessage.keys())).map(
                  ({ item, date, startsDay, continuation }) => (
                    <Fragment key={item.kind === 'event' ? item.event.id : item.message.id}>
                      {startsDay && (
                        <div
                          aria-label={timeFormats.date.format(date)}
                          role="separator"
                          {...stylex.props(styles.dateDivider)}
                        >
                          <time dateTime={date.toISOString()} title={timeFormats.date.format(date)}>
                            {timeFormats.date.format(date)}
                          </time>
                        </div>
                      )}
                      {item.kind === 'event' ? (
                        <JoinEventLine event={item.event} />
                      ) : outgoingById.has(item.message.id) ? (
                        <ChannelMessage
                          continuation={continuation}
                          message={item.message}
                          pending={outgoingById.get(item.message.id)!.status === 'sending'}
                          threadId={threadId}
                          delivery={
                            <OutgoingStatus
                              message={outgoingById.get(item.message.id)!}
                              onRetry={(failed) => followSent(channelActions.retrySend(failed))}
                            />
                          }
                          detail={{
                            ...detail,
                            attachments: outgoingById.get(item.message.id)!.attachments,
                          }}
                          onJumpToMessage={jumpToMessage}
                        />
                      ) : (
                        <ChannelMessage
                          continuation={continuation}
                          detail={detail}
                          failures={failures.underMessage.get(item.message.id)}
                          highlighted={highlighted === item.message.id}
                          message={item.message}
                          threadId={threadId}
                          onJumpToMessage={jumpToMessage}
                          onOpenThread={onOpenThread}
                          onOpenTopic={onOpenTopic}
                          onStartThread={channelArchived || readOnly ? undefined : onStartThread}
                          onReply={
                            channelArchived || readOnly || thread?.status === 'archived'
                              ? undefined
                              : selectReply
                          }
                        />
                      )}
                      {item.kind === 'message' && failureRows(item.message.id)}
                    </Fragment>
                  ),
                )}
              </WideScreenContainer>
            </Flexbox>
            {readOnly ? (
              <ReadOnlyNotice />
            ) : channelArchived || thread?.status === 'archived' ? (
              <ArchivedNotice channel={detail.channel} threadId={threadId} />
            ) : (
              <Composer
                channel={detail.channel}
                draftKey={channelDraftKey(channelId, threadId)}
                key={channelDraftKey(channelId, threadId)}
                maxWidth={maxWidth}
                members={activeMembers}
                replyTarget={reply.target}
                starter={threadId ? undefined : starter}
                activity={
                  hasReplyActivity(detail, threadId) ? (
                    <ReplyActivity detail={detail} threadId={threadId} />
                  ) : null
                }
                placeholder={
                  threadId
                    ? t('threadComposer')
                    : t(direct ? 'directComposer' : joined ? 'composer' : 'composerToJoin', {
                        name: detail.channel.title,
                      })
                }
                onCancelReply={() => reply.clear()}
                onQueue={(message) => {
                  // A reply picked while outsiders were being invited stays for the next message.
                  if (reply.snapshot().target?.id === message.replyToId) reply.clear();
                  followLatest.current = true;
                  setBefore(undefined);
                  followSent(channelActions.queueSend({ ...message, channelId, threadId }));
                }}
              />
            )}
          </>
        )}
      </AsyncBoundary>
    </Flexbox>
  );
};

/** Each mounted conversation owns its editor, scroll position and execution scope. */
export function ChannelConversation(props: ChannelConversationProps) {
  const { channelId, threadId } = props;
  const scope = cacheScope.use();
  return (
    <Provider
      key={`${scope}:${channelId}:${threadId ?? 'main'}`}
      createStore={() =>
        createStore({
          context: { agentId: `channel:${channelId}`, topicId: threadId },
          messages: [],
          skipFetch: true,
        })
      }
    >
      <Timeline {...props} />
    </Provider>
  );
}
