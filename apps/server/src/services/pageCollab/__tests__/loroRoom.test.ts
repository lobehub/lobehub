// @vitest-environment node
import { createHeadlessEditor } from '@lobehub/editor/headless';
import { TRPCError } from '@trpc/server';
import { LoroDoc } from 'loro-crdt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import type { LobeChatDatabase } from '@/database/type';

import { writePageBodyThroughRoom } from '../bodyWriter';
import { openPageFork } from '../fork';
import { openLoroPageFork, projectLoroPageState } from '../loroFork';
import { RoomPageSessions } from '../roomSession';

const db = {} as unknown as LobeChatDatabase;

const env = vi.hoisted(() => ({
  AGENT_GATEWAY_SERVICE_TOKEN: 'token',
  AGENT_GATEWAY_URL: 'https://gateway.test',
  ENABLE_WORKSPACE_PAGE_COLLAB: true,
}));

const stored = vi.hoisted(() => ({
  metadata: { collabCrdt: 'loro' } as Record<string, unknown> | null,
  persisted: [] as { crdt?: string; saveSource: string }[],
  persistedRoomState: null as Uint8Array | null,
  updatedAt: new Date('2026-12-23T10:00:00.000Z'),
}));

vi.mock('@/envs/app', () => ({ appEnv: env }));

vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    getDocumentById = async () => ({
      content: 'para one',
      editorData: null,
      metadata: stored.metadata,
      title: 'Page',
      updatedAt: stored.updatedAt,
      workspaceId: 'ws_1',
    });
  },
}));

vi.mock('@/server/services/document/writeLimit', () => ({
  assertDocumentWriteWithinSizeLimit: async () => ({ bodyBytes: 0, limit: null, state: 'ok' }),
  documentBodyBytes: () => 0,
  getDocumentSizeLimitErrorData: () => undefined,
}));

vi.mock('@/server/services/redis', () => ({
  redisService: { pageCollab: { lastPersistedRoomState: async () => stored.persistedRoomState } },
}));

vi.mock('@/server/services/pageCollab/persist', async () => {
  const { LoroDoc: Doc } = await import('loro-crdt');
  return {
    persistPageState: async (
      _db: unknown,
      _id: string,
      state: Uint8Array,
      options: { crdt?: string; saveSource: string },
    ) => {
      stored.persisted.push({ crdt: options.crdt, saveSource: options.saveSource });
      stored.updatedAt = new Date(stored.updatedAt.getTime() + 1000);
      if (options.crdt === 'loro') {
        stored.persistedRoomState = Doc.fromSnapshot(state).oplogVersion().encode();
      }
      return true;
    },
  };
});

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromBase64 = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));

interface Request {
  body?: any;
  headers: Headers;
  method: string;
  url: URL;
}

const room = {
  bootstrapped: true,
  // Answers the next pushes with 400 invalid, as a Loro room does for an update
  // that depends on history it trimmed away.
  invalidPushes: 0,
  loro: new LoroDoc(),
  requests: [] as Request[],
  serverWriteSeq: 0,
  yjs: new Y.Doc(),
};

const isLoro = (request: Request) =>
  request.url.searchParams.get('crdt') === 'loro' || request.headers.get('X-Room-Crdt') === 'loro';

const gateway = async (input: string | URL | globalThis.Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const request: Request = {
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
    headers: new Headers(init?.headers),
    method: init?.method ?? 'GET',
    url,
  };
  room.requests.push(request);

  if (url.pathname === '/api/documents/state') {
    const update = isLoro(request)
      ? room.loro.export({ mode: 'snapshot' })
      : Y.encodeStateAsUpdate(room.yjs);
    return Response.json({
      bootstrapped: room.bootstrapped,
      epoch: 'e1',
      serverWriteSeq: room.serverWriteSeq,
      update: toBase64(update),
    });
  }
  if (url.pathname === '/api/documents/update') {
    room.serverWriteSeq++;
    if (room.invalidPushes > 0) {
      room.invalidPushes--;
      return Response.json({ code: 'invalid', ok: false }, { status: 400 });
    }
    const bytes = fromBase64(request.body.update);
    if (isLoro(request)) room.loro.import(bytes);
    else Y.applyUpdate(room.yjs, bytes);
    room.bootstrapped = true;
    return Response.json({ epoch: 'e1', ok: true });
  }
  return new Response('not found', { status: 404 });
};

const editorDataOf = (markdown: string) => {
  const editor = createHeadlessEditor();
  editor.hydrateMarkdown(markdown, { keepId: true });
  const { editorData } = editor.export();
  editor.destroy();
  return editorData;
};

const seedRooms = async (markdown: string) => {
  const loroSeed = await openLoroPageFork(undefined, editorDataOf(markdown));
  room.loro = LoroDoc.fromSnapshot(loroSeed.encodeState());
  loroSeed.destroy();
  const yjsSeed = await openPageFork(undefined, editorDataOf(markdown));
  room.yjs = new Y.Doc();
  Y.applyUpdate(room.yjs, yjsSeed.diff());
  yjsSeed.destroy();
  stored.persistedRoomState = room.loro.oplogVersion().encode();
};

const loroMarkdown = async () =>
  (await projectLoroPageState(room.loro.export({ mode: 'snapshot' }))).markdown;

const writer = { saveSource: 'system' as const, userId: 'u1', writeSource: 'user' as const };

const updatesTo = (crdt: 'loro' | 'yjs') =>
  room.requests.filter(
    (request) =>
      request.url.pathname === '/api/documents/update' && isLoro(request) === (crdt === 'loro'),
  );

describe('a page that collaborates in a Loro room', () => {
  beforeEach(async () => {
    stored.metadata = { collabCrdt: 'loro' };
    stored.persisted = [];
    stored.updatedAt = new Date('2026-12-23T10:00:00.000Z');
    room.bootstrapped = true;
    room.invalidPushes = 0;
    room.requests = [];
    room.serverWriteSeq = 0;
    await seedRooms('para one\n');
    vi.stubGlobal('fetch', vi.fn(gateway));
  });

  afterEach(() => vi.unstubAllGlobals());

  it('takes a server body write in its Loro room and stores it as Loro', async () => {
    const written = await writePageBodyThroughRoom(
      db,
      'doc_1',
      { markdown: 'para one\n\nadded\n' },
      writer,
    );

    expect(written).toBe(true);
    expect(await loroMarkdown()).toBe('para one\n\nadded\n');
    const read = room.requests.find((request) => request.url.pathname === '/api/documents/state');
    expect(read?.url.searchParams.get('crdt')).toBe('loro');
    const [push] = updatesTo('loro');
    expect(push.headers.get('X-Room-Crdt')).toBe('loro');
    expect(push.body.crdt).toBe('loro');
    expect(updatesTo('yjs')).toHaveLength(0);
    expect(stored.persisted).toEqual([{ crdt: 'loro', saveSource: 'system' }]);
  });

  it('commits an agent edit under the agent marker', async () => {
    const before = room.loro.oplogVersion();
    const session = await new RoomPageSessions(db, {
      ...writer,
      saveSource: 'llm_call',
      writeSource: 'system',
    }).openSession('doc_1');
    session.setTitle('Renamed');
    await session.commit();
    session.draft.destroy();

    const { changes } = room.loro.exportJsonUpdates(before, room.loro.oplogVersion());
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every((change) => change.msg === 'agent:u1')).toBe(true);
    expect((await projectLoroPageState(room.loro.export({ mode: 'snapshot' }))).title).toBe(
      'Renamed',
    );
  });

  it('writes into the Yjs room of a page that has not moved to Loro', async () => {
    stored.metadata = null;

    await writePageBodyThroughRoom(db, 'doc_1', { markdown: 'para one\n\nadded\n' }, writer);

    expect(updatesTo('loro')).toHaveLength(0);
    expect(updatesTo('yjs')).toHaveLength(1);
    expect(stored.persisted[0].crdt ?? 'yjs').toBe('yjs');
  });

  it('reads and writes again when the room refuses a write older than its trimmed history', async () => {
    room.invalidPushes = 1;

    const written = await writePageBodyThroughRoom(
      db,
      'doc_1',
      { markdown: 'para one\n\nadded\n' },
      writer,
    );

    expect(written).toBe(true);
    expect(updatesTo('loro')).toHaveLength(2);
    expect(await loroMarkdown()).toBe('para one\n\nadded\n');
  });

  it('checks a versioned write against the Loro version the stored page was written from', async () => {
    await writePageBodyThroughRoom(db, 'doc_1', { markdown: 'para one\n\nmine\n' }, writer, {
      expectedUpdatedAt: new Date(stored.updatedAt),
    });
    expect(await loroMarkdown()).toBe('para one\n\nmine\n');

    // Someone typed in the room after the stored page was last written.
    const other = await openLoroPageFork(room.loro.export({ mode: 'snapshot' }));
    other.editor.hydrateMarkdown('para one\n\nmine\n\ntyped\n');
    room.loro.import(other.diff());
    other.destroy();

    const refused = await writePageBodyThroughRoom(db, 'doc_1', { markdown: 'stale\n' }, writer, {
      expectedUpdatedAt: new Date(stored.updatedAt),
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(TRPCError);
    expect(refused).toMatchObject({ cause: { data: { code: 'DocumentVersionMismatch' } } });
    expect(await loroMarkdown()).toBe('para one\n\nmine\n\ntyped\n');
  });

  it('bootstraps a Loro room nobody seeded with a single tree', async () => {
    room.bootstrapped = false;
    room.loro = new LoroDoc();

    const session = await new RoomPageSessions(db, writer).openSession('doc_1');
    session.draft.destroy();

    const [bootstrap] = updatesTo('loro');
    expect(bootstrap.body.bootstrap).toBe(true);
    expect(room.loro.getTree('lexical').roots()).toHaveLength(1);
    expect(await loroMarkdown()).toBe('para one\n');
  });
});
