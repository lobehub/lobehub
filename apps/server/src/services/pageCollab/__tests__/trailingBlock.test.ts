// @vitest-environment node
import { createHeadlessEditor } from '@lobehub/editor/headless';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { writePageBodyThroughRoom } from '../bodyWriter';
import { openPageFork, projectPageState } from '../fork';

// Sentry LOBEHUB-CLOUD-1MT: a page whose last block is a code block, table or
// image. The editor gives such a page an empty paragraph after that block, in
// an update @lexical/yjs never syncs, so the fork's editor holds a block the
// room does not; the next write that touches it threw Lexical #94
// ("splice: could not find collab element node") or dropped the edit.

const room = vi.hoisted(() => ({ doc: null as any, pushes: [] as any[] }));

vi.mock('@/envs/app', () => ({
  appEnv: { ENABLE_PAGE_COLLAB: true, ENABLE_WORKSPACE_PAGE_COLLAB: false },
}));

vi.mock('@/server/services/pageCollab/roomClient', async (importOriginal) => {
  const Yjs = await import('yjs');
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    createPageRoomClient: () => ({
      getState: async () => ({
        bootstrapped: true,
        epoch: 'e1',
        update: Yjs.encodeStateAsUpdate(room.doc),
      }),
      pushUpdate: async (_id: string, update: Uint8Array, options: any) => {
        room.pushes.push(options);
        Yjs.applyUpdate(room.doc, update);
      },
    }),
  };
});

vi.mock('@/server/services/pageCollab/persist', () => ({
  persistPageState: async () => true,
}));

vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    getDocumentById = async () => ({ title: 'Page', updatedAt: new Date(0) });
  },
}));

vi.mock('@/server/services/redis', () => ({
  redisService: { pageCollab: { lastPersistedRoomState: async () => undefined } },
}));

const writer = { saveSource: 'system' as const, userId: 'u1', writeSource: 'system' as const };

const editorDataOf = (markdown: string) => {
  const editor = createHeadlessEditor();
  editor.hydrateMarkdown(markdown, { keepId: true });
  const { editorData } = editor.export();
  editor.destroy();
  return editorData;
};

// The Markdown a page exports for `markdown` (fences and table rules normalized).
const canonical = (markdown: string) => {
  const editor = createHeadlessEditor();
  editor.hydrateMarkdown(markdown, { keepId: true });
  const exported = editor.export().markdown;
  editor.destroy();
  return exported;
};

const seedRoom = async (markdown: string) => {
  const seed = await openPageFork(undefined, editorDataOf(markdown));
  room.doc = new Y.Doc();
  Y.applyUpdate(room.doc, seed.diff());
  seed.destroy();
};

const roomState = () => Y.encodeStateAsUpdate(room.doc);

const markdownOfRoom = async () => (await projectPageState(roomState())).markdown;

const CODE_PAGE = 'intro\n\n```js\nconst a = 1;\n```\n';
const TABLE_PAGE = 'intro\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n';
const IMAGE_PAGE = 'intro\n\n![icon](https://example.com/icon.png)\n';

describe('writing a page whose last block is a code block, table or image', () => {
  beforeEach(() => {
    room.pushes = [];
  });

  it.each([
    ['code block', CODE_PAGE],
    ['table', TABLE_PAGE],
    ['image', IMAGE_PAGE],
  ])('opens a fork that holds exactly the blocks of a room ending in a %s', async (_, page) => {
    await seedRoom(page);
    const fork = await openPageFork(roomState());
    try {
      const blocks = (fork.editor.export().editorData as any).root.children.length;
      const roomBlocks = fork.doc
        .get('root', Y.XmlText)
        .toDelta()
        .filter((op: { insert: unknown }) => typeof op.insert !== 'string').length;

      expect(blocks).toBe(roomBlocks);
      expect(fork.hasChanges()).toBe(false);
    } finally {
      fork.destroy();
    }
  });

  it.each([
    ['code block', CODE_PAGE],
    ['table', TABLE_PAGE],
    ['image', IMAGE_PAGE],
  ])('replaces the whole body of a room ending in a %s', async (_, page) => {
    await seedRoom(page);

    await expect(
      writePageBodyThroughRoom({} as any, 'doc_1', { markdown: 'brand new\n' }, writer),
    ).resolves.toBe(true);

    expect(await markdownOfRoom()).toBe('brand new\n');
  });

  it('appends a paragraph after the closing code block', async () => {
    await seedRoom(CODE_PAGE);
    const body = `${CODE_PAGE}\nafter the code\n`;

    await writePageBodyThroughRoom({} as any, 'doc_1', { markdown: body }, writer);

    expect(await markdownOfRoom()).toBe(canonical(body));
  });

  it('appends a paragraph after the closing table', async () => {
    await seedRoom(TABLE_PAGE);
    const body = `${TABLE_PAGE}\nafter the table\n`;

    await writePageBodyThroughRoom({} as any, 'doc_1', { markdown: body }, writer);

    expect(await markdownOfRoom()).toBe(canonical(body));
  });

  it('writes the same body twice without growing the room', async () => {
    await seedRoom('intro\n');
    const body = CODE_PAGE;

    await writePageBodyThroughRoom({} as any, 'doc_1', { markdown: body }, writer);
    await writePageBodyThroughRoom({} as any, 'doc_1', { markdown: body }, writer);

    expect(await markdownOfRoom()).toBe(canonical(body));
    expect(room.pushes).toHaveLength(1);
  });
});
