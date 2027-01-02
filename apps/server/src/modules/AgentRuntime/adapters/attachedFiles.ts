import type { AgentState } from '@lobechat/agent-runtime';

import { resolveConversationDocumentScope } from '@/server/services/agentDocuments/conversationScope';
import { visibleKnowledgeFiles } from '@/server/services/file/resolveKnowledgeFileContents';

import type { RuntimePromptContext } from '../context';

interface AttachedFile {
  content?: string | null;
  enabled?: boolean | null;
  id?: string | null;
  name?: string | null;
  originalCharCount?: number;
}

/**
 * The files attached to the agent, as the prompt shows them.
 *
 * A mount the caller cannot see comes back with a null id. Its empty source id would be
 * judged revoked by context replay and reset the history on every turn.
 */
export const attachedFiles = (files?: AttachedFile[], hiddenIds: string[] = []) =>
  files
    ?.filter(({ enabled, id }) => enabled === true && !!id && !hiddenIds.includes(id))
    .map((file) => ({
      content: file.content ?? '',
      fileId: file.id ?? '',
      filename: file.name ?? '',
      originalChars: file.originalCharCount,
    }));

/** The documents a run may use, by the conversation it answers in. */
export const documentScopeOf = (
  ctx: Partial<Pick<RuntimePromptContext, 'agentShareVisitor' | 'botContext' | 'topicId'>>,
  { origin, principal }: Pick<AgentState, 'origin' | 'principal'>,
) =>
  resolveConversationDocumentScope({
    agentShareVisitor: principal?.actor?.shareVisitor ?? ctx.agentShareVisitor,
    botContext: ctx.botContext ?? principal?.actor?.bot,
    topicId: ctx.topicId ?? origin?.topicId,
  });

/**
 * Which attached files this conversation may not use. A file goes in whole, so it
 * follows the rule of its document as well.
 */
export const listHiddenAttachments = async (
  ctx: RuntimePromptContext,
  state: Pick<AgentState, 'origin' | 'principal'>,
  fileIds: string[],
  agentId?: string,
) => {
  const visible = await visibleKnowledgeFiles({
    agentId,
    db: ctx.serverDB,
    files: fileIds.map((id) => ({ enabled: true, id })),
    scope: documentScopeOf(ctx, state),
    userId: ctx.userId,
    workspaceId: state.origin?.workspaceId ?? ctx.workspaceId,
  });
  const allowed = new Set(visible.map(({ id }) => id));
  return fileIds.filter((id) => !allowed.has(id));
};
