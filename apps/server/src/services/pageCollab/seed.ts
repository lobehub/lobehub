import type { LobeChatDatabase } from '@/database/type';
import { withHeadlessEditorLock } from '@/server/services/agentDocuments/headlessEditor';
import { DocumentService } from '@/server/services/document';
import { documentBodyBytes } from '@/server/services/document/writeLimit';
import { getResourceMeta } from '@/server/services/resourcePermission';

import { type PageCollabCrdt, pageCrdtOf, roomCrdtOf } from './crdt';
import { editorDataFromRow, type SerializedEditor } from './editorData';
import { movePageToLoro, PageMoveBusyError } from './migrate';
import { DEFAULT_ROOM_CAP_BYTES, ROOM_BYTES_PER_BODY_BYTE } from './roomBytes';
import { isPageHeldBySingleWriter } from './singleWriter';
import { storedPageSizeOf } from './size';

export type PageSeed =
  | { status: 'ok'; update: Uint8Array; workspaceId: string }
  | { estimatedRoomBytes: number; reason: 'room_cap'; roomCapBytes: number; status: 'too_large' }
  /**
   * `size_blocked`: the stored body is past its plan's limit and grace, so a room
   * would refuse every edit. `single_writer`: a member left the page's blocked
   * room and edits it alone ({@link isPageHeldBySingleWriter}).
   */
  | { reason: 'single_writer' | 'size_blocked'; status: 'too_large' }
  | { status: 'busy' | 'not_allowed' | 'not_found' };

export { DEFAULT_ROOM_CAP_BYTES, ROOM_BYTES_PER_BODY_BYTE } from './roomBytes';

export interface BuildPageSeedOptions {
  /** The cap of the room asking (`X-Room-Cap-Bytes`); see {@link DEFAULT_ROOM_CAP_BYTES}. */
  roomCapBytes?: number;
}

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
  { roomCapBytes = DEFAULT_ROOM_CAP_BYTES }: BuildPageSeedOptions = {},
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

  // A page too large for the room is refused before its seed is built: building
  // one holds the whole page in the editor and in Loro at once. The room answers
  // a refusal the same as its own; the editor then works without a room.
  if (crdt === 'loro') {
    const bodyBytes = stored.bodyBytes ?? documentBodyBytes(stored);
    const estimatedRoomBytes = Math.ceil(bodyBytes * ROOM_BYTES_PER_BODY_BYTE);
    if (estimatedRoomBytes > roomCapBytes) {
      return { estimatedRoomBytes, reason: 'room_cap', roomCapBytes, status: 'too_large' };
    }
    // A page that only takes shrinking opens on its stored body, edited alone.
    const size = await storedPageSizeOf(stored, meta);
    if (size.state === 'blocked') return { reason: 'size_blocked', status: 'too_large' };
    if (await isPageHeldBySingleWriter(documentId)) {
      return { reason: 'single_writer', status: 'too_large' };
    }
  }

  const editorData = await withHeadlessEditorLock(() => editorDataFromRow(stored));
  const update = await roomCrdtOf(crdt).buildSeed(editorData ?? emptyEditorData(), stored.title, {
    bodyBytes: stored.bodyBytes ?? documentBodyBytes(stored),
  });
  return { status: 'ok', update, workspaceId };
};

export const getPageRoomStatus = async (
  db: LobeChatDatabase,
  documentId: string,
): Promise<PageRoomStatus> => {
  const meta = await getResourceMeta(db, 'document', documentId);
  const workspaceId = meta?.workspaceId ?? null;
  return { exists: !!meta, inWorkspace: !!workspaceId, workspaceId };
};
