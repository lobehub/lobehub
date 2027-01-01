// @vitest-environment node
import { LoroDoc } from 'loro-crdt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { openPageFork, projectPageState } from '@/server/services/pageCollab/fork';
import { projectLoroPageState } from '@/server/services/pageCollab/loroFork';

import { pageAgentRuntime } from '../pageAgent';

// The page's two gateway rooms: Loro, where rooms are created, and the Yjs room an
// older client may still hold open.
const room = vi.hoisted(() => ({
  dropped: [] as string[],
  loro: { bootstrapped: false, doc: null as any },
  pushes: [] as any[],
  yjs: { bootstrapped: false, doc: null as any },
}));
const env = vi.hoisted(() => ({ ENABLE_PAGE_COLLAB: true }));
const meta = vi.hoisted(() => ({ workspaceId: 'ws_1' as string | null }));
const store = vi.hoisted(() => ({
  row: null as any,
  updates: [] as { id: string; params: any }[],
}));

vi.mock('@/envs/app', () => ({ appEnv: env }));

vi.mock('@/server/services/pageCollab/roomClient', async (importOriginal) => {
  const Yjs = await import('yjs');
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    createPageRoomClient: () => ({
      dropRoom: async (_id: string, crdt: string) => {
        room.dropped.push(crdt);
        return { pending: false };
      },
      getState: async (_id: string, crdt = 'yjs') =>
        crdt === 'loro'
          ? {
              bootstrapped: room.loro.bootstrapped,
              epoch: 'e1',
              update: room.loro.doc.export({ mode: 'snapshot' }),
            }
          : {
              bootstrapped: room.yjs.bootstrapped,
              epoch: 'e1',
              update: Yjs.encodeStateAsUpdate(room.yjs.doc),
            },
      pushUpdate: async (_id: string, update: Uint8Array, options: any) => {
        room.pushes.push(options);
        if (options?.crdt === 'loro') {
          room.loro.bootstrapped = true;
          room.loro.doc.import(update);
        } else {
          room.yjs.bootstrapped = true;
          Yjs.applyUpdate(room.yjs.doc, update);
        }
      },
    }),
  };
});

vi.mock('@/database/models/document', () => ({
  DocumentModel: class {
    findById = async () => store.row;
    setCollabCrdt = async (_id: string, crdt: string) => {
      store.row = { ...store.row, metadata: { ...store.row.metadata, collabCrdt: crdt } };
      return true;
    };
  },
}));

vi.mock('@/server/services/resourcePermission', () => ({
  canPerformResourceAction: async () => true,
  getResourceMeta: async () => ({ userId: 'u1', workspaceId: meta.workspaceId }),
}));

vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    getDocumentById = async () => store.row;
    updateDocument = async (id: string, params: any) => {
      store.updates.push({ id, params });
      return { historyAppended: true, id, updatedAt: new Date() };
    };
  },
}));

const ctx = { documentId: 'doc_1', userId: 'u1' };

const createRuntime = () =>
  pageAgentRuntime.factory({
    agentId: 'agt_1',
    operationId: 'op_step',
    rootOperationId: 'op_root',
    serverDB: {} as any,
    toolManifestMap: {},
    userId: 'u1',
    workspaceId: 'ws_1',
  }) as {
    initPage: (args: { markdown: string }, context: typeof ctx) => Promise<any>;
  };

beforeEach(() => {
  room.dropped = [];
  room.loro = { bootstrapped: false, doc: new LoroDoc() };
  room.pushes = [];
  room.yjs = { bootstrapped: false, doc: new Y.Doc() };
  meta.workspaceId = 'ws_1';
  store.updates = [];
  store.row = {
    content: 'para one\n',
    editorData: null,
    metadata: null,
    title: 'Page',
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    workspaceId: 'ws_1',
  };
});

describe('pageAgentRuntime initPage with collaboration', () => {
  beforeEach(() => {
    env.ENABLE_PAGE_COLLAB = true;
  });

  it('moves the page to Loro, bootstraps its room from the stored page and replaces it there', async () => {
    const result = await createRuntime().initPage({ markdown: '# Fresh\n\nnew body' }, ctx);

    expect(result.success).toBe(true);
    expect(result.state).toMatchObject({ changed: true, documentId: 'doc_1' });
    expect(room.dropped).toEqual(['yjs']);
    expect(store.row.metadata).toEqual({ collabCrdt: 'loro' });
    expect(room.pushes[0]).toMatchObject({ bootstrap: true, crdt: 'loro' });
    expect(room.pushes[1]).toMatchObject({ actor: 'agent:u1', crdt: 'loro' });
    expect(room.yjs.bootstrapped).toBe(false);

    expect(store.updates).toHaveLength(1);
    expect(store.updates[0].params).toMatchObject({
      history: { agentId: 'agt_1', editorIds: ['u1'], operationId: 'op_root' },
      origin: 'room-projection',
      saveSource: 'llm_call',
    });
    expect(store.updates[0].params.content).toContain('new body');

    const projected = await projectLoroPageState(room.loro.doc.export({ mode: 'snapshot' }));
    expect(projected.markdown).toContain('new body');
    expect(projected.markdown).not.toContain('para one');
    expect(projected.title).toBe('Fresh');
  });

  it('replaces the page through the Yjs room an older client still holds open', async () => {
    const seed = await openPageFork(undefined, {
      root: { children: [], direction: null, format: '', indent: 0, type: 'root', version: 1 },
    } as any);
    Y.applyUpdate(room.yjs.doc, seed.diff());
    seed.destroy();
    room.yjs.bootstrapped = true;

    const result = await createRuntime().initPage({ markdown: '# Fresh\n\nnew body' }, ctx);

    expect(result.success).toBe(true);
    expect(room.dropped).toEqual([]);
    expect(store.row.metadata).toBeNull();
    expect(room.pushes).toEqual([expect.objectContaining({ actor: 'agent:u1' })]);
    expect(room.loro.bootstrapped).toBe(false);

    const projected = await projectPageState(Y.encodeStateAsUpdate(room.yjs.doc));
    expect(projected.markdown).toContain('new body');
    expect(projected.title).toBe('Fresh');
  });

  it('writes a personal page on its stored row without opening a room', async () => {
    meta.workspaceId = null;
    store.row = { ...store.row, workspaceId: null };

    const result = await createRuntime().initPage({ markdown: '# Fresh\n\nnew body' }, ctx);

    expect(result.success).toBe(true);
    expect(room.pushes).toHaveLength(0);
    expect(store.updates).toHaveLength(1);
    expect(store.updates[0].params).toMatchObject({
      expectedUpdatedAt: store.row.updatedAt,
      history: { agentId: 'agt_1', editorIds: ['u1'], operationId: 'op_root' },
      saveSource: 'llm_call',
      title: 'Fresh',
    });
    expect(store.updates[0].params.origin).toBeUndefined();
    expect(store.updates[0].params.content).toContain('new body');
  });
});

describe('pageAgentRuntime initPage without collaboration', () => {
  beforeEach(() => {
    env.ENABLE_PAGE_COLLAB = false;
  });

  it('writes the stored page directly, guarded by the version it read', async () => {
    const result = await createRuntime().initPage({ markdown: '# Fresh\n\nnew body' }, ctx);

    expect(result.success).toBe(true);
    expect(room.pushes).toHaveLength(0);
    expect(store.updates).toHaveLength(1);
    expect(store.updates[0].params).toMatchObject({
      expectedUpdatedAt: store.row.updatedAt,
      history: { agentId: 'agt_1', editorIds: ['u1'], operationId: 'op_root' },
      saveSource: 'llm_call',
      title: 'Fresh',
    });
    expect(store.updates[0].params.origin).toBeUndefined();
    expect(store.updates[0].params.content).toContain('new body');
  });
});

describe('pageAgentRuntime initPage on a SKILL.md', () => {
  beforeEach(() => {
    env.ENABLE_PAGE_COLLAB = true;
    store.row = {
      content: '---\nname: my-skill\ndescription: Does things\n---\n\nold body\n',
      editorData: null,
      filename: 'SKILL.md',
      title: 'SKILL.md',
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
  });

  it('writes the stored page directly and keeps its frontmatter', async () => {
    await createRuntime().initPage({ markdown: 'new body' }, ctx);

    expect(room.pushes).toHaveLength(0);
    expect(store.updates[0].params.content).toMatch(
      /^---\nname: my-skill\ndescription: Does things\n---\n\nnew body/,
    );
  });
});
