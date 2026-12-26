import debug from 'debug';

import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { isPageCollabEnabled } from './config';
import type { PageCollabCrdt } from './crdt';
import { createPageRoomClient, type PageRoomClient } from './roomClient';

const log = debug('lobe-server:page-collab:notify');

const ATTEMPTS = 3;
const RETRY_MS = 500;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const dropWithRetry = async (room: PageRoomClient, documentId: string, crdt: PageCollabCrdt) => {
  for (let attempt = 1; ; attempt++) {
    try {
      await room.dropRoom(documentId, crdt);
      return;
    } catch (error) {
      log('dropping %s room %s failed (attempt %d): %O', crdt, documentId, attempt, error);
      if (attempt >= ATTEMPTS) return;
      await sleep(RETRY_MS * 3 ** (attempt - 1));
    }
  }
};

// The gateway's daily patrol is the backstop, so a drop that never lands only
// keeps a room around a little longer.
export const dropPageRooms = (documentIds: string[]) => {
  if (documentIds.length === 0 || !isPageCollabEnabled()) return;
  const room = createPageRoomClient();
  if (!room) return;

  afterUnscoped(async () => {
    // A page may hold a Yjs room from an older client beside its Loro room.
    for (const documentId of documentIds) {
      for (const crdt of ['yjs', 'loro'] as const) await dropWithRetry(room, documentId, crdt);
    }
  });
};
