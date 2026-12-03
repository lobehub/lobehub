import type { LobeChatDatabase } from '@lobechat/database';

import { followAgentRename } from '@/database/repositories/channel/agentRename';

export interface OnAgentRenamedParams {
  agentId: string;
  db: LobeChatDatabase;
  /** The Agent's name fields before the rename. */
  previous: { name: string | null; slug: string | null; title: string | null };
}

/**
 * Follow-up for an Agent whose `name` or `title` changed, called after the rename has been
 * committed. Carries the new name into the conversations that still show the old one. A failure is
 * logged and never fails the rename.
 */
export async function onAgentRenamed({ agentId, db, previous }: OnAgentRenamedParams) {
  await followAgentRename(db, agentId, previous);
}
