import type { ConversationContext } from '@lobechat/types';

import type { ChatStore } from '@/store/chat/store';

/**
 * The agent or group a builder conversation configures. Its own `agentId` is the builder agent
 * every workspace member shares, so without this the server neither routes the builder's tools to
 * the target nor knows that the conversation is about a private one.
 */
export const resolveBuilderTarget = (
  context: ConversationContext,
  { activeAgentId, activeGroupId }: Pick<ChatStore, 'activeAgentId' | 'activeGroupId'>,
): { editingAgentId?: string; editingGroupId?: string } => ({
  // `AgentBuilderProvider` keeps `activeAgentId` on the agent being edited.
  ...(context.scope === 'agent_builder' && { editingAgentId: activeAgentId ?? undefined }),
  // The builder conversation is keyed by the builder agent and carries no groupId, so the message
  // map key and the group's own chat stay separate. The context value wins, and every surface that
  // opens this scope sets it from its own route/group: it is fixed for the run, so a mid-run
  // navigation cannot stamp a different group than the panel reads from. `activeGroupId` is a last
  // resort for a caller that forgot, and may already be stale after an async preflight.
  ...(context.scope === 'group_agent_builder' && {
    editingGroupId: context.editingGroupId ?? activeGroupId,
  }),
});
