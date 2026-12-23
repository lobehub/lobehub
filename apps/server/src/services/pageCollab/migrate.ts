import { DocumentModel } from '@/database/models/document';
import type { LobeChatDatabase } from '@/database/type';
import { getResourceMeta } from '@/server/services/resourcePermission';

import { pageCrdtOf } from './crdt';
import { createPageRoomClient } from './roomClient';

/** The page's Yjs room still holds edits it could not store yet; moving now would lose them. */
export class PageMoveBusyError extends Error {
  constructor(documentId: string) {
    super(`Page ${documentId} still has edits its Yjs room has not stored`);
    this.name = 'PageMoveBusyError';
  }
}

/**
 * Moves a workspace page onto Loro, once: the Yjs room a client released before
 * Loro may hold is stored and dropped, then the page is marked `collabCrdt: 'loro'`
 * and only its Loro room is used from then on. A Yjs history does not convert,
 * so the Loro room starts from the stored page.
 *
 * The gateway's drop projects a room with unstored edits before removing it; one
 * whose projection keeps failing stays, and the move fails with
 * {@link PageMoveBusyError} until a later attempt finds it stored.
 */
export const movePageToLoro = async (db: LobeChatDatabase, documentId: string) => {
  const meta = await getResourceMeta(db, 'document', documentId);
  if (!meta) throw new Error(`Page document not found: ${documentId}`);
  const model = new DocumentModel(db, meta.userId, meta.workspaceId ?? undefined);
  if (pageCrdtOf(await model.findById(documentId)) === 'loro') return;

  const room = createPageRoomClient();
  if (room) {
    const { pending } = await room.dropRoom(documentId, 'yjs', { reason: 'moved' });
    if (pending) throw new PageMoveBusyError(documentId);
  }
  await model.setCollabCrdt(documentId, 'loro');
};
