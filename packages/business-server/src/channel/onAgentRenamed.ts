import type { LobeChatDatabase } from '@lobechat/database';

export interface OnAgentRenamedParams {
  agentId: string;
  db: LobeChatDatabase;
  /** The Agent's profile fields before the change. */
  previous: {
    avatar?: string | null;
    /** The gender its character card names. */
    gender?: string | null;
    name: string | null;
    slug: string | null;
    title: string | null;
    /** The voice picked for it on a call. */
    voice?: string | null;
  };
}

/**
 * Follow-up for an Agent whose `name`, `title`, `avatar`, gender or call voice changed, called
 * after the change has been committed. An implementation can carry the new name into conversations that still show the
 * old one, and tell their synced copies the rest changed. A failure is logged and never fails the
 * change. The default does nothing.
 */
export async function onAgentRenamed(_params: OnAgentRenamedParams): Promise<void> {}
