import type { ConversationContext } from '@lobechat/types';

import type { ChatStore } from '@/store/chat/store';

import { AI_RUNTIME_OPERATION_TYPES } from '../../../operation/types';

/** How the client run that held the topic ended. */
export type ClientTopicRunDisposition = 'cancelled' | 'failed' | 'success';

interface ReleaseClientTopicRunParams {
  /** A run's send-time context, or its operation's (where `agentId` is optional). */
  context: Partial<Pick<ConversationContext, 'agentId' | 'groupId' | 'scope' | 'topicId'>>;
  disposition: ClientTopicRunDisposition | undefined;
  /** The run that is giving the topic back; never counted as a newer run. */
  operationId: string;
}

/**
 * The one terminal write for the `running` status a client run persists on its
 * topic at start (`executeClientAgent`). Every way a client run ends goes
 * through here: a normal end or Stop (`completeRun`), a final LLM error
 * (`ClientLLMTransport`), and a run that throws before it reaches either.
 *
 * - A sub-agent never wrote `running` (it shares its parent's topic), so it has
 *   nothing to give back.
 * - A newer top-level run on the same topic owns the status now; leave it.
 * - A clean end the user is not watching is owned by `markTopicUnread`
 *   (`unread`); skip it so the two never race over the field.
 * - Everything else (watching, error, Stop) goes back to `active`.
 *
 * Never rejects: a failed persist is logged, and the sidebar sweep remains the
 * backstop.
 */
export const releaseClientTopicRun = async (
  get: () => ChatStore,
  { context, disposition, operationId }: ReleaseClientTopicRunParams,
): Promise<void> => {
  const { agentId, groupId, scope, topicId } = context;
  if (!topicId || scope === 'sub_agent') return;

  const hasNewerRuntime = Object.values(get().operations).some(
    (candidate) =>
      candidate.id !== operationId &&
      candidate.status === 'running' &&
      AI_RUNTIME_OPERATION_TYPES.includes(candidate.type) &&
      candidate.context.topicId === topicId &&
      candidate.context.agentId === agentId &&
      candidate.context.groupId === groupId &&
      !candidate.parentOperationId,
  );
  if (hasNewerRuntime) return;

  if (disposition === 'success' && get().activeTopicId !== topicId) return;

  try {
    // Carry the group scope through, exactly like the start write does. Without
    // it `updateTopicStatus` derives `group_agent` from agentId+groupId and the
    // in-memory patch lands in the wrong bucket, leaving the visible group
    // topic's spinner stuck until the next refetch.
    await get().updateTopicStatus?.({
      agentId,
      groupId,
      ...(scope === 'group' || scope === 'group_agent' ? { scope } : {}),
      status: 'active',
      topicId,
    });
  } catch (error) {
    console.error('[releaseClientTopicRun] topic status reset failed:', error);
  }
};
