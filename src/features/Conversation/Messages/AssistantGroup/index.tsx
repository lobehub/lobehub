'use client';

import { withoutCoveredFiles } from '@lobechat/builtin-tools/operationArtifacts';
import { findLatestWorkRootOperationId } from '@lobechat/conversation-flow';
import type { AssistantContentBlock, EmojiReaction, UISignalCallbacksBlock } from '@lobechat/types';
import { Flexbox, Tag } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import type { MouseEventHandler, ReactNode } from 'react';
import { memo, Suspense, useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { MESSAGE_ACTION_BAR_PORTAL_ATTRIBUTES } from '@/const/messageActionPortal';
import AgentGroupAvatar from '@/features/AgentGroupAvatar';
import { ChatItem } from '@/features/Conversation/ChatItem';
import { selectionStyles } from '@/features/Conversation/MessageForward/selectionStyles';
import FlowRunActions from '@/features/GroupFlow/RunActions';
import { useMessageCommentCount } from '@/features/TopicComment/hooks';
import MessageCommentBadge from '@/features/TopicComment/MessageCommentBadge';
import { useOpenChatSettings } from '@/hooks/useInterceptingRoutes';
import dynamic from '@/libs/next/dynamic';
import { useAgentStore } from '@/store/agent';
import { builtinAgentSelectors } from '@/store/agent/selectors';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupSelectors } from '@/store/agentGroup/selectors';
import { useGlobalStore } from '@/store/global';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors, userProfileSelectors } from '@/store/user/selectors';
import { useDensity } from '@/styles/density';
import { sx } from '@/styles/sx';

import { ReactionDisplay } from '../../components/Reaction';
import { useAgentMeta } from '../../hooks';
import {
  contextSelectors,
  dataSelectors,
  messageStateSelectors,
  useConversationStore,
} from '../../store';
import type { SteerContinuation } from '../../store/slices/data/steerChains';
import InterruptedHint from '../Assistant/components/InterruptedHint';
import ActionRowSpacer from '../components/ActionRowSpacer';
import Usage from '../components/Extras/Usage';
import { usageModelVars } from '../components/Extras/Usage/vars.stylex';
import MessageBranch from '../components/MessageBranch';
import RefreshingIndicator from '../components/RefreshingIndicator';
import {
  useSetMessageItemActionElementPortialContext,
  useSetMessageItemActionTypeContext,
} from '../Contexts/message-action-context';
import CredentialRequests from '../CredentialRequests';
import EditedFilesCard from '../EditedFilesCard';
import { useOperationEditedFiles } from '../EditedFilesCard/useOperationEditedFiles';
import GoalTaskCard from '../GoalTaskCard';
import { useOperationGoals } from '../GoalTaskCard/useOperationGoals';
import MessageWorks from '../MessageWorks';
import SignalCallbacks from '../SignalCallbacks';
import FileListViewer from '../User/components/FileListViewer';
import Group from './components/Group';
import { resolveWorkflowExpandLevel } from './components/segments';
import type { WorkflowExpandLevelDefault } from './components/WorkflowCollapse';
import { actionBarHolderMarker } from './markers.stylex';
import { buildContinuationChains, collectSignalCallbacks } from './utils/continuations';

const EditState = dynamic(() => import('./components/EditState'), {
  ssr: false,
});

// The usage row leads the action row only when the holder in front of it is
// first and has no rendered bar: not hovered, or hovered while the group is
// still generating, when the singleton bar's host div moves in but renders
// nothing.
const NO_ACTION_BAR = ':first-child:is(:empty, :has(> :empty:only-child))';

const actionBarHolderStyles = stylex.create({
  // Spacing the action bar from the usage row only while it renders keeps the
  // usage row on the message's left edge otherwise. An empty host counts as no
  // bar: without that the usage row, which is only visible on hover, sits 8px
  // off the step icons above it.
  holder: {
    height: '28px',
    marginInlineEnd: {
      'default': '8px',
      ':empty': 0,
      ':has(> :empty:only-child)': 0,
    },
  },
  // Leading the row, the usage sits right under the step rows, so its model
  // mark takes their grid: centered on the status column (`StepStatusBox`,
  // 16px compact / 24px loose), the name 6px after it like a step title, and
  // the loose step trigger's 4px inset (`STEP_TRIGGER_STYLES`).
  usageCompact: {
    [usageModelVars.iconGap]: {
      default: null,
      [stylex.when.siblingBefore(NO_ACTION_BAR, actionBarHolderMarker)]: '6px',
    },
    [usageModelVars.iconSlot]: {
      default: null,
      [stylex.when.siblingBefore(NO_ACTION_BAR, actionBarHolderMarker)]: '16px',
    },
  },
  usageLoose: {
    paddingInlineStart: {
      default: null,
      [stylex.when.siblingBefore(NO_ACTION_BAR, actionBarHolderMarker)]: '4px',
    },
    [usageModelVars.iconGap]: {
      default: null,
      [stylex.when.siblingBefore(NO_ACTION_BAR, actionBarHolderMarker)]: '6px',
    },
    [usageModelVars.iconSlot]: {
      default: null,
      [stylex.when.siblingBefore(NO_ACTION_BAR, actionBarHolderMarker)]: '24px',
    },
  },
});

const actionBarHolder = (
  <div
    {...{ [MESSAGE_ACTION_BAR_PORTAL_ATTRIBUTES.assistantGroup]: '' }}
    {...sx(selectionStyles.hidden, actionBarHolderStyles.holder, actionBarHolderMarker)}
  />
);

interface GroupMessageProps {
  /** Later turns steered onto this one, rendered as one continuous chain. */
  continuations?: SteerContinuation[];
  defaultWorkflowExpandLevel?: WorkflowExpandLevelDefault;
  disableEditing?: boolean;
  footerRender?: ReactNode;
  id: string;
  index: number;
  isLatestItem?: boolean;
}

const EMPTY_CONTINUATIONS: SteerContinuation[] = [];

const GroupMessage = memo<GroupMessageProps>(
  ({
    continuations = EMPTY_CONTINUATIONS,
    defaultWorkflowExpandLevel,
    id,
    index,
    disableEditing,
    footerRender,
    isLatestItem,
  }) => {
    // Get message and actionsConfig from ConversationStore
    const item = useConversationStore(dataSelectors.getDisplayMessageById(id), isEqual)!;

    const {
      agentId,
      usage,
      createdAt,
      children: groupChildren,
      performance,
      model,
      provider,
      branch,
      metadata,
      signalCallbacks,
    } = item;
    const children = useMemo(
      () =>
        item.role === 'assistant' ? [item as unknown as AssistantContentBlock] : groupChildren,
      [groupChildren, item],
    );
    const avatar = useAgentMeta(agentId);
    const continuationMessages = useConversationStore(
      (s) => continuations.map((c) => dataSelectors.getDisplayMessageById(c.groupId)(s)),
      isEqual,
    );
    const chains = useMemo(
      () => buildContinuationChains(continuations, continuationMessages),
      [continuationMessages, continuations],
    );
    const allSignalCallbacks = useMemo(
      () =>
        collectSignalCallbacks(
          signalCallbacks as UISignalCallbacksBlock[] | undefined,
          continuationMessages,
        ),
      [continuationMessages, signalCallbacks],
    );
    const tailMessage = continuationMessages.at(-1);
    const tailId = chains.at(-1)?.id ?? id;
    const allChildren = useMemo(
      () => [...(children ?? []), ...chains.flatMap((chain) => chain.blocks)],
      [chains, children],
    );
    // A run's credential card names the reply it posted under: the group or any message in it.
    const credentialMessageIds = useMemo(
      () => [id, ...allChildren.map((child: AssistantContentBlock) => child.id)],
      [allChildren, id],
    );
    // Supervisor messages render the GROUP's identity (avatar + name + 主管 badge)
    // rather than the supervisor agent's own bare meta (whose title is literally
    // "Supervisor" with no avatar). The flag is a persisted snapshot on the
    // message metadata; see metadata.orchestrationRole.
    const groupId = useConversationStore(contextSelectors.groupId);
    // A regenerated answer comes without the flag, so the leader also counts by its id.
    const leaderId = useAgentGroupStore(
      (s) => agentGroupSelectors.getGroupById(groupId ?? '')(s)?.supervisorAgentId,
    );
    const isSupervisor =
      metadata?.orchestrationRole === 'supervisor' ||
      !!metadata?.isSupervisor ||
      (!!agentId && agentId === leaderId);
    const groupMeta = useAgentGroupStore((s) => agentGroupSelectors.getGroupMeta(groupId ?? '')(s));
    // An agent of the user's own that leads the group speaks as itself; only the
    // built-in leader, which has no face, speaks as the group.
    const isOwnAgent = useAgentGroupStore((s) => {
      const member = agentGroupSelectors.getAgentByIdFromGroup(groupId ?? '', agentId ?? '')(s);
      return !!member && !member.virtual;
    });
    const leadsAsGroup = isSupervisor && !isOwnAgent;
    const memberAvatars = useAgentGroupStore(
      (s) => agentGroupSelectors.getGroupMemberAvatars(groupId ?? '')(s),
      isEqual,
    );
    const { t } = useTranslation('chat');
    const { count: commentCount, topicId: commentTopicId } = useMessageCommentCount(id);

    const streamingExpandLevel = useUserStore(
      userGeneralSettingsSelectors.workflowStreamingExpandLevel,
    );
    const workflowExpandLevel = useMemo(
      () => resolveWorkflowExpandLevel(defaultWorkflowExpandLevel, streamingExpandLevel),
      [defaultWorkflowExpandLevel, streamingExpandLevel],
    );

    // Collect fileList from all children blocks
    const aggregatedFileList = useMemo(
      () => allChildren.flatMap((child: AssistantContentBlock) => child.fileList || []),
      [allChildren],
    );
    const workRootOperationId = useMemo(
      () => findLatestWorkRootOperationId(metadata, allChildren),
      [allChildren, metadata],
    );
    // Codex-style aggregate of files edited this round. Purely derived from the
    // group's tool calls (entity-format files are excluded — they surface as
    // `file` Works below), so it rides the same afterActions slot as Works.
    // The card is a turn-end artifact, so skip the scan entirely while the group
    // (or any child block) is still streaming: `children` changes on every token,
    // and the finished card is all users see anyway.
    const isGroupGenerating = useConversationStore(
      messageStateSelectors.isAssistantGroupItemGenerating(tailId),
    );
    const operationEditedFiles = useOperationEditedFiles(
      isGroupGenerating ? undefined : allChildren,
      // The sandbox-entity → Work handoff only happens on server-runtime rounds
      // (the work anchor marks them); without it the card keeps every entry.
      !!workRootOperationId,
    );
    const roundWorks = useConversationStore(
      dataSelectors.workSummariesByRootOperationId(workRootOperationId),
      isEqual,
    );
    const editedFiles = useMemo(
      () => withoutCoveredFiles(operationEditedFiles, roundWorks),
      [operationEditedFiles, roundWorks],
    );
    const derivedGoals = useOperationGoals(allChildren);
    // A goal a CLI agent creates with `lh` gets its card as soon as it exists:
    // `/goal` keeps the same run going to plan it, and the card is how the user
    // sees the goal while that happens. A builtin createGoal call already renders
    // live inline, so its card stays a turn-end artifact like edited files.
    const operationGoals = useMemo(
      () =>
        isGroupGenerating ? derivedGoals.filter((goal) => goal.source === 'command') : derivedGoals,
      [derivedGoals, isGroupGenerating],
    );

    const isInbox = useAgentStore(builtinAgentSelectors.isInboxAgent);
    const [toggleSystemRole] = useGlobalStore((s) => [s.toggleSystemRole]);
    const openChatSettings = useOpenChatSettings();

    // Get the latest message block from the group that doesn't contain tools
    const groupLatestMsg = useConversationStore(
      dataSelectors.getGroupLatestMessageWithoutTools(tailId),
    );
    const lastAssistantMsg =
      tailMessage?.role === 'assistant'
        ? tailMessage.tools?.length
          ? undefined
          : tailMessage
        : groupLatestMsg;

    const contentId = lastAssistantMsg?.id;
    const groupChains = useMemo(
      () => chains.map((chain, i) => (i === chains.length - 1 ? { ...chain, contentId } : chain)),
      [chains, contentId],
    );

    // Get editing and interrupted state from ConversationStore
    const editing = useConversationStore(messageStateSelectors.isMessageEditing(contentId || ''));
    // Check interrupted on both the group root and the active block, because
    // continuation runs attach their operations to lastBlockId (contentId),
    // not the group root.
    const groupInterrupted = useConversationStore(
      messageStateSelectors.isMessageInterrupted(tailId),
    );
    const blockInterrupted = useConversationStore(
      messageStateSelectors.isMessageInterrupted(contentId || ''),
    );
    const interrupted = groupInterrupted || blockInterrupted;

    const showMessageUsage = useUserStore(userGeneralSettingsSelectors.showMessageUsage);
    const { compact } = useDensity();
    const addReaction = useConversationStore((s) => s.addReaction);
    const removeReaction = useConversationStore((s) => s.removeReaction);
    const userId = useUserStore(userProfileSelectors.userId)!;
    const reactions = useMemo<EmojiReaction[]>(
      () => metadata?.reactions || [],
      [metadata?.reactions],
    );

    const handleReactionClick = useCallback(
      (emoji: string) => {
        const existing = reactions.find((r) => r.emoji === emoji);
        if (existing && existing.users.includes(userId)) {
          removeReaction(id, emoji);
        } else {
          addReaction(id, emoji);
        }
      },
      [addReaction, id, reactions, removeReaction, userId],
    );

    const isReactionActive = useCallback(
      (emoji: string) => {
        const reaction = reactions.find((r) => r.emoji === emoji);
        return !!reaction && reaction.users.includes(userId);
      },
      [reactions, userId],
    );

    const setMessageItemActionElementPortialContext =
      useSetMessageItemActionElementPortialContext();
    const setMessageItemActionTypeContext = useSetMessageItemActionTypeContext();

    const onMouseEnter: MouseEventHandler<HTMLDivElement> = useCallback(
      (e) => {
        if (disableEditing) return;
        setMessageItemActionElementPortialContext(e.currentTarget);
        setMessageItemActionTypeContext({ id, index, type: 'assistantGroup' });
      },
      [
        disableEditing,
        id,
        index,
        setMessageItemActionElementPortialContext,
        setMessageItemActionTypeContext,
      ],
    );

    const onAvatarClick = useCallback(() => {
      if (!isInbox) {
        toggleSystemRole(true);
      } else {
        openChatSettings();
      }
    }, [isInbox, openChatSettings, toggleSystemRole]);

    return (
      <ChatItem
        showTitle
        // The built-in leader's row is labelled by the group, not by the agent behind it —
        // drop `name` too, or the renderer's name-first resolution would surface the
        // agent's personal name over the group title.
        agentId={agentId ?? null}
        avatar={leadsAsGroup ? { ...avatar, name: undefined, title: groupMeta.title } : avatar}
        id={id}
        placement={'left'}
        time={createdAt}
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
            {disableEditing ? (
              <ActionRowSpacer />
            ) : (
              <>
                {branch && (
                  <MessageBranch
                    activeBranchIndex={branch.activeBranchIndex}
                    count={branch.count}
                    messageId={id}
                  />
                )}
                {actionBarHolder}
              </>
            )}
            {/* Model + token usage rides the action row instead of claiming a
                band of its own between the answer and the round's artifacts. */}
            {showMessageUsage && model && (
              <Flexbox
                horizontal
                align={'center'}
                {...stylex.props(
                  compact ? actionBarHolderStyles.usageCompact : actionBarHolderStyles.usageLoose,
                )}
              >
                <Usage model={model} performance={performance} provider={provider!} usage={usage} />
              </Flexbox>
            )}
          </>
        }
        belowMessage={
          // Virtual round artifacts (edited files / Goal handoffs) are derived
          // from the group's tool calls and stay visible after the tool steps
          // collapse. They sit above the action row — they are the round's
          // result, while the action row is chrome about the message. Only
          // mount the wrapper when one exists: a work anchor can be present
          // while `MessageWorks` itself resolves to null.
          <>
            {editedFiles.length > 0 || operationGoals.length > 0 ? (
              <Flexbox gap={8}>
                {editedFiles.length > 0 && <EditedFilesCard entries={editedFiles} />}
                {operationGoals.length > 0 && <GoalTaskCard goals={operationGoals} />}
                {workRootOperationId && <MessageWorks rootOperationId={workRootOperationId} />}
              </Flexbox>
            ) : workRootOperationId ? (
              <MessageWorks rootOperationId={workRootOperationId} />
            ) : undefined}
            <CredentialRequests agentId={agentId} messageIds={credentialMessageIds} />
          </>
        }
        customAvatarRender={
          leadsAsGroup
            ? () => (
                <AgentGroupAvatar
                  avatar={groupMeta.avatar}
                  backgroundColor={groupMeta.backgroundColor}
                  memberAvatars={memberAvatars}
                />
              )
            : undefined
        }
        titleAddon={
          <>
            {isSupervisor && <Tag>{t('supervisor.label')}</Tag>}
            <RefreshingIndicator messageId={id} />
          </>
        }
        onAvatarClick={onAvatarClick}
        onMouseEnter={onMouseEnter}
      >
        {/*
          Wrap main chain + signal callbacks in a tight flex stack so the
          SignalCallbacks accordion sits visually inside the same "agent
          reply" block. The ChatItem body gap (16px) would otherwise stretch
          them apart into disconnected sections. Wake-up turns are steps of
          the main chain, each marked by its own task-completion notice.
        */}
        <Flexbox gap={4}>
          {children && children.length > 0 && (
            <Group
              enableProcessFold
              blocks={children}
              content={lastAssistantMsg?.content}
              contentId={groupChains.length > 0 ? undefined : contentId}
              continuations={groupChains}
              // Folding a finished turn's process is the default behavior now
              // (graduated from Labs) — always on for the conversation.
              defaultWorkflowExpandLevel={workflowExpandLevel}
              disableEditing={disableEditing}
              id={id}
              isLatestItem={isLatestItem}
              messageIndex={index}
            />
          )}
          {allSignalCallbacks.map((block) => (
            <SignalCallbacks block={block} key={block.sourceToolMessageId} />
          ))}
        </Flexbox>

        {aggregatedFileList.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <FileListViewer items={aggregatedFileList} />
          </div>
        )}
        {interrupted && <InterruptedHint />}
        {footerRender}
        {isSupervisor && isLatestItem && !disableEditing && <FlowRunActions />}
        <Suspense fallback={null}>
          {editing && contentId && <EditState content={lastAssistantMsg?.content} id={contentId} />}
        </Suspense>
      </ChatItem>
    );
  },
  isEqual,
);

export default GroupMessage;
