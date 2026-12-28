import { documentService } from '@/services/document';
import { useDocumentStore } from '@/store/document';

import { reopenOnStoredBody } from './reopenOnStoredBody';

type LeaveResult = Awaited<ReturnType<typeof documentService.leaveBlockedRoom>>;

const leaving = new Map<string, Promise<LeaveResult>>();

/**
 * Drops the page's room that the page outgrew: past its plan's size limit, or
 * full for the room. Every member is told `doc_too_large` and goes on alone on
 * the stored body ({@link reopenOnStoredBody}); this page goes at once, without
 * waiting for that message, and resolves once its stored body is loaded. A room
 * that is no longer blocked stays, and the page's size it reports is shown.
 *
 * Every member's page asks when the room fills up, and again when the room tells
 * it it closed: one call per page while one is under way.
 */
export const leaveBlockedRoom = (documentId: string): Promise<LeaveResult> => {
  const pending = leaving.get(documentId);
  if (pending) return pending;

  const run = (async () => {
    const result = await documentService.leaveBlockedRoom(documentId);
    if (result.dropped) await reopenOnStoredBody(documentId);
    else if (result.size) useDocumentStore.getState().setDocumentSize(documentId, result.size);
    return result;
  })().finally(() => leaving.delete(documentId));

  leaving.set(documentId, run);
  return run;
};
