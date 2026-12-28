// @vitest-environment node
import { createHeadlessEditor } from '@lobehub/editor/headless';
import { LoroDoc } from 'loro-crdt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { projectPageState } from '../fork';
import { projectLoroPageState } from '../loroFork';
import {
  buildPageSeed,
  DEFAULT_ROOM_CAP_BYTES,
  getPageRoomStatus,
  ROOM_BYTES_PER_BODY_BYTE,
} from '../seed';

const rows = vi.hoisted(() => new Map<string, any>());
const { checkDocumentSizeLimit, isPageHeldBySingleWriter } = vi.hoisted(() => ({
  checkDocumentSizeLimit: vi.fn(),
  isPageHeldBySingleWriter: vi.fn(),
}));

vi.mock('@/business/server/document/writeLimit', () => ({ checkDocumentSizeLimit }));
vi.mock('../singleWriter', () => ({ isPageHeldBySingleWriter }));

vi.mock('@/server/services/resourcePermission', () => ({
  getResourceMeta: async (_db: unknown, _type: string, id: string) => {
    const row = rows.get(id);
    return row ? { userId: row.userId, workspaceId: row.workspaceId } : undefined;
  },
}));

vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    getDocumentById = async (id: string) => rows.get(id);
  },
}));

vi.mock('@/database/models/document', () => ({
  DocumentModel: class {
    findById = async (id: string) => rows.get(id);
    setCollabCrdt = async (id: string, crdt: string) => {
      const row = rows.get(id);
      rows.set(id, { ...row, metadata: { ...row.metadata, collabCrdt: crdt } });
      return true;
    };
  },
}));

const editorDataOf = (markdown: string) => {
  const editor = createHeadlessEditor();
  editor.hydrateMarkdown(markdown, { keepId: true });
  const { editorData } = editor.export();
  editor.destroy();
  return editorData;
};

const page = (overrides: Record<string, unknown>) => ({
  content: null,
  editorData: null,
  title: 'Plan',
  userId: 'u1',
  workspaceId: 'ws_1',
  ...overrides,
});

describe('buildPageSeed', () => {
  beforeEach(() => rows.clear());

  it('builds the room state from the stored body and title of a workspace page', async () => {
    rows.set('doc_1', page({ editorData: editorDataOf('# Plan\n\nfirst paragraph\n') }));

    const seed = await buildPageSeed({} as any, 'doc_1');

    expect(seed.status).toBe('ok');
    if (seed.status !== 'ok') return;
    expect(seed.workspaceId).toBe('ws_1');
    const projected = await projectPageState(seed.update);
    expect(projected.markdown).toBe('# Plan\n\nfirst paragraph\n');
    expect(projected.title).toBe('Plan');
  });

  it('recovers the body from Markdown for a row saved without editor data', async () => {
    rows.set('doc_1', page({ content: 'only markdown\n' }));

    const seed = await buildPageSeed({} as any, 'doc_1');

    expect(seed.status).toBe('ok');
    if (seed.status !== 'ok') return;
    expect((await projectPageState(seed.update)).markdown).toBe('only markdown\n');
  });

  it('gives an empty page a root, so no later writer creates a second one', async () => {
    rows.set('doc_1', page({}));

    const seed = await buildPageSeed({} as any, 'doc_1');

    expect(seed.status).toBe('ok');
    if (seed.status !== 'ok') return;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, seed.update);
    expect(doc.get('root', Y.XmlText).length).toBeGreaterThan(0);
  });

  it('refuses a personal page', async () => {
    rows.set('doc_1', page({ workspaceId: null }));

    expect(await buildPageSeed({} as any, 'doc_1')).toEqual({ status: 'not_allowed' });
  });

  it('reports a missing page', async () => {
    expect(await buildPageSeed({} as any, 'doc_404')).toEqual({ status: 'not_found' });
  });
});

describe('buildPageSeed for a Loro room', () => {
  beforeEach(() => {
    rows.clear();
    checkDocumentSizeLimit.mockResolvedValue({ limit: null });
    isPageHeldBySingleWriter.mockResolvedValue(false);
  });

  it('moves the page to Loro and seeds the Loro room from the stored body and title', async () => {
    rows.set('doc_1', page({ editorData: editorDataOf('# Plan\n\nfirst paragraph\n') }));

    const seed = await buildPageSeed({} as any, 'doc_1', 'loro');

    expect(seed.status).toBe('ok');
    if (seed.status !== 'ok') return;
    expect(rows.get('doc_1').metadata).toEqual({ collabCrdt: 'loro' });
    const room = LoroDoc.fromSnapshot(seed.update);
    expect(room.getTree('lexical').roots()).toHaveLength(1);
    // A full snapshot stores the text twice (state and history); the room's cap counts bytes.
    expect(room.isShallow()).toBe(true);
    const projected = await projectLoroPageState(seed.update);
    expect(projected.markdown).toBe('# Plan\n\nfirst paragraph\n');
    expect(projected.title).toBe('Plan');
  });

  it('refuses a page whose estimated room is over the cap the room sent, before building it', async () => {
    const editorData = editorDataOf('# Plan\n\nfirst paragraph\n');
    const bodyBytes = Buffer.byteLength(JSON.stringify(editorData));
    rows.set('doc_1', page({ editorData }));
    const estimated = Math.ceil(bodyBytes * ROOM_BYTES_PER_BODY_BYTE);

    expect(
      await buildPageSeed({} as any, 'doc_1', 'loro', { roomCapBytes: estimated - 1 }),
    ).toEqual({
      estimatedRoomBytes: estimated,
      reason: 'room_cap',
      roomCapBytes: estimated - 1,
      status: 'too_large',
    });
    expect(
      (await buildPageSeed({} as any, 'doc_1', 'loro', { roomCapBytes: estimated })).status,
    ).toBe('ok');
  });

  // A room would only refuse every edit: the page opens straight on its stored body.
  it("refuses a page whose stored body is past its plan's limit and grace", async () => {
    const editorData = editorDataOf('# Plan\n\nfirst paragraph\n');
    const bodyBytes = Buffer.byteLength(JSON.stringify(editorData));
    rows.set('doc_1', page({ editorData }));
    checkDocumentSizeLimit.mockResolvedValue({ limit: Math.floor(bodyBytes / 1.2), plan: 'free' });

    expect(await buildPageSeed({} as any, 'doc_1', 'loro')).toEqual({
      reason: 'size_blocked',
      status: 'too_large',
    });
    expect(checkDocumentSizeLimit).toHaveBeenCalledWith(
      expect.objectContaining({ bodyBytes, userId: 'u1', workspaceId: 'ws_1' }),
    );
  });

  it('seeds a page in the grace like any other', async () => {
    const editorData = editorDataOf('# Plan\n\nfirst paragraph\n');
    const bodyBytes = Buffer.byteLength(JSON.stringify(editorData));
    rows.set('doc_1', page({ editorData }));
    checkDocumentSizeLimit.mockResolvedValue({ limit: bodyBytes - 1, plan: 'free' });

    expect((await buildPageSeed({} as any, 'doc_1', 'loro')).status).toBe('ok');
  });

  // Its stored body may be back in the grace (the edits that blocked it lived only
  // in the dropped room), yet someone is editing it alone: a new room would fork it.
  it('refuses a page a member is trimming alone after leaving its blocked room', async () => {
    rows.set('doc_1', page({ editorData: editorDataOf('# Plan\n') }));
    isPageHeldBySingleWriter.mockResolvedValue(true);

    expect(await buildPageSeed({} as any, 'doc_1', 'loro')).toEqual({
      reason: 'single_writer',
      status: 'too_large',
    });
    expect(isPageHeldBySingleWriter).toHaveBeenCalledWith('doc_1');
  });

  it('estimates against the 5 MiB room cap when the room sends none', async () => {
    expect(DEFAULT_ROOM_CAP_BYTES).toBe(5 * 1024 * 1024);
    // A body in S3 is measured by its recorded size: no need to read it to refuse it.
    const bodyBytes = Math.ceil((5 * 1024 * 1024 + 1) / ROOM_BYTES_PER_BODY_BYTE);
    rows.set('doc_1', page({ bodyBytes, bodyKey: 'documents/doc_1/a.json.gz', editorData: null }));

    expect(await buildPageSeed({} as any, 'doc_1', 'loro')).toMatchObject({
      roomCapBytes: DEFAULT_ROOM_CAP_BYTES,
      status: 'too_large',
    });
  });

  it('refuses a Yjs room for a page that moved to Loro', async () => {
    rows.set('doc_1', page({ content: 'body\n', metadata: { collabCrdt: 'loro' } }));

    expect(await buildPageSeed({} as any, 'doc_1', 'yjs')).toEqual({ status: 'not_allowed' });
    expect(await buildPageSeed({} as any, 'doc_1')).toEqual({ status: 'not_allowed' });
  });

  it('refuses a personal page', async () => {
    rows.set('doc_1', page({ workspaceId: null }));

    expect(await buildPageSeed({} as any, 'doc_1', 'loro')).toEqual({ status: 'not_allowed' });
    expect(rows.get('doc_1').metadata).toBeUndefined();
  });
});

describe('getPageRoomStatus', () => {
  beforeEach(() => rows.clear());

  it('reports whether the page exists and belongs to a workspace', async () => {
    rows.set('doc_ws', page({}));
    rows.set('doc_personal', page({ workspaceId: null }));

    expect(await getPageRoomStatus({} as any, 'doc_ws')).toEqual({
      exists: true,
      inWorkspace: true,
      workspaceId: 'ws_1',
    });
    expect(await getPageRoomStatus({} as any, 'doc_personal')).toEqual({
      exists: true,
      inWorkspace: false,
      workspaceId: null,
    });
    expect(await getPageRoomStatus({} as any, 'doc_404')).toEqual({
      exists: false,
      inWorkspace: false,
      workspaceId: null,
    });
  });
});
