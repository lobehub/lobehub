import type { LobeChatDatabase } from '@lobechat/database';

export interface OnAgentRenamedParams {
  agentId: string;
  db: LobeChatDatabase;
  /** The Agent's name fields before the rename. */
  previous: { name: string | null; slug: string | null; title: string | null };
}

/**
 * Follow-up for an Agent whose `name` or `title` changed, called after the rename has been
 * committed. An implementation can carry the new name into conversations that still show the old
 * one. A failure is logged and never fails the rename. The default does nothing.
 */
export async function onAgentRenamed(_params: OnAgentRenamedParams): Promise<void> {}
