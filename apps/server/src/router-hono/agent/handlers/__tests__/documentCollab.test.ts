// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as S3Module from '@/server/modules/S3';

import {
  documentAccess,
  documentProjection,
  documentProjectionUploadUrl,
  documentRoomStatus,
  documentSeed,
  documentSize,
} from '../documentCollab';

const { buildPageSeed, getPageRoomStatus, persistPageState, resolveRoomAccess } = vi.hoisted(
  () => ({
    buildPageSeed: vi.fn(),
    getPageRoomStatus: vi.fn(),
    persistPageState: vi.fn(),
    resolveRoomAccess: vi.fn(),
  }),
);

vi.mock('@/server/services/pageCollab/seed', () => ({ buildPageSeed, getPageRoomStatus }));

const { getStoredPageSize } = vi.hoisted(() => ({ getStoredPageSize: vi.fn() }));
vi.mock('@/server/services/pageCollab/size', () => ({ getStoredPageSize }));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => ({}) }));

vi.mock('@/server/services/pageCollab', () => ({ persistPageState, resolveRoomAccess }));

const { s3 } = vi.hoisted(() => ({
  s3: {
    configured: true,
    createPreSignedUpload: vi.fn(),
    deleteFile: vi.fn(),
    getFileByteArray: vi.fn(),
  },
}));

vi.mock('@/server/modules/S3', async (importOriginal) => {
  const actual = await importOriginal<typeof S3Module>();
  return {
    FileS3: class {
      createPreSignedUpload = s3.createPreSignedUpload;
      deleteFile = s3.deleteFile;
      getFileByteArray = s3.getFileByteArray;

      constructor() {
        if (!s3.configured) throw new Error('S3 environment variables are not set completely');
      }
    },
    FileTooLargeError: actual.FileTooLargeError,
  };
});

const buildContext = (options: {
  body?: unknown;
  bytes?: Uint8Array;
  headers?: Record<string, string>;
  query?: Record<string, string>;
}) => {
  const headers = new Headers(options.headers);
  return {
    json: (b: any, status = 200) => Response.json(b, { status }),
    req: {
      arrayBuffer: async () => options.bytes?.slice().buffer ?? new ArrayBuffer(0),
      header: (name: string) => headers.get(name) ?? undefined,
      json: async () => options.body,
      query: (name: string) => options.query?.[name],
    },
  } as any;
};

describe('documentAccess', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requires a document and a user', async () => {
    const res = await documentAccess(buildContext({ query: { documentId: 'doc_1' } }));

    expect(res.status).toBe(400);
    expect(resolveRoomAccess).not.toHaveBeenCalled();
  });

  it('asks for the access of the Loro room when the room says it is one', async () => {
    resolveRoomAccess.mockResolvedValue('edit');

    await documentAccess(
      buildContext({
        headers: { 'X-Room-Crdt': 'loro' },
        query: { documentId: 'doc_1', userId: 'u1' },
      }),
    );
    await documentAccess(buildContext({ query: { documentId: 'doc_1', userId: 'u1' } }));

    expect(resolveRoomAccess.mock.calls.map((call) => call[3])).toEqual(['loro', 'yjs']);
  });

  it('returns the user access to the page', async () => {
    resolveRoomAccess.mockResolvedValue('view');

    const res = await documentAccess(
      buildContext({ query: { documentId: 'doc_1', userId: 'u1' } }),
    );

    expect(await res.json()).toEqual({ access: 'view' });
    expect(resolveRoomAccess).toHaveBeenCalledWith({}, 'u1', 'doc_1', 'yjs');
  });
});

const SIZE = { bodyBytes: 430_000, limit: 524_288, plan: 'free', state: 'warn' };

describe('documentProjection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistPageState.mockResolvedValue({ size: SIZE });
  });

  const project = (body: unknown) => documentProjection(buildContext({ body }));

  it('requires a document and an update', async () => {
    expect((await project({ documentId: 'doc_1' })).status).toBe(400);
    expect(persistPageState).not.toHaveBeenCalled();
  });

  it('persists the room state as autosave attributed to the people editing in it', async () => {
    const res = await project({
      actors: ['u1', 'agent:u1', 'external:u2', 'bootstrap', 'u2', 42],
      documentId: 'doc_1',
      update: Buffer.from([1, 2, 3]).toString('base64'),
    });

    expect(res.status).toBe(200);
    expect(persistPageState).toHaveBeenCalledWith({}, 'doc_1', new Uint8Array([1, 2, 3]), {
      history: { editorIds: ['u1', 'u2'] },
      saveSource: 'autosave',
    });
  });

  // The room relays the stored page's size to the people editing it.
  it('answers the size of the stored page', async () => {
    const res = await project({ documentId: 'doc_1', update: '' });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, size: SIZE });
  });

  it('persists the state of a Loro room as Loro', async () => {
    const res = await documentProjection(
      buildContext({
        bytes: new Uint8Array([4, 5]),
        headers: { 'Content-Type': 'application/octet-stream', 'X-Room-Crdt': 'loro' },
        query: { documentId: 'doc_1', epoch: 'e1' },
      }),
    );

    expect(res.status).toBe(200);
    expect(persistPageState).toHaveBeenCalledWith({}, 'doc_1', new Uint8Array([4, 5]), {
      crdt: 'loro',
      history: { editorIds: undefined },
      saveSource: 'autosave',
    });
  });

  it('persists without attribution when the room sends no actors', async () => {
    await project({ documentId: 'doc_1', update: '' });

    expect(persistPageState.mock.calls[0][3]).toEqual({
      history: { editorIds: undefined },
      saveSource: 'autosave',
    });
  });

  it('answers 404 DOCUMENT_NOT_FOUND for a page that no longer exists', async () => {
    persistPageState.mockResolvedValue(undefined);

    const res = await project({ documentId: 'doc_1', update: '' });

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
  });

  it('answers 403 ROOM_NOT_ALLOWED to a Yjs room of a page that moved to Loro', async () => {
    const { PageRoomNotAllowedError } = await import('@/server/services/pageCollab/persist');
    persistPageState.mockRejectedValue(new PageRoomNotAllowedError('doc_1'));

    const res = await project({ documentId: 'doc_1', update: '' });

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'ROOM_NOT_ALLOWED' });
  });

  it('answers 409 PROJECTION_REJECTED when the projection would erase blocks the room holds', async () => {
    const { PageProjectionRejectedError } = await import('@/server/services/pageCollab/persist');
    persistPageState.mockRejectedValue(new PageProjectionRejectedError('doc_1'));

    const res = await project({ documentId: 'doc_1', update: '' });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'PROJECTION_REJECTED' });
  });

  it('persists a binary room state sent with its document, epoch and actors outside the body', async () => {
    const res = await documentProjection(
      buildContext({
        bytes: new Uint8Array([4, 5, 6]),
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Room-Actors': JSON.stringify(['u1', 'agent:u1']),
          'X-Room-Size-Bytes': '3',
        },
        query: { documentId: 'doc_1', epoch: 'e1' },
      }),
    );

    expect(res.status).toBe(200);
    expect(persistPageState).toHaveBeenCalledWith({}, 'doc_1', new Uint8Array([4, 5, 6]), {
      history: { editorIds: ['u1'] },
      saveSource: 'autosave',
    });
  });

  it('requires a document for a binary projection', async () => {
    const res = await documentProjection(
      buildContext({
        bytes: new Uint8Array([4]),
        headers: { 'Content-Type': 'application/octet-stream' },
        query: {},
      }),
    );

    expect(res.status).toBe(400);
    expect(persistPageState).not.toHaveBeenCalled();
  });

  it('answers 413 DOC_TOO_LARGE for a room state over what a projection may carry', async () => {
    const res = await documentProjection(
      buildContext({
        bytes: new Uint8Array(4 * 1024 * 1024 + 1),
        headers: { 'Content-Type': 'application/octet-stream' },
        query: { documentId: 'doc_1' },
      }),
    );

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: 'DOC_TOO_LARGE' });
    expect(persistPageState).not.toHaveBeenCalled();
  });

  it('answers 422 with the limit when the room grew the page past it', async () => {
    const { TRPCError } = await import('@trpc/server');
    persistPageState.mockRejectedValue(
      new TRPCError({
        cause: {
          data: {
            bodyBytes: 5_767_169,
            code: 'DocumentSizeLimitExceeded',
            limit: 5_242_880,
            plan: 'plus',
          },
        },
        code: 'BAD_REQUEST',
        message: 'Document is too large',
      }),
    );

    const res = await project({ documentId: 'doc_1', update: '' });

    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      bodyBytes: 5_767_169,
      code: 'DocumentSizeLimitExceeded',
      error: 'Document is too large',
      limit: 5_242_880,
      plan: 'plus',
    });
  });
});

describe('documentProjectionUploadUrl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    s3.configured = true;
    s3.createPreSignedUpload.mockResolvedValue({ url: 'https://s3.test/put?sig' });
  });

  const request = (query: Record<string, string>) =>
    documentProjectionUploadUrl(buildContext({ query }));

  it('requires a document', async () => {
    expect((await request({})).status).toBe(400);
    expect(s3.createPreSignedUpload).not.toHaveBeenCalled();
  });

  it('returns a private presigned PUT under the page and epoch', async () => {
    const res = await request({ documentId: 'doc_1', epoch: 'e1' });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ key: expect.any(String), url: 'https://s3.test/put?sig' });
    expect(body.key).toMatch(/^document-projections\/doc_1\/e1\/[\da-f-]{36}\.bin$/);
    expect(s3.createPreSignedUpload).toHaveBeenCalledWith(body.key, undefined, { private: true });
  });

  it('hands out a new key for every upload', async () => {
    const first = await (await request({ documentId: 'doc_1', epoch: 'e1' })).json();
    const second = await (await request({ documentId: 'doc_1', epoch: 'e1' })).json();

    expect(first.key).not.toBe(second.key);
  });

  it('answers a plain 404 without S3 so the room sends its state in the body', async () => {
    s3.configured = false;

    const res = await request({ documentId: 'doc_1', epoch: 'e1' });

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.code).not.toBe('DOCUMENT_NOT_FOUND');
    expect(body.error).not.toBe('Document not found');
  });
});

describe('documentProjection by snapshot key', () => {
  const key = 'document-projections/doc_1/e1/snap.bin';

  beforeEach(() => {
    vi.clearAllMocks();
    s3.configured = true;
    s3.deleteFile.mockResolvedValue({});
    persistPageState.mockResolvedValue(true);
  });

  const projectByKey = (snapshotKey: string, headers: Record<string, string> = {}) =>
    documentProjection(
      buildContext({
        body: {},
        headers: {
          'Content-Type': 'application/json',
          'X-Room-Snapshot-Key': snapshotKey,
          ...headers,
        },
        query: { documentId: 'doc_1', epoch: 'e1' },
      }),
    );

  it('reads the room state from S3 and projects it as autosave', async () => {
    s3.getFileByteArray.mockResolvedValue(new Uint8Array([1, 2, 3]));

    const res = await projectByKey(key, { 'X-Room-Actors': JSON.stringify(['u1', 'agent:u1']) });

    expect(res.status).toBe(200);
    expect(s3.getFileByteArray).toHaveBeenCalledWith(key, expect.anything());
    expect(persistPageState).toHaveBeenCalledWith({}, 'doc_1', new Uint8Array([1, 2, 3]), {
      history: { editorIds: ['u1'] },
      saveSource: 'autosave',
    });
    expect(s3.deleteFile).toHaveBeenCalledWith(key);
  });

  it('projects a snapshot larger than a request body may carry', async () => {
    s3.getFileByteArray.mockResolvedValue(new Uint8Array(8 * 1024 * 1024));

    const res = await projectByKey(key, { 'X-Room-Size-Bytes': String(8 * 1024 * 1024) });

    expect(res.status).toBe(200);
    expect(persistPageState).toHaveBeenCalledTimes(1);
  });

  it('refuses a key under another page', async () => {
    const res = await projectByKey('document-projections/doc_2/e1/snap.bin');

    expect(res.status).toBe(400);
    expect(s3.getFileByteArray).not.toHaveBeenCalled();
    expect(persistPageState).not.toHaveBeenCalled();
  });

  it('answers 400 SNAPSHOT_NOT_FOUND when nothing was uploaded under the key', async () => {
    s3.getFileByteArray.mockRejectedValue(
      Object.assign(new Error('missing'), { name: 'NoSuchKey' }),
    );

    const res = await projectByKey(key);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' });
    expect(persistPageState).not.toHaveBeenCalled();
  });

  it('answers 404 DOCUMENT_NOT_FOUND when the page is gone', async () => {
    s3.getFileByteArray.mockResolvedValue(new Uint8Array([1]));
    persistPageState.mockResolvedValue(false);

    const res = await projectByKey(key);

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
  });
});

describe('documentSeed', () => {
  beforeEach(() => vi.clearAllMocks());

  const seed = (documentId?: string) =>
    documentSeed(buildContext({ query: documentId ? { documentId } : {} }));

  it('requires a document', async () => {
    expect((await seed()).status).toBe(400);
  });

  it('returns the seed as binary Yjs with the page workspace', async () => {
    buildPageSeed.mockResolvedValue({
      status: 'ok',
      update: new Uint8Array([7, 8, 9]),
      workspaceId: 'ws_1',
    });

    const res = await seed('doc_1');

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(res.headers.get('X-Workspace-Id')).toBe('ws_1');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([7, 8, 9]));
  });

  it('answers 404 DOCUMENT_NOT_FOUND for a missing page', async () => {
    buildPageSeed.mockResolvedValue({ status: 'not_found' });

    const res = await seed('doc_1');

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
  });

  it('seeds a Loro room when the room asks with crdt=loro', async () => {
    buildPageSeed.mockResolvedValue({
      status: 'ok',
      update: new Uint8Array([1]),
      workspaceId: 'ws_1',
    });

    const res = await documentSeed(buildContext({ query: { crdt: 'loro', documentId: 'doc_1' } }));

    expect(res.status).toBe(200);
    expect(buildPageSeed).toHaveBeenCalledWith({}, 'doc_1', 'loro', { roomCapBytes: undefined });
  });

  it('passes the room cap the room sends, ignoring a header that is not a size', async () => {
    buildPageSeed.mockResolvedValue({ status: 'ok', update: new Uint8Array(), workspaceId: 'w' });

    for (const value of ['4194304', 'lots', '-1', '0']) {
      await documentSeed(
        buildContext({
          headers: { 'X-Room-Cap-Bytes': value },
          query: { crdt: 'loro', documentId: 'doc_1' },
        }),
      );
    }

    expect(buildPageSeed.mock.calls.map((call) => call[3])).toEqual([
      { roomCapBytes: 4_194_304 },
      { roomCapBytes: undefined },
      { roomCapBytes: undefined },
      { roomCapBytes: undefined },
    ]);
  });

  it('answers 413 DOC_TOO_LARGE when the page would not fit the room', async () => {
    buildPageSeed.mockResolvedValue({
      estimatedRoomBytes: 6_000_000,
      roomCapBytes: 5_242_880,
      status: 'too_large',
    });

    const res = await documentSeed(buildContext({ query: { crdt: 'loro', documentId: 'doc_1' } }));

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ code: 'DOC_TOO_LARGE' });
  });

  it('answers 503 ROOM_BUSY while the page cannot leave its Yjs room yet', async () => {
    buildPageSeed.mockResolvedValue({ status: 'busy' });

    const res = await documentSeed(buildContext({ query: { crdt: 'loro', documentId: 'doc_1' } }));

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'ROOM_BUSY' });
  });

  it('answers 403 ROOM_NOT_ALLOWED for a page outside any workspace', async () => {
    buildPageSeed.mockResolvedValue({ status: 'not_allowed' });

    const res = await seed('doc_1');

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'ROOM_NOT_ALLOWED' });
  });
});

describe('documentRoomStatus', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requires a document', async () => {
    expect((await documentRoomStatus(buildContext({ query: {} }))).status).toBe(400);
  });

  it('returns whether the page exists and is in a workspace', async () => {
    getPageRoomStatus.mockResolvedValue({ exists: true, inWorkspace: false, workspaceId: null });

    const res = await documentRoomStatus(buildContext({ query: { documentId: 'doc_1' } }));

    expect(await res.json()).toEqual({ exists: true, inWorkspace: false, workspaceId: null });
    expect(getPageRoomStatus).toHaveBeenCalledWith({}, 'doc_1');
  });
});

// The room asks again after a plan upgrade, when it has nothing to project.
describe('documentSize', () => {
  beforeEach(() => vi.clearAllMocks());

  it('answers the stored page size against its plan', async () => {
    const size = { bodyBytes: 600_000, limit: 524_288, plan: 'free', state: 'blocked' };
    getStoredPageSize.mockResolvedValue(size);

    const res = await documentSize(buildContext({ query: { documentId: 'doc_1' } }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ size });
    expect(getStoredPageSize).toHaveBeenCalledWith({}, 'doc_1');
  });

  it('requires a document', async () => {
    const res = await documentSize(buildContext({}));

    expect(res.status).toBe(400);
  });

  it('answers 404 DOCUMENT_NOT_FOUND for a page that no longer exists', async () => {
    getStoredPageSize.mockResolvedValue(undefined);

    const res = await documentSize(buildContext({ query: { documentId: 'doc_1' } }));

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'DOCUMENT_NOT_FOUND' });
  });
});
