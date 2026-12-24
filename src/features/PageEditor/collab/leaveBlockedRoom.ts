import { documentService } from '@/services/document';
import { useDocumentStore } from '@/store/document';

import { reopenOnStoredBody } from './reopenOnStoredBody';

/**
 * "Switch to solo editing to trim": drops the page's room that the size limit
 * made read-only. Every member is told `doc_too_large` and goes on alone on the
 * stored body ({@link reopenOnStoredBody}); this page goes at once, without
 * waiting for that message, and resolves once its stored body is loaded. A room
 * that is no longer blocked stays, and the page's size it reports is shown.
 */
export const leaveBlockedRoom = async (documentId: string) => {
  const result = await documentService.leaveBlockedRoom(documentId);
  if (result.dropped) await reopenOnStoredBody(documentId);
  else if (result.size) useDocumentStore.getState().setDocumentSize(documentId, result.size);
  return result;
};
