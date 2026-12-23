import type { LobeChatDatabase } from '@/database/type';
import { withHeadlessEditorLock } from '@/server/services/agentDocuments/headlessEditor';
import { DocumentService } from '@/server/services/document';
import { getResourceMeta } from '@/server/services/resourcePermission';

import { type PageCollabCrdt, pageCrdtOf, roomCrdtOf } from './crdt';
import { editorDataFromRow, type SerializedEditor } from './editorData';
import { movePageToLoro, PageMoveBusyError } from './migrate';

export type PageSeed =
  | { status: 'ok'; update: Uint8Array; workspaceId: string }
  | { status: 'busy' | 'not_allowed' | 'not_found' };

export interface PageRoomStatus {
  exists: boolean;
  inWorkspace: boolean;
  workspaceId: string | null;
}

// The room asks for its seed once, so it is the only tree the page ever has;
// an empty page still needs a root, or the next writer would create a second one.
export const emptyEditorData = (): SerializedEditor =>
  ({
    root: {
      children: [
        {
          children: [],
          direction: null,
          format: '',
          indent: 0,
          textFormat: 0,
          textStyle: '',
          type: 'paragraph',
          version: 1,
        },
      ],
      direction: null,
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  }) as unknown as SerializedEditor;

/**
 * The first state of a page's room. A Loro room is the page's room from now on:
 * a page still on Yjs moves first (its Yjs room stores what it holds and is
 * dropped), so the seed carries every edit made there. A Yjs room is refused for a
 * page that moved: only a client released before Loro still asks for one.
 */
export const buildPageSeed = async (
  db: LobeChatDatabase,
  documentId: string,
  crdt: PageCollabCrdt = 'yjs',
): Promise<PageSeed> => {
  const meta = await getResourceMeta(db, 'document', documentId);
  if (!meta) return { status: 'not_found' };
  if (!meta.workspaceId) return { status: 'not_allowed' };
  const workspaceId = meta.workspaceId;
  const documents = new DocumentService(db, meta.userId, workspaceId);

  let row = await documents.getDocumentById(documentId);
  if (!row) return { status: 'not_found' };
  if (crdt === 'yjs' && pageCrdtOf(row) === 'loro') return { status: 'not_allowed' };
  if (crdt === 'loro' && pageCrdtOf(row) !== 'loro') {
    try {
      await movePageToLoro(db, documentId);
    } catch (error) {
      if (error instanceof PageMoveBusyError) return { status: 'busy' };
      throw error;
    }
    // The Yjs room's last edits reached the stored page while it was dropped.
    row = await documents.getDocumentById(documentId);
    if (!row) return { status: 'not_found' };
  }
  const stored = row;

  return withHeadlessEditorLock(async () => {
    const seed = await roomCrdtOf(crdt).openFork(
      undefined,
      editorDataFromRow(stored) ?? emptyEditorData(),
    );
    try {
      if (stored.title) seed.setTitle(stored.title);
      return { status: 'ok', update: seed.encodeState(), workspaceId };
    } finally {
      seed.destroy();
    }
  });
};

export const getPageRoomStatus = async (
  db: LobeChatDatabase,
  documentId: string,
): Promise<PageRoomStatus> => {
  const meta = await getResourceMeta(db, 'document', documentId);
  const workspaceId = meta?.workspaceId ?? null;
  return { exists: !!meta, inWorkspace: !!workspaceId, workspaceId };
};
