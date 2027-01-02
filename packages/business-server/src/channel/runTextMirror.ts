import type { LobeChatDatabase } from '@lobechat/database';

/**
 * Called when a run may have said something new between its tool calls, once it is stored, so the
 * conversation it answers can show it. Best-effort. The default does nothing.
 */
export const mirrorRunTextToChannel = async (
  _db: LobeChatDatabase,
  _run: { operationId: string; topicId: string },
): Promise<void> => {};
