import {
  assertCanViewConversationTargets,
  assertCanViewTopicTargets,
  type ConversationGuardCtx,
  type ConversationVisibilityRef,
  createConversationViewFilter,
} from './conversationResourceGuard';

/**
 * Assert `view` on the conversation a message read is narrowed to. Ownership
 * (`buildWorkspaceWhere`) matches every member's messages, so a `topicId` or
 * `agentId` filter names a conversation the caller must be allowed to read.
 * Personal mode and an unfiltered call cost nothing.
 */
export const assertCanViewMessageFilters = async (
  ctx: ConversationGuardCtx,
  filters: { agentId?: string | null; topicId?: string | null } | undefined,
): Promise<void> => {
  if (!ctx.workspaceId || !filters) return;
  if (filters.topicId) await assertCanViewTopicTargets(ctx, [filters.topicId]);
  if (filters.agentId) await assertCanViewConversationTargets(ctx, [{ agentId: filters.agentId }]);
};

/**
 * Drop the message rows of conversations the caller may not `view` from a
 * workspace-wide result page (search, listing). One verdict per conversation,
 * so the page costs no query per row.
 */
export const filterViewableMessageRows = async <T extends ConversationVisibilityRef>(
  ctx: ConversationGuardCtx,
  rows: T[],
): Promise<T[]> => {
  const visible = await createConversationViewFilter(ctx, rows);
  return rows.filter((row) => visible(row));
};
