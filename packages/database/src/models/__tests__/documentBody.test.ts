// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, documents, knowledgeBases, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentDocumentModel } from '../agentDocuments';
import { DocumentModel } from '../document';
import { KnowledgeBaseModel } from '../knowledgeBase';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'document-body-copy-user';
const agentId = 'document-body-copy-agent';
const sourceKey = 'documents/docs_body_src/abc.json';
const BODY_BYTES = 700 * 1024;

const copyStoredBody = vi.fn(async (_key: string, targetDocumentId: string) => ({
  bodyBytes: BODY_BYTES,
  bodyKey: `documents/${targetDocumentId}/abc.json`,
}));

const insertSource = (values: Partial<typeof documents.$inferInsert> = {}) =>
  serverDB.insert(documents).values({
    bodyBytes: BODY_BYTES,
    bodyKey: sourceKey,
    content: '# Large',
    editorData: null,
    fileType: 'custom/document',
    id: 'docs_body_src',
    source: 'page',
    sourceType: 'api',
    title: 'Large',
    totalCharCount: 7,
    totalLineCount: 1,
    userId,
    ...values,
  });

const readDocument = async (id: string) => {
  const [row] = await serverDB.select().from(documents).where(eq(documents.id, id));
  return row!;
};

beforeEach(async () => {
  copyStoredBody.mockClear();
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values({ id: agentId, userId });
});

afterEach(async () => {
  await serverDB.delete(documents);
  await serverDB.delete(knowledgeBases);
  await serverDB.delete(users);
});

describe('copying a document whose body is in object storage', () => {
  describe('DocumentModel.copyToWorkspace', () => {
    const model = () => new DocumentModel(serverDB, userId);

    it('stores the copy under its own id', async () => {
      await insertSource();

      const { rootId } = await model().copyToWorkspace('docs_body_src', null, userId, undefined, {
        copyStoredBody,
      });

      expect(rootId).not.toBe('docs_body_src');
      expect(copyStoredBody).toHaveBeenCalledWith(sourceKey, rootId);
      expect(await readDocument(rootId)).toMatchObject({
        bodyBytes: BODY_BYTES,
        bodyKey: `documents/${rootId}/abc.json`,
        content: '# Large',
        editorData: null,
      });
    });

    it('refuses to copy without a way to copy the stored body', async () => {
      await insertSource();

      await expect(model().copyToWorkspace('docs_body_src', null, userId)).rejects.toThrow(
        /object storage/,
      );
      expect(await serverDB.select().from(documents)).toHaveLength(1);
    });

    it('copies an inline body as it is', async () => {
      await insertSource({ bodyBytes: null, bodyKey: null, editorData: { root: { v: 1 } } });

      const { rootId } = await model().copyToWorkspace('docs_body_src', null, userId, undefined, {
        copyStoredBody,
      });

      expect(copyStoredBody).not.toHaveBeenCalled();
      expect(await readDocument(rootId)).toMatchObject({
        bodyKey: null,
        editorData: { root: { v: 1 } },
      });
    });
  });

  describe('KnowledgeBaseModel.copyToWorkspace', () => {
    it('stores each copied document under its own id', async () => {
      const kbModel = new KnowledgeBaseModel(serverDB, userId);
      const { id: knowledgeBaseId } = await kbModel.create({ name: 'Large KB' });
      await insertSource({ knowledgeBaseId });

      const { id: copiedKbId } = await kbModel.copyToWorkspace(
        knowledgeBaseId,
        null,
        userId,
        undefined,
        {
          copyStoredBody,
        },
      );

      const [copy] = await serverDB
        .select()
        .from(documents)
        .where(eq(documents.knowledgeBaseId, copiedKbId));
      expect(copy!.id).not.toBe('docs_body_src');
      expect(copyStoredBody).toHaveBeenCalledWith(sourceKey, copy!.id);
      expect(copy).toMatchObject({ bodyKey: `documents/${copy!.id}/abc.json`, editorData: null });
    });
  });

  describe('AgentDocumentModel.copy', () => {
    it('stores the copied backing document under its own id', async () => {
      const agentDocumentModel = new AgentDocumentModel(serverDB, userId);
      const created = await agentDocumentModel.create(agentId, 'large.md', '# Large');
      await serverDB
        .update(documents)
        .set({
          bodyBytes: BODY_BYTES,
          bodyKey: `documents/${created.documentId}/abc.json`,
          editorData: null,
        })
        .where(eq(documents.id, created.documentId));

      const copied = await agentDocumentModel.copy(created.id, 'Large copy', { copyStoredBody });

      expect(copied?.documentId).toBeDefined();
      expect(copied!.documentId).not.toBe(created.documentId);
      expect(copyStoredBody).toHaveBeenCalledWith(
        `documents/${created.documentId}/abc.json`,
        copied!.documentId,
      );
      expect(await readDocument(copied!.documentId)).toMatchObject({
        bodyKey: `documents/${copied!.documentId}/abc.json`,
        editorData: null,
      });
    });
  });
});

describe('writing an inline body over one in object storage', () => {
  it('DocumentModel.update drops the stored body key', async () => {
    await insertSource();

    await new DocumentModel(serverDB, userId).update('docs_body_src', {
      editorData: { root: { v: 2 } },
    });

    expect(await readDocument('docs_body_src')).toMatchObject({
      bodyBytes: null,
      bodyKey: null,
      editorData: { root: { v: 2 } },
    });
  });

  it('DocumentModel.update keeps a key the caller writes with it', async () => {
    await insertSource();

    await new DocumentModel(serverDB, userId).update('docs_body_src', {
      bodyBytes: 1,
      bodyKey: 'documents/docs_body_src/next.json',
      editorData: null,
    });

    expect(await readDocument('docs_body_src')).toMatchObject({
      bodyKey: 'documents/docs_body_src/next.json',
    });
  });

  it('AgentDocumentModel.update drops the key, also when the body is cleared', async () => {
    const agentDocumentModel = new AgentDocumentModel(serverDB, userId);
    const created = await agentDocumentModel.create(agentId, 'large.md', '# Large');
    await serverDB
      .update(documents)
      .set({ bodyBytes: BODY_BYTES, bodyKey: sourceKey, editorData: null })
      .where(eq(documents.id, created.documentId));

    await agentDocumentModel.update(created.id, {
      content: 'raw',
      editorData: null,
      fileType: 'text/plain',
    });

    expect(await readDocument(created.documentId)).toMatchObject({
      bodyBytes: null,
      bodyKey: null,
      editorData: null,
    });
  });
});
