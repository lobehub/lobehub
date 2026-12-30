import { AGENT_CHAT_URL } from '@lobechat/const';
import { useCallback } from 'react';

import { queueDraftForMainComposer } from '@/features/Conversation/composerDraftBus';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useAgentStore } from '@/store/agent';
import { builtinAgentSelectors } from '@/store/agent/selectors';

/**
 * The composer draft that starts a chat with an MCP server: its tool chip
 * followed by a space for the user's ask.
 *
 * It must be editor JSON with a real `action-tag` node, not Markdown: the
 * composer's Markdown reader drops a raw `<tool … />` tag, and the send reads
 * the turn's `selectedToolIds` (which enable the server for this topic even
 * when the agent has not switched it on) from the editor JSON, not the text.
 */
export const buildMcpChatDraft = (identifier: string, name: string) => {
  const label = name.replaceAll('"', "'");

  return {
    editorData: {
      root: {
        children: [
          {
            children: [
              {
                actionCategory: 'tool',
                actionLabel: label,
                actionType: identifier,
                type: 'action-tag',
                version: 1,
              },
              {
                detail: 0,
                format: 0,
                mode: 'normal',
                style: '',
                text: ' ',
                type: 'text',
                version: 1,
              },
            ],
            direction: null,
            format: '',
            indent: 0,
            textFormat: 0,
            textStyle: '',
            type: 'paragraph',
            version: 1,
          },
        ],
        direction: null,
        format: '',
        indent: 0,
        type: 'root',
        version: 1,
      },
    },
    /** Same draft as Markdown, which keeps `inputMessage` (and Send) in sync. */
    text: `<tool name="${identifier}" label="${label}" /> `,
  };
};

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
      const { editorData, text } = buildMcpChatDraft(identifier, name);
      // A targeted draft waits until the conversation settles on the agent's
      // new topic, so the navigation's topic switch cannot wipe it.
      queueDraftForMainComposer(text, { agentId: inboxAgentId }, { editorData });
      navigate(AGENT_CHAT_URL(inboxAgentId));
    },
    [inboxAgentId, navigate],
  );

  return inboxAgentId ? start : undefined;
};
