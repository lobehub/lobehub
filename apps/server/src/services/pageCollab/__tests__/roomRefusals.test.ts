// @vitest-environment node
import { createHeadlessEditor } from '@lobehub/editor/headless';
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { writePageBodyThroughRoom } from '../bodyWriter';
import type * as fork from '../fork';
import { openPageFork } from '../fork';
import { ROOM_BODY_WRITE_MAX_BYTES } from '../roomSession';

// Spies on loading a room into the headless editor, the work a refused write must skip.
vi.mock('../fork', async (importOriginal) => {
  const actual = await importOriginal<typeof fork>();
  return { ...actual, openPageFork: vi.fn(actual.openPageFork) };
});

vi.mock('@/envs/app', () => ({
  appEnv: {
    AGENT_GATEWAY_SERVICE_TOKEN: 'token',
    AGENT_GATEWAY_URL: 'https://gateway.test',
    ENABLE_PAGE_COLLAB: true,
  },
}));

vi.mock('@/server/services/pageCollab/persist', () => ({ persistPageState: async () => true }));

vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    getDocumentById = async () => ({ title: 'Page', workspaceId: 'ws_1' });
  },
}));

const editorDataOf = (markdown: string) => {
  const editor = createHeadlessEditor();
  editor.hydrateMarkdown(markdown, { keepId: true });
  const { editorData } = editor.export();
  editor.destroy();
  return editorData;
};

const writer = { saveSource: 'llm_call' as const, userId: 'u1', writeSource: 'system' as const };

describe('a room that refuses a server write', () => {
  let state: Uint8Array;

  beforeEach(async () => {
    const seed = await openPageFork(undefined, editorDataOf('# Plan\n'));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, seed.diff());
    seed.destroy();
    state = Y.encodeStateAsUpdate(doc);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/documents/state') {
          return Response.json({
            bootstrapped: true,
            epoch: 'e1',
            serverWriteSeq: 0,
            update: Buffer.from(state).toString('base64'),
          });
        }
        return Response.json({ code: 'DOC_TOO_LARGE', ok: false }, { status: 413 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports a page over the size cap as PAYLOAD_TOO_LARGE with a reason the agent can read', async () => {
    const write = writePageBodyThroughRoom(
      {} as any,
      'doc_1',
      { editorData: editorDataOf('# Plan\n\nmore\n') },
      writer,
    );

    await expect(write).rejects.toBeInstanceOf(TRPCError);
    await expect(write).rejects.toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
      message: expect.stringMatching(/too large/i),
    });
  });
});

describe('a room too full to take a body', () => {
  let state: Uint8Array;
  let pushes: number;

  // A room whose state is `bytes` long, padded outside the page so loading it stays cheap.
  const roomOf = async (bytes: number) => {
    const seed = await openPageFork(undefined, editorDataOf('# Plan\n'));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, seed.diff());
    seed.destroy();
    const base = Y.encodeStateAsUpdate(doc).byteLength;
    doc.getMap('padding').set('x', 'a'.repeat(bytes - base - 16));
    const update = Y.encodeStateAsUpdate(doc);
    expect(Math.abs(update.byteLength - bytes)).toBeLessThan(64);
    return update;
  };

  beforeEach(() => {
    pushes = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/documents/state') {
          return Response.json({
            bootstrapped: true,
            epoch: 'e1',
            serverWriteSeq: 0,
            update: Buffer.from(state).toString('base64'),
          });
        }
        pushes++;
        return Response.json({ ok: true });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refuses a body before loading the room into the headless editor', async () => {
    state = await roomOf(ROOM_BODY_WRITE_MAX_BYTES + 1024);
    vi.mocked(openPageFork).mockClear();

    const write = writePageBodyThroughRoom(
      {} as any,
      'doc_1',
      { markdown: '# Plan\n\nmore\n' },
      writer,
    );

    await expect(write).rejects.toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
      name: 'PageRoomTooLargeError',
    });
    expect(openPageFork).not.toHaveBeenCalled();
    expect(pushes).toBe(0);
  });

  it('still writes a body into a room under the limit', async () => {
    state = await roomOf(ROOM_BODY_WRITE_MAX_BYTES - 64 * 1024);
    vi.mocked(openPageFork).mockClear();

    const written = await writePageBodyThroughRoom(
      {} as any,
      'doc_1',
      { markdown: '# Plan\n\nmore\n' },
      writer,
    );

    expect(written).toBe(true);
    expect(openPageFork).toHaveBeenCalledTimes(1);
    expect(pushes).toBe(1);
  });

  it('still renames a page whose room is too full to take a body', async () => {
    state = await roomOf(ROOM_BODY_WRITE_MAX_BYTES + 1024);

    const written = await writePageBodyThroughRoom(
      {} as any,
      'doc_1',
      { title: 'Renamed' },
      writer,
    );

    expect(written).toBe(true);
    expect(pushes).toBe(1);
  });
});
