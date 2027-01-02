import type { FlowMemberResult } from '@lobechat/builtin-tool-group-management';
import type { ConversationContext } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { memo, type ReactNode, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ConversationProvider, PendingInterventionBar } from '@/features/Conversation';
import { getPendingInterventions } from '@/features/Conversation/store/slices/data/pendingInterventions';
import { useOperationState } from '@/hooks/useOperationState';
import { useChatStore } from '@/store/chat';

import FlowAvatar, { useFlowPersonName } from './FlowAvatar';
import { useGroupPanelStore } from './store';
import { useFlowMember } from './useFlowMember';
import { useFlowRuns } from './useFlowRuns';

interface ApprovalProps {
  context: ConversationContext;
  member: FlowMemberResult;
}

/** One member's question, answered in the thread it works in. */
const Approval = memo<ApprovalProps>(({ context, member }) => {
  const { t } = useTranslation('agentGroup');
  const getName = useFlowPersonName(context.groupId);
  // Keeps its work up to date also when the card is scrolled out of the list.
  const { messages, threadId } = useFlowMember(context, member, { active: true, now: 0 });
  const threadContext = useMemo<ConversationContext>(
    () => ({
      agentId: member.agentId,
      scope: 'thread',
      threadId,
      topicId: context.topicId,
    }),
    [context.topicId, member.agentId, threadId],
  );
  const operationState = useOperationState(threadContext);

  // No message list is on screen for this thread, so nothing else loads it.
  const isAsking = !!member.awaitsApproval && !!threadId;
  const useFetchMessages = useChatStore((s) => s.useFetchMessages);
  const refreshMessages = useChatStore((s) => s.refreshMessages);
  useFetchMessages(threadContext, { skipFetch: !isAsking, syncInterventions: true });

  // The status poll sees a next question first; it may come before the last one is gone.
  const askedIds = getPendingInterventions(messages ?? [])
    .map((item) => item.toolMessageId)
    .join();
  useEffect(() => {
    if (threadId && askedIds) void refreshMessages(threadContext);
  }, [askedIds, refreshMessages, threadContext, threadId]);

  // It is answered right here: the app-wide notice does not have to ask as well.
  const setAskingThread = useGroupPanelStore((s) => s.setAskingThread);
  useEffect(() => {
    if (!isAsking) return;
    setAskingThread(threadId);
    return () => setAskingThread(undefined);
  }, [isAsking, setAskingThread, threadId]);

  if (!isAsking) return null;

  return (
    <Flexbox data-testid={'flow-member-approval'} gap={8} paddingBlock={8} paddingInline={16}>
      <Flexbox horizontal align={'center'} gap={8}>
        <FlowAvatar agentId={member.agentId} groupId={context.groupId} />
        <Text ellipsis>{t('flow.member.needsApproval', { name: getName(member.agentId) })}</Text>
      </Flexbox>
      <ConversationProvider context={threadContext} operationState={operationState}>
        <PendingInterventionBar />
      </ConversationProvider>
    </Flexbox>
  );
});

Approval.displayName = 'FlowMemberApprovalItem';

interface MemberApprovalProps {
  children: ReactNode;
  context: ConversationContext;
}

/**
 * A member that asks to use a tool does so in its own thread, which nobody has
 * open. Its question takes the place of the composer, as in any conversation.
 */
const MemberApproval = memo<MemberApprovalProps>(({ children, context }) => {
  const { latest } = useFlowRuns(context);
  const members =
    latest?.status === 'running'
      ? (latest.executions.at(-1)?.members.filter((member) => member.status === 'pending') ?? [])
      : [];
  // One at a time: the next one shows up when this one is answered.
  const asking = members.find((member) => member.awaitsApproval);

  return (
    <>
      {members.map((member) => (
        <Approval
          context={context}
          key={member.messageId}
          member={member === asking ? member : { ...member, awaitsApproval: false }}
        />
      ))}
      {/* Stays mounted so that a draft is still there afterwards. */}
      <div style={{ display: asking ? 'none' : 'contents' }}>{children}</div>
    </>
  );
});

MemberApproval.displayName = 'FlowMemberApproval';

export default MemberApproval;
