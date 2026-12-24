import { randomUUID } from 'node:crypto';

import debug from 'debug';
import type { Context } from 'hono';

import { getServerDB } from '@/database/core/db-adaptor';
import { FileS3, FileTooLargeError } from '@/server/modules/S3';
import { getDocumentSizeLimitErrorData } from '@/server/services/document/writeLimit';
import { persistPageState, resolveRoomAccess } from '@/server/services/pageCollab';
import type { PageCollabCrdt } from '@/server/services/pageCollab/crdt';
import {
  PageProjectionRejectedError,
  PageRoomNotAllowedError,
} from '@/server/services/pageCollab/persist';
import { fromBase64 } from '@/server/services/pageCollab/roomClient';
import { buildPageSeed, getPageRoomStatus, type PageSeed } from '@/server/services/pageCollab/seed';
import { getStoredPageSize } from '@/server/services/pageCollab/size';

const log = debug('lobe-server:agent:document-collab');

export async function documentAccess(c: Context): Promise<Response> {
  const documentId = c.req.query('documentId');
  const userId = c.req.query('userId');
  if (!documentId || !userId) return c.json({ error: 'documentId and userId are required' }, 400);

  const access = await resolveRoomAccess(
    await getServerDB(),
    userId,
    documentId,
    roomCrdtOfRequest(c),
  );
  return c.json({ access });
}

export async function documentSeed(c: Context): Promise<Response> {
  const documentId = c.req.query('documentId');
  if (!documentId) return c.json({ code: 'INVALID', error: 'documentId is required' }, 400);

  const seed = await buildPageSeed(await getServerDB(), documentId, roomCrdtOfRequest(c), {
    roomCapBytes: roomCapBytesOfRequest(c),
  });
  if (seed.status === 'not_found') {
    return c.json({ code: 'DOCUMENT_NOT_FOUND', error: 'Document not found' }, 404);
  }
  if (seed.status === 'too_large') {
    // The code the room already reads as "too large to collaborate" (gateway #41).
    return c.json({ code: 'DOC_TOO_LARGE', error: seedRefusalMessage(seed) }, 413);
  }
  if (seed.status === 'busy') {
    // The room reads anything but not-found and not-allowed as "try again later".
    return c.json({ code: 'ROOM_BUSY', error: 'The page is still leaving its Yjs room' }, 503);
  }
  if (seed.status !== 'ok') {
    return c.json(
      { code: 'ROOM_NOT_ALLOWED', error: 'Only workspace pages have rooms in this format' },
      403,
    );
  }
  return new Response(Buffer.from(seed.update), {
    headers: { 'Content-Type': 'application/octet-stream', 'X-Workspace-Id': seed.workspaceId },
  });
}

const seedRefusalMessage = (seed: Extract<PageSeed, { status: 'too_large' }>) => {
  switch (seed.reason) {
    case 'room_cap': {
      return `The page would take about ${seed.estimatedRoomBytes} bytes, over the room's ${seed.roomCapBytes}`;
    }
    case 'size_blocked': {
      return "The page is past its plan's size limit; it is edited without a room";
    }
    case 'single_writer': {
      return 'The page is being edited without a room after leaving its blocked room';
    }
  }
};

/**
 * The stored page's size against its plan. A clean room blocked by the size
 * limit has nothing to project, so it asks here to learn of a plan upgrade.
 */
export async function documentSize(c: Context): Promise<Response> {
  const documentId = c.req.query('documentId');
  if (!documentId) return c.json({ code: 'INVALID', error: 'documentId is required' }, 400);

  const size = await getStoredPageSize(await getServerDB(), documentId);
  if (!size) return c.json({ code: 'DOCUMENT_NOT_FOUND', error: 'Document not found' }, 404);
  return c.json({ size });
}

/** The cap of the room asking for a seed, in bytes; `undefined` when it sent none or no size. */
const roomCapBytesOfRequest = (c: Context): number | undefined => {
  const value = Number(c.req.header('X-Room-Cap-Bytes'));
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
};

/** A Loro room (document-room Worker) tags its calls; a Yjs room sends nothing. */
const roomCrdtOfRequest = (c: Context): PageCollabCrdt =>
  c.req.query('crdt') === 'loro' || c.req.header('X-Room-Crdt') === 'loro' ? 'loro' : 'yjs';

export async function documentRoomStatus(c: Context): Promise<Response> {
  const documentId = c.req.query('documentId');
  if (!documentId) return c.json({ code: 'INVALID', error: 'documentId is required' }, 400);

  return c.json(await getPageRoomStatus(await getServerDB(), documentId));
}

// Above this a projection sent in the request body could not have passed the
// platform's request cap anyway; the room's own cap is lower. A projection by
// snapshot key is not bound by it.
const MAX_PROJECTION_BYTES = 4 * 1024 * 1024;
// Memory guard for a snapshot read back from S3, well above the room's own cap.
const MAX_SNAPSHOT_PROJECTION_BYTES = 64 * 1024 * 1024;
const PROJECTION_SIZE_WARNING_BYTES = 1.5 * 1024 * 1024;

interface ProjectionRequest {
  actors?: unknown;
  documentId?: string;
  epoch?: string;
  sizeBytes?: number;
  /** S3 key of the room state the room uploaded through `documentProjectionUploadUrl`. */
  snapshotKey?: string;
  update?: Uint8Array;
}

/** Snapshots a room uploads for one document live under this prefix. */
const projectionSnapshotPrefix = (documentId: string) =>
  `document-projections/${encodeURIComponent(documentId)}/`;

/** The file store, or `null` on a deployment without S3. */
const getProjectionS3 = (): FileS3 | null => {
  try {
    return new FileS3();
  } catch {
    return null;
  }
};

const isMissingObject = (error: unknown) => {
  const { $metadata, name } = (error ?? {}) as {
    $metadata?: { httpStatusCode?: number };
    name?: string;
  };
  return $metadata?.httpStatusCode === 404 || name === 'NoSuchKey' || name === 'NotFound';
};

/**
 * A presigned PUT the room uploads its full state to before projecting it by
 * key, so the state never travels in a request body. Answers 404 without S3:
 * the room then falls back to sending the state in the body.
 */
export async function documentProjectionUploadUrl(c: Context): Promise<Response> {
  const documentId = c.req.query('documentId');
  if (!documentId) return c.json({ code: 'INVALID', error: 'documentId is required' }, 400);

  const s3 = getProjectionS3();
  if (!s3) {
    return c.json(
      { code: 'PROJECTION_UPLOAD_UNAVAILABLE', error: 'Snapshot upload is not configured' },
      404,
    );
  }

  const epoch = encodeURIComponent(c.req.query('epoch') || 'none');
  const key = `${projectionSnapshotPrefix(documentId)}${epoch}/${randomUUID()}.bin`;
  const upload = await s3.createPreSignedUpload(key, undefined, { private: true });
  return c.json({ key, url: upload.url, ...(upload.headers ? { headers: upload.headers } : {}) });
}

const parseActors = (value: string | undefined) => {
  if (!value) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
};

// The room sends a snapshot key with an empty JSON body, or binary Yjs; a room
// released before either sends base64 JSON. The key is read before the body:
// its empty body is what makes a server without this path refuse it.
const readProjection = async (c: Context): Promise<ProjectionRequest> => {
  const snapshotKey = c.req.header('X-Room-Snapshot-Key');
  if (snapshotKey) {
    const sizeHeader = Number(c.req.header('X-Room-Size-Bytes'));
    return {
      actors: parseActors(c.req.header('X-Room-Actors')),
      documentId: c.req.query('documentId'),
      epoch: c.req.query('epoch'),
      sizeBytes: Number.isFinite(sizeHeader) ? sizeHeader : undefined,
      snapshotKey,
    };
  }

  if (c.req.header('Content-Type')?.startsWith('application/octet-stream')) {
    const sizeHeader = Number(c.req.header('X-Room-Size-Bytes'));
    return {
      actors: parseActors(c.req.header('X-Room-Actors')),
      documentId: c.req.query('documentId'),
      epoch: c.req.query('epoch'),
      sizeBytes: Number.isFinite(sizeHeader) ? sizeHeader : undefined,
      update: new Uint8Array(await c.req.arrayBuffer()),
    };
  }

  const body = (await c.req.json().catch(() => null)) as {
    actors?: unknown;
    documentId?: string;
    epoch?: string;
    update?: unknown;
  } | null;
  return {
    actors: body?.actors,
    documentId: body?.documentId,
    epoch: body?.epoch,
    update: typeof body?.update === 'string' ? fromBase64(body.update) : undefined,
  };
};

type SnapshotRead = { update: Uint8Array } | { response: Response };

/** The uploaded room state, removed once read: every projection uploads a new one. */
const readSnapshot = async (
  c: Context,
  documentId: string,
  snapshotKey: string,
): Promise<SnapshotRead> => {
  if (!snapshotKey.startsWith(projectionSnapshotPrefix(documentId))) {
    return {
      response: c.json({ code: 'INVALID', error: 'Snapshot key belongs to another page' }, 400),
    };
  }
  const s3 = getProjectionS3();
  if (!s3) {
    return {
      response: c.json({ code: 'INTERNAL', error: 'Snapshot storage is not configured' }, 500),
    };
  }

  try {
    const update = await s3.getFileByteArray(snapshotKey, {
      maxBytes: MAX_SNAPSHOT_PROJECTION_BYTES,
      op: 'documentProjection.snapshot',
    });
    void s3.deleteFile(snapshotKey).catch((error: unknown) => {
      log('failed to delete projected snapshot %s: %O', snapshotKey, error);
    });
    return { update };
  } catch (error) {
    if (error instanceof FileTooLargeError) {
      return {
        response: c.json(
          { code: 'DOC_TOO_LARGE', error: 'Room state is too large to project' },
          413,
        ),
      };
    }
    if (isMissingObject(error)) {
      return {
        response: c.json({ code: 'SNAPSHOT_NOT_FOUND', error: 'Snapshot was not uploaded' }, 400),
      };
    }
    throw error;
  }
};

export async function documentProjection(c: Context): Promise<Response> {
  const request = await readProjection(c);
  const { actors, documentId, epoch, sizeBytes, snapshotKey } = request;
  if (!documentId || (!request.update && !snapshotKey)) {
    return c.json({ code: 'INVALID', error: 'documentId and update are required' }, 400);
  }
  let update: Uint8Array;
  if (snapshotKey) {
    const snapshot = await readSnapshot(c, documentId, snapshotKey);
    if ('response' in snapshot) return snapshot.response;
    update = snapshot.update;
  } else {
    update = request.update!;
    if (update.byteLength > MAX_PROJECTION_BYTES) {
      return c.json({ code: 'DOC_TOO_LARGE', error: 'Room state is too large to project' }, 413);
    }
  }
  const roomBytes = sizeBytes ?? update.byteLength;
  if (roomBytes >= PROJECTION_SIZE_WARNING_BYTES) {
    console.warn('[document-projection] room %s holds %d bytes', documentId, roomBytes);
  }

  try {
    const crdt = roomCrdtOfRequest(c);
    const projected = await persistPageState(await getServerDB(), documentId, update, {
      ...(crdt === 'loro' ? { crdt } : {}),
      history: { editorIds: roomEditorIds(actors) },
      saveSource: 'autosave',
    });
    if (!projected) return c.json({ code: 'DOCUMENT_NOT_FOUND', error: 'Document not found' }, 404);
    // The room keeps the latest size and relays it to the people editing (`doc_size`).
    return c.json({ ok: true, size: projected.size });
  } catch (error) {
    log('projection failed for %s (epoch %s): %O', documentId, epoch, error);
    if (error instanceof PageRoomNotAllowedError) {
      return c.json({ code: 'ROOM_NOT_ALLOWED', error: error.message }, 403);
    }
    if (error instanceof PageProjectionRejectedError) {
      return c.json({ code: 'PROJECTION_REJECTED', error: error.message }, 409);
    }
    // The room grew the page past its plan's limit. The stored page keeps its
    // last accepted version; the room relays the refusal to the people editing.
    const sizeLimit = getDocumentSizeLimitErrorData(error);
    if (sizeLimit) {
      return c.json({ ...sizeLimit, error: (error as Error).message }, 422);
    }
    console.error('[document-projection] failed for %s:', documentId, error);
    return c.json({ code: 'INTERNAL', error: (error as Error).message }, 500);
  }
}

// Agent and external pushes are recorded by the server when it makes them;
// only people editing in the room are attributed here.
const roomEditorIds = (actors: unknown) =>
  Array.isArray(actors)
    ? actors.filter(
        (actor): actor is string =>
          typeof actor === 'string' && !!actor && !/^(?:agent|external|bootstrap)\b/.test(actor),
      )
    : undefined;
