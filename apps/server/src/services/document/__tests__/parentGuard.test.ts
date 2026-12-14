import { describe, expect, it, vi } from 'vitest';

import type { DocumentModel } from '@/database/models/document';

import { assertValidDocumentParent } from '../parentGuard';

const buildModel = ({
  ancestorOf = [],
  parent,
}: {
  ancestorOf?: string[];
  parent?: { fileType: string; id: string; knowledgeBaseId: string | null };
}) => {
  const findById = vi.fn(async (id: string) =>
    parent?.id === id ? { ...parent, parentId: null } : undefined,
  );
  const isAncestorOf = vi.fn(async (ancestorId: string, nodeId: string) =>
    ancestorOf.includes(`${ancestorId}>${nodeId}`),
  );

  return { model: { findById, isAncestorOf } as unknown as DocumentModel, findById, isAncestorOf };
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
});
