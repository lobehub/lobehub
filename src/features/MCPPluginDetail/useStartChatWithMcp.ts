import { AGENT_CHAT_URL } from '@lobechat/const';
import { useCallback } from 'react';

import { queueDraftForMainComposer } from '@/features/Conversation/composerDraftBus';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useAgentStore } from '@/store/agent';
import { builtinAgentSelectors } from '@/store/agent/selectors';

/**
 * The composer draft that starts a chat with an MCP server: its tool chip, so
 * the run enables the server for this topic even when the agent has not
 * switched it on (`selectedToolIds`), followed by a space for the user's ask.
 */
export const buildMcpChatDraft = (identifier: string, name: string) =>
  `<tool name="${identifier}" label="${name.replaceAll('"', "'")}" /> `;

/**
 * Open a new LobeAI topic with the MCP server's chip staged in the composer,
 * unsent. Returns `undefined` until the inbox agent is known.
 */
export const useStartChatWithMcp = () => {
  const navigate = useWorkspaceAwareNavigate();
  const inboxAgentId = useAgentStore(builtinAgentSelectors.inboxAgentId);

  const start = useCallback(
    (identifier: string, name: string) => {
      if (!inboxAgentId) return;
      // A targeted draft waits until the conversation settles on the agent's
      // new topic, so the navigation's topic switch cannot wipe it.
      queueDraftForMainComposer(buildMcpChatDraft(identifier, name), { agentId: inboxAgentId });
      navigate(AGENT_CHAT_URL(inboxAgentId));
    },
    [inboxAgentId, navigate],
  );

  return inboxAgentId ? start : undefined;
};
