import { createHash } from 'node:crypto';

import type { DocumentSizeInfo, DocumentWriteSource } from '@lobechat/types';
import debug from 'debug';

import type { LobeChatDatabase } from '@/database/type';
import { DocumentService } from '@/server/services/document';
import type {
  DocumentHistoryAttribution,
  DocumentHistorySaveSource,
} from '@/server/services/document/types';
import { redisService } from '@/server/services/redis';
import { getResourceMeta } from '@/server/services/resourcePermission';

import { type PageCollabCrdt, pageCrdtOf, roomCrdtOf } from './crdt';
import { toStoredMarkdown } from './editorData';

const log = debug('lobe-server:page-collab:persist');

// jsonb does not keep key order, so the digest sorts keys first.
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
  );
};

const bodyDigest = (editorData: unknown) =>
  createHash('sha1')
    .update(JSON.stringify(canonical(editorData ?? null)))
    .digest('hex');

export class PageProjectionRejectedError extends Error {
  constructor(documentId: string, reason = 'the room holds blocks the projection lost') {
    super(`Refusing to persist page ${documentId}: ${reason}`);
    this.name = 'PageProjectionRejectedError';
  }
}

/**
 * A Yjs room on a page that moved to Loro. Answered as the gateway's
 * `ROOM_NOT_ALLOWED`: the room is soft-deleted and its people told, instead of
 * retrying a projection that can never be stored.
 */
export class PageRoomNotAllowedError extends Error {
  constructor(documentId: string) {
    super(`Page ${documentId} collaborates in its Loro room; this Yjs room is not stored`);
    this.name = 'PageRoomNotAllowedError';
  }
}

/**
 * Writes a room state to the stored page, the one place a collaborative page's
 * body reaches the `documents` row. The saved version is recorded under
 * `saveSource`, attributed to `history`. Resolves the stored page's size
 * against its limit, which the room relays to the people editing it, or
 * `undefined` when the page no longer exists.
 */
export const persistPageState = async (
  db: LobeChatDatabase,
  documentId: string,
  state: Uint8Array,
  options: {
    /** The CRDT `state` is in: the room it came from. */
    crdt?: PageCollabCrdt;
    history?: DocumentHistoryAttribution;
    saveSource: DocumentHistorySaveSource;
    /**
     * Who wrote the room's latest changes; decides whether the per-document
     * character limit applies. The room's own projection carries browser edits,
     * so it defaults to `user`.
     */
    writeSource?: DocumentWriteSource;
  },
): Promise<{ size: DocumentSizeInfo } | undefined> => {
  const meta = await getResourceMeta(db, 'document', documentId);
  if (!meta) return;

  const service = new DocumentService(db, meta.userId, meta.workspaceId ?? undefined);
  const row = await service.getDocumentById(documentId);
  if (!row) return;

  // A page lives in one room. A Yjs room an older client reopened after the page
  // moved to Loro holds a stale copy; storing it would overwrite the Loro room's.
  const crdt = options.crdt ?? 'yjs';
  const pageCrdt = pageCrdtOf(row);
  if (pageCrdt === 'loro' && crdt === 'yjs') throw new PageRoomNotAllowedError(documentId);
  if (pageCrdt !== crdt) {
    throw new PageProjectionRejectedError(
      documentId,
      `the page collaborates in its ${pageCrdt} room, not this ${crdt} one`,
    );
  }

  // Each CRDT takes the editor lock itself, if it reads the room on this thread.
  const { editorData, erasedBody, lostBlocks, markdown, title, version } =
    await roomCrdtOf(crdt).project(state);
  // A binding that fails to read the room exports an empty page; writing it
  // would erase the stored body and the version history's latest state.
  if (lostBlocks) throw new PageProjectionRejectedError(documentId);

  // An empty room that never erased anything never received the stored body,
  // e.g. a seed whose body push was lost. Projecting it would blank the page.
  if (!markdown.trim() && row.content?.trim() && !erasedBody()) {
    throw new PageProjectionRejectedError(documentId, 'the room never received the stored body');
  }

  // Every known writer of a room page's body goes through its room. A body that
  // changed since the last projection was written around it anyway; keep that
  // version as its own `system` entry in the history before the room replaces it.
  const lastProjected = await redisService.pageCollab.lastProjectedBody(documentId);
  const writtenOutsideRoom = lastProjected !== null && lastProjected !== bodyDigest(row.editorData);
  if (writtenOutsideRoom) log('page %s body was written outside its room', documentId);

  // A projection that drops most of the body may be a real delete or a room
  // that lost its content; either way the previous body stays recoverable.
  const previousLength = row.content?.length ?? 0;
  if (previousLength > 0 && markdown.length * 2 < previousLength) {
    console.warn(
      '[page-collab] room %s shrank the page from %d to %d characters',
      documentId,
      previousLength,
      markdown.length,
    );
    await service.trySaveCurrentDocumentHistory(documentId, 'system');
  }

  const { size } = await service.updateDocument(documentId, {
    content: toStoredMarkdown(row, markdown),
    editorData: editorData as unknown as Record<string, unknown>,
    history: options.history,
    origin: 'room-projection',
    writeSource: options.writeSource,
    ...(writtenOutsideRoom
      ? { breakAutosaveWindow: true, saveSource: 'system' as const }
      : { saveSource: options.saveSource }),
    ...(title ? { title } : {}),
  });
  await redisService.pageCollab.rememberProjectedBody(documentId, bodyDigest(editorData));
  // A conditional write accepts the room only while it is still at this state.
  await redisService.pageCollab.rememberPersistedRoomState(documentId, version);
  return { size };
};
