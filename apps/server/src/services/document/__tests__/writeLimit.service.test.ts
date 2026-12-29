import { type LobeChatDatabase } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DocumentModel } from '@/database/models/document';
import { FileModel } from '@/database/models/file';
import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';

import { DocumentHistoryService } from '../history';
import { DocumentService } from '../index';

const { checkDocumentCountLimit, checkDocumentSizeLimit } = vi.hoisted(() => ({
  checkDocumentSizeLimit: vi.fn(),
  checkDocumentCountLimit: vi.fn(),
}));

vi.mock('@/business/server/document/countLimit', () => ({
  checkDocumentCountLimit,
}));
vi.mock('@/business/server/document/writeLimit', () => ({
  checkDocumentSizeLimit,
}));
vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => null }));
vi.mock('@/server/services/resourceEvents', () => ({ publishResourceEvent: vi.fn() }));
vi.mock('@/database/models/document');
vi.mock('@/database/models/file');
vi.mock('@/database/models/knowledgeBase');
vi.mock('../../file');
vi.mock('../history');

const longEditorData = (length: number) => ({
  root: {
    children: [{ children: [{ text: 'x'.repeat(length), type: 'text' }], type: 'paragraph' }],
    type: 'root',
  },
});

const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** A 10-byte limit: anything over 11 bytes that grows is refused. */
const refuse = () => checkDocumentSizeLimit.mockResolvedValue({ limit: 10, plan: 'free' });

describe('DocumentService per-document size limit', () => {
  const documentModel = {
    countPersonalAuthoredDocuments: vi.fn(),
    create: vi.fn(),
    findById: vi.fn(),
    update: vi.fn(),
  };
  const db = {
    transaction: async (fn: (tx: unknown) => unknown) => fn({ execute: vi.fn() }),
  } as unknown as LobeChatDatabase;
  const service = () => new DocumentService(db, 'user-1', 'ws-1');

  beforeEach(() => {
    vi.clearAllMocks();
    checkDocumentSizeLimit.mockResolvedValue({ limit: null });
    checkDocumentCountLimit.mockResolvedValue({ allowed: true });
    documentModel.countPersonalAuthoredDocuments.mockResolvedValue(0);
    documentModel.create.mockResolvedValue({ id: 'doc-1' });
    documentModel.findById.mockResolvedValue({
      content: '12345678901234',
      fileType: 'custom/document',
      id: 'doc-1',
      updatedAt: new Date(),
    });
    documentModel.update.mockResolvedValue(new Date());
    vi.mocked(DocumentModel).mockImplementation(function () {
      return documentModel as any;
    });
    vi.mocked(DocumentHistoryService).mockImplementation(function () {
      return { createHistory: vi.fn() } as any;
    });
    vi.mocked(FileModel).mockImplementation(function () {
      return {} as any;
    });
    vi.mocked(KnowledgeBaseModel).mockImplementation(function () {
      return {} as any;
    });
  });

  describe('createDocument', () => {
    it('refuses an over-limit body before inserting a row', async () => {
      refuse();

      await expect(
        service().createDocument({ content: 'x'.repeat(20), title: 'T' }),
      ).rejects.toMatchObject({
        cause: { data: { bodyBytes: 20, code: 'DocumentSizeLimitExceeded', limit: 10 } },
        code: 'BAD_REQUEST',
      });

      expect(checkDocumentSizeLimit).toHaveBeenCalledWith(
        expect.objectContaining({
          bodyBytes: 20,
          previousBytes: 0,
          userId: 'user-1',
          workspaceId: 'ws-1',
        }),
      );
      expect(documentModel.create).not.toHaveBeenCalled();
    });

    it('skips the check for a system write', async () => {
      refuse();

      await service().createDocument({
        content: 'x'.repeat(20),
        title: 'T',
        writeSource: 'system',
      });

      expect(checkDocumentSizeLimit).not.toHaveBeenCalled();
      expect(documentModel.create).toHaveBeenCalled();
    });

    it('passes the agent source to the limit check', async () => {
      await service().createDocument({ content: 'abc', title: 'T', writeSource: 'agent' });

      expect(checkDocumentSizeLimit).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'agent' }),
      );
    });

    it('measures the serialized editor data, not the Markdown', async () => {
      const editorData = longEditorData(30);
      refuse();

      await expect(
        service().createDocument({ content: '', editorData, title: 'T' }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

      expect(checkDocumentSizeLimit).toHaveBeenCalledWith(
        expect.objectContaining({ bodyBytes: bytesOf(editorData) }),
      );
      expect(documentModel.create).not.toHaveBeenCalled();
    });

    it('saves a body in the grace band and reports its size', async () => {
      const editorData = longEditorData(1000);
      const bodyBytes = bytesOf(editorData);
      checkDocumentSizeLimit.mockResolvedValue({ limit: bodyBytes - 10, plan: 'free' });

      const created = await service().createDocument({ content: 'x', editorData, title: 'T' });

      expect(documentModel.create).toHaveBeenCalled();
      expect(created.size).toEqual({
        bodyBytes,
        limit: bodyBytes - 10,
        plan: 'free',
        state: 'grace',
      });
    });
  });

  describe('updateDocument', () => {
    it('refuses a write that grows the document past the limit and its grace', async () => {
      refuse();

      await expect(
        service().updateDocument('doc-1', { content: 'x'.repeat(20) }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

      expect(documentModel.update).not.toHaveBeenCalled();
    });

    it('allows a write that shrinks an already over-limit document and reports it blocked', async () => {
      refuse();

      const result = await service().updateDocument('doc-1', { content: 'x'.repeat(12) });

      expect(documentModel.update).toHaveBeenCalled();
      expect(result.size).toEqual({ bodyBytes: 12, limit: 10, plan: 'free', state: 'blocked' });
    });

    it('exempts a system write', async () => {
      refuse();

      await service().updateDocument('doc-1', { content: 'x'.repeat(20), writeSource: 'system' });

      expect(documentModel.update).toHaveBeenCalled();
    });

    // The room accepts browser edits without measuring them, so a projection
    // that grows the page past the limit must not reach the row.
    it('refuses a room projection that grows the page past the limit', async () => {
      refuse();

      await expect(
        service().updateDocument('doc-1', {
          content: 'x'.repeat(20),
          origin: 'room-projection',
        }),
      ).rejects.toMatchObject({ cause: { data: { code: 'DocumentSizeLimitExceeded' } } });

      expect(documentModel.update).not.toHaveBeenCalled();
    });

    it('lets a room projection through when a system write grew the page', async () => {
      refuse();

      await service().updateDocument('doc-1', {
        content: 'x'.repeat(20),
        origin: 'room-projection',
        writeSource: 'system',
      });

      expect(documentModel.update).toHaveBeenCalled();
    });

    it('checks a client restore: its history id is not proof of the body', async () => {
      refuse();

      await expect(
        service().updateDocument('doc-1', {
          content: 'x'.repeat(20),
          restoreFromHistoryId: 'h1',
        }),
      ).rejects.toThrow(TRPCError);
      expect(documentModel.update).not.toHaveBeenCalled();
    });

    it('refuses over-limit editor data sent without content', async () => {
      refuse();

      await expect(
        service().updateDocument('doc-1', { editorData: longEditorData(20) }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

      expect(documentModel.update).not.toHaveBeenCalled();
    });

    it('saves editor data in the grace band and reports its size', async () => {
      const editorData = longEditorData(1000);
      const bodyBytes = bytesOf(editorData);
      checkDocumentSizeLimit.mockResolvedValue({ limit: bodyBytes - 10, plan: 'free' });

      const result = await service().updateDocument('doc-1', { content: 'x', editorData });

      expect(documentModel.update).toHaveBeenCalled();
      expect(checkDocumentSizeLimit).toHaveBeenCalledWith(
        expect.objectContaining({ bodyBytes, previousBytes: 14 }),
      );
      expect(result.size).toEqual({
        bodyBytes,
        limit: bodyBytes - 10,
        plan: 'free',
        state: 'grace',
      });
    });

    // The editor's plugins normalize a page when it saves: the JSON can come back
    // ~4.5% bigger even though the user shortened it.
    it('saves a shorter over-limit page whose normalized JSON is bigger', async () => {
      const stored = longEditorData(1000);
      documentModel.findById.mockResolvedValue({
        content: 'y'.repeat(1000),
        editorData: stored,
        fileType: 'custom/document',
        id: 'doc-1',
        updatedAt: new Date(),
      });
      const normalized = {
        root: {
          ...stored.root,
          children: [{ ...stored.root.children[0], direction: 'ltr', format: '', indent: 0 }],
          direction: 'ltr',
        },
      };
      refuse();

      const result = await service().updateDocument('doc-1', {
        content: 'y'.repeat(990),
        editorData: normalized,
      });

      expect(bytesOf(normalized)).toBeGreaterThan(bytesOf(stored));
      expect(documentModel.update).toHaveBeenCalled();
      expect(result.size).toMatchObject({ bodyBytes: bytesOf(normalized), state: 'blocked' });
    });

    it('measures a stored body in S3 by its recorded size', async () => {
      documentModel.findById.mockResolvedValue({
        bodyBytes: 5000,
        bodyKey: 'documents/doc-1/a.json.gz',
        content: '12345678901234',
        editorData: longEditorData(1),
        fileType: 'custom/document',
        id: 'doc-1',
        updatedAt: new Date(),
      });

      const result = await service().updateDocument('doc-1', { title: 'Renamed' });

      expect(result.size).toMatchObject({ bodyBytes: 5000, state: 'ok' });
    });
  });

  describe('total document count limit', () => {
    it('refuses creating a new document when the count limit is reached, while leaving updates allowed', async () => {
      checkDocumentCountLimit.mockResolvedValue({ actual: 25, allowed: false, limit: 10 });

      await expect(
        service().createDocument({ content: 'hello', title: 'T' }),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      expect(documentModel.create).not.toHaveBeenCalled();

      await expect(service().updateDocument('doc-1', { content: 'edited' })).resolves.toBeDefined();
      expect(documentModel.update).toHaveBeenCalled();
    });

    it('lets folder creation proceed even when the document count limit is reached', async () => {
      checkDocumentCountLimit.mockResolvedValue({ actual: 25, allowed: false, limit: 10 });

      await service().createDocument({ fileType: 'custom/folder', title: 'Archive' });

      expect(checkDocumentCountLimit).not.toHaveBeenCalled();
      expect(documentModel.create).toHaveBeenCalled();
    });

    it('checks a batch once with the total non-folder count before inserting', async () => {
      await service().createDocuments([
        { fileType: 'custom/folder', title: 'Folder' },
        { content: 'a', title: 'Doc A' },
        { content: 'b', title: 'Doc B' },
      ]);

      expect(checkDocumentCountLimit).toHaveBeenCalledTimes(1);
      expect(checkDocumentCountLimit).toHaveBeenCalledWith(
        expect.objectContaining({ addingCount: 2, userId: 'user-1', workspaceId: 'ws-1' }),
      );
      expect(documentModel.create).toHaveBeenCalledTimes(3);
    });
  });
});
