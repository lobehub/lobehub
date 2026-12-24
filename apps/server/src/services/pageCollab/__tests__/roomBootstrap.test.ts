// @vitest-environment node
import { LoroDoc } from 'loro-crdt';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { openPageFork } from '../fork';
import { projectLoroPageState } from '../loroFork';
import { RoomPageSessions } from '../roomSession';

vi.mock('@/envs/app', () => ({
  appEnv: {
    AGENT_GATEWAY_SERVICE_TOKEN: 'token',
    AGENT_GATEWAY_URL: 'https://gateway.test',
    ENABLE_WORKSPACE_PAGE_COLLAB: true,
  },
}));

vi.mock('@/server/services/pageCollab/persist', () => ({ persistPageState: async () => true }));

vi.mock('@/server/services/document/writeLimit', () => ({
  assertDocumentWriteWithinSizeLimit: async () => ({ bodyBytes: 0, limit: null, state: 'ok' }),
  documentBodyBytes: () => 0,
  getDocumentSizeLimitErrorData: () => undefined,
}));

const page = vi.hoisted(() => ({ metadata: null as Record<string, unknown> | null }));

const row = () => ({
  content: '',
  editorData: null,
  metadata: page.metadata,
  title: 'Empty page',
  workspaceId: 'ws_1',
});

vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    getDocumentById = async () => row();
  },
}));

vi.mock('@/server/services/resourcePermission', () => ({
  getResourceMeta: async () => ({ userId: 'owner', workspaceId: 'ws_1' }),
}));

vi.mock('@/database/models/document', () => ({
  DocumentModel: class {
    findById = async () => row();
    setCollabCrdt = async (_id: string, crdt: string) => {
      page.metadata = { ...page.metadata, collabCrdt: crdt };
      return true;
    };
  },
}));

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromBase64 = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));

// Durable rooms with no tree yet take one bootstrap and refuse anything else, so
// an unflagged root cannot become a second tree beside a later seed.
const rooms = {
  dropped: [] as string[],
  loro: { bootstrapped: false, doc: new LoroDoc() },
  yjs: { bootstrapped: false, doc: new Y.Doc() },
};

const gateway = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const headers = new Headers(init?.headers);
  const loro = url.searchParams.get('crdt') === 'loro' || headers.get('X-Room-Crdt') === 'loro';
  if (url.pathname === '/api/documents/room') {
    rooms.dropped.push(loro ? 'loro' : 'yjs');
    return Response.json({ ok: true });
  }
  if (url.pathname === '/api/documents/state') {
    return Response.json({
      bootstrapped: loro ? rooms.loro.bootstrapped : rooms.yjs.bootstrapped,
      epoch: 'e1',
      serverWriteSeq: 0,
      update: toBase64(
        loro ? rooms.loro.doc.export({ mode: 'snapshot' }) : Y.encodeStateAsUpdate(rooms.yjs.doc),
      ),
    });
  }
  const body = JSON.parse(String(init?.body));
  const target = loro ? rooms.loro : rooms.yjs;
  if (body.bootstrap === true && target.bootstrapped) {
    return Response.json({ code: 'bootstrap_conflict', ok: false }, { status: 409 });
  }
  if (!target.bootstrapped && body.bootstrap !== true) {
    return Response.json({ code: 'not_bootstrapped', ok: false }, { status: 409 });
  }
  if (loro) rooms.loro.doc.import(fromBase64(body.update));
  else Y.applyUpdate(rooms.yjs.doc, fromBase64(body.update));
  target.bootstrapped = true;
  return Response.json({ ok: true });
};

const writer = { saveSource: 'llm_call' as const, userId: 'u1', writeSource: 'system' as const };

describe('RoomPageSessions on a page whose room has no tree yet', () => {
  beforeEach(() => {
    page.metadata = null;
    rooms.dropped = [];
    rooms.loro = { bootstrapped: false, doc: new LoroDoc() };
    rooms.yjs = { bootstrapped: false, doc: new Y.Doc() };
    vi.stubGlobal('fetch', vi.fn(gateway));
  });

  afterEach(() => vi.unstubAllGlobals());

  it('moves the page to Loro and bootstraps its Loro room, so an agent can write into it', async () => {
    const session = await new RoomPageSessions({} as any, writer).openSession('doc_1');
    session.setTitle('Plan');
    await session.commit();
    session.draft.destroy();

    expect(rooms.dropped).toEqual(['yjs']);
    expect(page.metadata).toEqual({ collabCrdt: 'loro' });
    expect(rooms.yjs.bootstrapped).toBe(false);
    expect(rooms.loro.bootstrapped).toBe(true);
    expect(rooms.loro.doc.getTree('lexical').roots()).toHaveLength(1);
    expect((await projectLoroPageState(rooms.loro.doc.export({ mode: 'snapshot' }))).title).toBe(
      'Plan',
    );
  });

  it('keeps writing into the Yjs room a client released before Loro still holds open', async () => {
    const seed = await openPageFork(undefined, {
      root: { children: [], direction: null, format: '', indent: 0, type: 'root', version: 1 },
    } as any);
    Y.applyUpdate(rooms.yjs.doc, seed.diff());
    seed.destroy();
    rooms.yjs.bootstrapped = true;

    const session = await new RoomPageSessions({} as any, writer).openSession('doc_1');
    session.setTitle('Plan');
    await session.commit();
    session.draft.destroy();

    expect(rooms.dropped).toEqual([]);
    expect(page.metadata).toBeNull();
    expect(rooms.yjs.doc.getMap('meta').get('title')).toBe('Plan');
    expect(rooms.loro.bootstrapped).toBe(false);
  });
});
