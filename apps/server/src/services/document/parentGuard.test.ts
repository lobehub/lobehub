import { describe, expect, it, vi } from 'vitest';

import type { DocumentModel } from '@/database/models/document';

import { assertValidDocumentParent, assertValidFileParent } from './parentGuard';

const buildModel = ({
  ancestorOf = [],
  fileOnChain = [],
  parent,
}: {
  ancestorOf?: string[];
  fileOnChain?: string[];
  parent?: { fileType: string; id: string; knowledgeBaseId: string | null };
}) => {
  const findById = vi.fn(async (id: string) =>
    parent?.id === id ? { ...parent, parentId: null } : undefined,
  );
  const isAncestorOf = vi.fn(async (ancestorId: string, nodeId: string) =>
    ancestorOf.includes(`${ancestorId}>${nodeId}`),
  );
  const isFileOnParentChain = vi.fn(async (fileId: string, nodeId: string) =>
    fileOnChain.includes(`${fileId}>${nodeId}`),
  );

  return {
    findById,
    isAncestorOf,
    isFileOnParentChain,
    model: { findById, isAncestorOf, isFileOnParentChain } as unknown as DocumentModel,
  };
};

describe('assertValidDocumentParent', () => {
  it('accepts a folder in the same library', async () => {
    const { model } = buildModel({
      parent: { fileType: 'custom/folder', id: 'docs_folder', knowledgeBaseId: 'kb_1' },
    });

    await expect(
      assertValidDocumentParent(model, { knowledgeBaseId: 'kb_1', parentId: 'docs_folder' }),
    ).resolves.toMatchObject({ id: 'docs_folder' });
  });

  it('rejects a parent that is the document itself', async () => {
    const { model, findById } = buildModel({});

    await expect(
      assertValidDocumentParent(model, {
        documentId: 'docs_self',
        knowledgeBaseId: 'kb_1',
        parentId: 'docs_self',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'DOCUMENT_PARENT_SELF' });
    expect(findById).not.toHaveBeenCalled();
  });

  it('rejects a parent row that does not exist in scope', async () => {
    const { model } = buildModel({});

    await expect(
      assertValidDocumentParent(model, { knowledgeBaseId: 'kb_1', parentId: 'docs_gone' }),
    ).rejects.toMatchObject({ message: 'DOCUMENT_PARENT_NOT_FOUND' });
  });

  it('rejects a parent from another library', async () => {
    const { model } = buildModel({
      parent: { fileType: 'custom/folder', id: 'docs_other', knowledgeBaseId: 'kb_2' },
    });

    await expect(
      assertValidDocumentParent(model, { knowledgeBaseId: 'kb_1', parentId: 'docs_other' }),
    ).rejects.toMatchObject({ message: 'DOCUMENT_PARENT_OUTSIDE_KNOWLEDGE_BASE' });
  });

  it('rejects a leaf holding a library document', async () => {
    const { model } = buildModel({
      parent: { fileType: 'custom/document', id: 'docs_leaf', knowledgeBaseId: 'kb_1' },
    });

    await expect(
      assertValidDocumentParent(model, { knowledgeBaseId: 'kb_1', parentId: 'docs_leaf' }),
    ).rejects.toMatchObject({ message: 'DOCUMENT_PARENT_NOT_FOLDER' });
  });

  it('rejects a move under the document’s own descendant', async () => {
    const { model, isAncestorOf } = buildModel({
      ancestorOf: ['docs_parent>docs_child'],
      parent: { fileType: 'custom/folder', id: 'docs_child', knowledgeBaseId: 'kb_1' },
    });

    await expect(
      assertValidDocumentParent(model, {
        documentId: 'docs_parent',
        knowledgeBaseId: 'kb_1',
        parentId: 'docs_child',
      }),
    ).rejects.toMatchObject({ message: 'DOCUMENT_PARENT_CYCLE' });
    expect(isAncestorOf).toHaveBeenCalledWith('docs_parent', 'docs_child');
  });

  it('lets a standalone page nest under another page, outside any library', async () => {
    const { model } = buildModel({
      parent: { fileType: 'custom/document', id: 'docs_page', knowledgeBaseId: null },
    });

    await expect(
      assertValidDocumentParent(model, { knowledgeBaseId: null, parentId: 'docs_page' }),
    ).resolves.toMatchObject({ id: 'docs_page' });
  });

  it('lets an uploaded file’s page move into a library folder', async () => {
    // The page carries no `knowledge_base_id`; the library is on its file. This
    // is the explorer moving a PDF between folders under the page's `docs_` id.
    const { model } = buildModel({
      parent: { fileType: 'custom/folder', id: 'docs_folder', knowledgeBaseId: 'kb_1' },
    });

    await expect(
      assertValidDocumentParent(model, {
        documentId: 'docs_pdf_page',
        fileBacked: true,
        knowledgeBaseId: null,
        parentId: 'docs_folder',
      }),
    ).resolves.toMatchObject({ id: 'docs_folder' });
  });

  it('still refuses a self or looping parent for an uploaded file’s page', async () => {
    const { model } = buildModel({
      ancestorOf: ['docs_pdf_page>docs_folder'],
      parent: { fileType: 'custom/folder', id: 'docs_folder', knowledgeBaseId: 'kb_1' },
    });
    const input = { documentId: 'docs_pdf_page', fileBacked: true, knowledgeBaseId: null };

    await expect(
      assertValidDocumentParent(model, { ...input, parentId: 'docs_pdf_page' }),
    ).rejects.toMatchObject({ message: 'DOCUMENT_PARENT_SELF' });
    await expect(
      assertValidDocumentParent(model, { ...input, parentId: 'docs_folder' }),
    ).rejects.toMatchObject({ message: 'DOCUMENT_PARENT_CYCLE' });
  });

  it('keeps the library rule for a library note even though it is file-backed', async () => {
    const { model } = buildModel({
      parent: { fileType: 'custom/folder', id: 'docs_other', knowledgeBaseId: 'kb_2' },
    });

    await expect(
      assertValidDocumentParent(model, {
        documentId: 'docs_note',
        fileBacked: true,
        knowledgeBaseId: 'kb_1',
        parentId: 'docs_other',
      }),
    ).rejects.toMatchObject({ message: 'DOCUMENT_PARENT_OUTSIDE_KNOWLEDGE_BASE' });
  });
});

describe('assertValidFileParent', () => {
  it('accepts a folder that is not the file’s own page', async () => {
    const { isFileOnParentChain, model } = buildModel({});

    await expect(
      assertValidFileParent(model, {
        fileId: 'file_pdf',
        parent: { fileId: null, id: 'docs_folder' },
      }),
    ).resolves.toBeUndefined();
    expect(isFileOnParentChain).toHaveBeenCalledWith('file_pdf', 'docs_folder');
  });

  it('refuses filing a file under its own page', async () => {
    const { isFileOnParentChain, model } = buildModel({});

    await expect(
      assertValidFileParent(model, {
        fileId: 'file_note',
        parent: { fileId: 'file_note', id: 'docs_note' },
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'DOCUMENT_PARENT_SELF' });
    expect(isFileOnParentChain).not.toHaveBeenCalled();
  });

  it('refuses filing a file under something below its own page', async () => {
    const { model } = buildModel({ fileOnChain: ['file_note>docs_child'] });

    await expect(
      assertValidFileParent(model, {
        fileId: 'file_note',
        parent: { fileId: null, id: 'docs_child' },
      }),
    ).rejects.toMatchObject({ message: 'DOCUMENT_PARENT_CYCLE' });
  });
});
