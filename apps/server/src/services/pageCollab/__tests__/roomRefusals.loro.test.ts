// @vitest-environment node
import { randomBytes } from 'node:crypto';

import { PAGE_COLLAB_CRDT_METADATA_KEY } from '@lobechat/const';
import { createHeadlessEditor } from '@lobehub/editor/headless';
import { LoroDoc } from 'loro-crdt';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { writePageBodyThroughRoom } from '../bodyWriter';
import type * as loroFork from '../loroFork';
import { openLoroPageFork } from '../loroFork';
import { DEFAULT_ROOM_CAP_BYTES } from '../seed';

// Spies on loading a room into the headless editor, the work an over-cap room must skip.
vi.mock('../loroFork', async (importOriginal) => {
  const actual = await importOriginal<typeof loroFork>();
  return { ...actual, openLoroPageFork: vi.fn(actual.openLoroPageFork) };
});

vi.mock('@/envs/app', () => ({
  appEnv: {
    AGENT_GATEWAY_SERVICE_TOKEN: 'token',
    AGENT_GATEWAY_URL: 'https://gateway.test',
    ENABLE_PAGE_COLLAB: true,
  },
}));

const { lastPersistedRoomState } = vi.hoisted(() => ({ lastPersistedRoomState: vi.fn() }));
vi.mock('@/server/services/redis', () => ({
  redisService: { pageCollab: { lastPersistedRoomState } },
}));
vi.mock('@/server/services/pageCollab/persist', () => ({ persistPageState: async () => ({}) }));
vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    getDocumentById = async () => ({
      metadata: { [PAGE_COLLAB_CRDT_METADATA_KEY]: 'loro' },
      title: 'Page',
      workspaceId: 'ws_1',
    });
  },
}));

const editorDataOf = (markdown: string) => {
  const editor = createHeadlessEditor();
  editor.hydrateMarkdown(markdown, { keepId: true });
  const { editorData } = editor.export();
  editor.destroy();
  return editorData as any;
};

// Text that does not compress, so the snapshot stays as long as it.
const noise = (chars: number) => randomBytes(chars).toString('base64').slice(0, chars);

const writer = { saveSource: 'autosave' as const, userId: 'u1', writeSource: 'user' as const };

describe('a Loro room over the room cap', () => {
  let state: Uint8Array;
  let version: Uint8Array;
  let calls: { method: string; url: URL }[];

  beforeAll(async () => {
    const seed = await openLoroPageFork(undefined, editorDataOf('# Plan\n'));
    const doc = new LoroDoc();
    doc.import(seed.encodeSeed());
    seed.destroy();
    doc.getText('padding').insert(0, noise((DEFAULT_ROOM_CAP_BYTES + 512 * 1024) / 2));
    doc.commit();
    state = doc.export({ mode: 'snapshot' });
    version = doc.oplogVersion().encode();
    doc.free();
    // Past the room's cap, below the line where a body write refused to load it before.
    expect(state.byteLength).toBeGreaterThan(DEFAULT_ROOM_CAP_BYTES);
    expect(state.byteLength).toBeLessThan(7 * 1024 * 1024);
  });

  beforeEach(() => {
    calls = [];
    vi.mocked(openLoroPageFork).mockClear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        calls.push({ method: init?.method ?? 'GET', url });
        if (url.pathname === '/api/documents/state') {
          return Response.json({
            bootstrapped: true,
            crdt: 'loro',
            epoch: 'e1',
            serverWriteSeq: 0,
            update: Buffer.from(state).toString('base64'),
          });
        }
        return Response.json({ ok: true });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const write = () =>
    writePageBodyThroughRoom({} as any, 'doc_1', { markdown: '# Plan\n\nshorter\n' }, writer);

  // The room refuses everyone, so the page is edited alone on its stored body:
  // its save must land on the row instead of failing in the room.
  it('drops a clean room and leaves the body to the row, never loading the room', async () => {
    lastPersistedRoomState.mockResolvedValue(version);

    await expect(write()).resolves.toBe(false);

    expect(openLoroPageFork).not.toHaveBeenCalled();
    const drop = calls.find((call) => call.method === 'DELETE');
    expect(drop?.url.pathname).toBe('/api/documents/room');
    expect(drop?.url.searchParams.get('documentId')).toBe('doc_1');
    expect(calls.some((call) => call.url.pathname === '/api/documents/update')).toBe(false);
  });

  it('refuses the write without loading a room that holds unsaved edits', async () => {
    lastPersistedRoomState.mockResolvedValue(new LoroDoc().oplogVersion().encode());

    await expect(write()).rejects.toMatchObject({ name: 'PageRoomTooLargeError' });

    expect(openLoroPageFork).not.toHaveBeenCalled();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it('refuses the write when nothing tells whether the room is saved', async () => {
    lastPersistedRoomState.mockResolvedValue(undefined);

    await expect(write()).rejects.toMatchObject({ name: 'PageRoomTooLargeError' });
    expect(openLoroPageFork).not.toHaveBeenCalled();
  });
});
