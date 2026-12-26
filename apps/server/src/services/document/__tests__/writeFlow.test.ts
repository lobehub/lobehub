import { beforeEach, describe, expect, it, vi } from 'vitest';

import { updateDocumentThroughRoom } from '@/server/services/pageCollab/bodyWriter';
import { getResourceMeta, type ResourceMeta } from '@/server/services/resourcePermission';

import {
  createDocumentFromInput,
  type DocumentWriteContext,
  updateDocumentFromInput,
} from '../writeFlow';

vi.mock('@/business/server/document-mention/notifyActivity', () => ({
  notifyDocumentMention: vi.fn(),
}));
vi.mock('@/server/services/knowledgeBaseAccess', () => ({
  assertContentsNotInRestrictedKnowledgeBase: vi.fn(),
}));
vi.mock('@/server/services/resourcePermission', () => ({ getResourceMeta: vi.fn() }));
vi.mock('@/server/services/pageCollab/bodyWriter', () => ({
  updateDocumentThroughRoom: vi.fn(async (_db: unknown, _service: unknown, id: string) => ({ id })),
}));
vi.mock('@/database/models/resourcePermission', () => ({
  ResourcePermissionModel: class {
    setAccessLevel = vi.fn();
  },
}));
vi.mock('../editorData', () => ({
  resolveDocumentWrite: async ({ content }: { content?: string }) => ({
    content,
    editorData: content === undefined ? undefined : { root: {} },
  }),
}));

const buildContext = (workspaceId?: string) => {
  const createDocument = vi.fn(async (params: { parentId?: string; title: string }) => ({
    id: 'doc-new',
    parentId: params.parentId ?? null,
    title: params.title,
    visibility: 'private',
  }));
  const findBySlug = vi.fn(async (slug: string) =>
    slug === 'meeting-minutes' ? { id: 'folder-id' } : undefined,
  );
  const ctx = {
    documentModel: { findBySlug },
    documentService: { createDocument },
    serverDB: {},
    userId: 'user-1',
    workspaceId,
  } as unknown as DocumentWriteContext;

  return { createDocument, ctx };
};

describe('createDocumentFromInput', () => {
  beforeEach(() => {
    vi.mocked(getResourceMeta).mockReset();
  });

  it('creates inside a folder addressed by its slug', async () => {
    const { createDocument, ctx } = buildContext();

    await createDocumentFromInput(ctx, {
      content: '# Weekly sync',
      parentId: 'meeting-minutes',
      title: 'Weekly sync',
    });

    expect(createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ editorData: { root: {} }, parentId: 'folder-id' }),
    );
  });

  it('creates inside a folder addressed by its id', async () => {
    const { createDocument, ctx } = buildContext();

    await createDocumentFromInput(ctx, { parentId: 'folder-id', title: 'Weekly sync' });

    expect(createDocument).toHaveBeenCalledWith(expect.objectContaining({ parentId: 'folder-id' }));
  });

  it('refuses a workspace parent the caller cannot see, before writing', async () => {
    const { createDocument, ctx } = buildContext('ws-1');
    vi.mocked(getResourceMeta).mockResolvedValue({
      userId: 'someone-else',
      visibility: 'private',
      workspaceId: 'ws-1',
    } satisfies ResourceMeta);

    await expect(
      createDocumentFromInput(ctx, { parentId: 'folder-id', title: 'Weekly sync' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(createDocument).not.toHaveBeenCalled();
  });
});

describe('updateDocumentFromInput — moving a document', () => {
  const folder = { fileType: 'custom/folder', id: 'docs_folder', knowledgeBaseId: 'kb_1' };

  const buildMoveContext = (current: Record<string, unknown>) => {
    const rows: Record<string, Record<string, unknown>> = { [folder.id]: folder };
    rows[current.id as string] = current;
    const documentModel = {
      findById: vi.fn(async (id: string) => rows[id]),
      isAncestorOf: vi.fn(async () => false),
    };
    const ctx = {
      documentModel,
      documentService: {},
      serverDB: {},
      userId: 'user-1',
    } as unknown as DocumentWriteContext;

    return { ctx, documentModel };
  };

  beforeEach(() => {
    vi.mocked(updateDocumentThroughRoom).mockClear();
  });

  it('refuses to make a folder its own parent, before writing', async () => {
    // The 2026-12-13 shape: a library folder whose `parent_id` names itself.
    const { ctx } = buildMoveContext({ ...folder, parentId: null });

    await expect(
      updateDocumentFromInput(ctx, { id: 'docs_folder', parentId: 'docs_folder' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'DOCUMENT_PARENT_SELF' });
    expect(updateDocumentThroughRoom).not.toHaveBeenCalled();
  });

  it('refuses a move under the document’s own descendant', async () => {
    const { ctx, documentModel } = buildMoveContext({
      fileType: 'custom/folder',
      id: 'docs_top',
      knowledgeBaseId: 'kb_1',
      parentId: null,
    });
    documentModel.isAncestorOf.mockResolvedValue(true);

    await expect(
      updateDocumentFromInput(ctx, { id: 'docs_top', parentId: 'docs_folder' }),
    ).rejects.toMatchObject({ message: 'DOCUMENT_PARENT_CYCLE' });
    expect(documentModel.isAncestorOf).toHaveBeenCalledWith('docs_top', 'docs_folder');
    expect(updateDocumentThroughRoom).not.toHaveBeenCalled();
  });

  it('moves an uploaded file’s page into a library folder', async () => {
    // Listed in the library under its `docs_` id, but the row has no
    // `knowledge_base_id`: its library is on the file.
    const { ctx } = buildMoveContext({
      fileId: 'file_pdf',
      fileType: 'custom/document',
      id: 'docs_pdf_page',
      knowledgeBaseId: null,
      parentId: null,
    });

    await updateDocumentFromInput(ctx, { id: 'docs_pdf_page', parentId: 'docs_folder' });

    expect(updateDocumentThroughRoom).toHaveBeenCalledWith(
      ctx.serverDB,
      ctx.documentService,
      'docs_pdf_page',
      expect.objectContaining({ parentId: 'docs_folder' }),
      expect.anything(),
    );
  });

  it('does not re-check a parent that is unchanged', async () => {
    const { ctx, documentModel } = buildMoveContext({
      fileType: 'custom/document',
      id: 'docs_note',
      knowledgeBaseId: 'kb_1',
      parentId: 'docs_folder',
    });

    await updateDocumentFromInput(ctx, { id: 'docs_note', parentId: 'docs_folder' });

    expect(documentModel.findById).toHaveBeenCalledTimes(1);
    expect(updateDocumentThroughRoom).toHaveBeenCalled();
  });
});
