import type { DocumentSizeInfo } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import { EditLockService } from '@/server/services/editLock';
import { redisService } from '@/server/services/redis';

import { createPageRoomClient } from './roomClient';
import { getStoredPageSize } from './size';

/**
 * Whether a page's members left its size-blocked room and one of them is
 * editing it alone now: marked by {@link leaveBlockedPageRoom} and its edit lock
 * is held. A new room for it would fork the page, so its seed is refused.
 *
 * The marker is not enough on its own: the stored body may be back in the grace
 * (the edits that blocked it lived only in the dropped room), and the member
 * leaves without telling anyone. Once nobody holds the lock, the marker goes.
 */
export const isPageHeldBySingleWriter = async (documentId: string): Promise<boolean> => {
  if (!(await redisService.pageCollab.isSingleWriterMarked(documentId))) return false;
  // Any holder: the lock is the page's, whoever's session holds it.
  if (await new EditLockService('system').getActiveLock('document', documentId)) return true;
  await redisService.pageCollab.clearSingleWriter(documentId);
  return false;
};

export interface LeaveBlockedPageRoomResult {
  /** The room was dropped; its members now edit the stored body one at a time. */
  dropped: boolean;
  /** The stored page's size, when the room was no longer blocked and stays. */
  size?: DocumentSizeInfo;
}

/**
 * Drops a page's size-blocked Loro room so its members can trim the page on its
 * stored body, under the edit lock (`document.leaveBlockedRoom`). The room's
 * unprojected edits are the ones the size limit refused; they are discarded,
 * and the room tells every member `doc_too_large`. A room that is no longer
 * blocked stays, and the stored page's size is answered instead.
 */
export const leaveBlockedPageRoom = async (
  db: LobeChatDatabase,
  documentId: string,
): Promise<LeaveBlockedPageRoomResult> => {
  const room = createPageRoomClient();
  if (!room) return { dropped: false };

  // Before the drop: a member told to leave may reopen the page at once.
  await redisService.pageCollab.markSingleWriter(documentId);
  let outcome: 'dropped' | 'not_blocked';
  try {
    outcome = await room.leaveBlockedRoom(documentId);
  } catch (error) {
    await redisService.pageCollab.clearSingleWriter(documentId);
    throw error;
  }
  if (outcome === 'dropped') return { dropped: true };

  await redisService.pageCollab.clearSingleWriter(documentId);
  return { dropped: false, size: await getStoredPageSize(db, documentId) };
};
