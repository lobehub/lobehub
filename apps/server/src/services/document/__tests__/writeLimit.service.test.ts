import { type LobeChatDatabase } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DocumentModel } from '@/database/models/document';
import { FileModel } from '@/database/models/file';
import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';

import { DocumentHistoryService } from '../history';
import { DocumentService } from '../index';

const { checkDocumentCharLimit, checkDocumentCountLimit } = vi.hoisted(() => ({
  checkDocumentCharLimit: vi.fn(),
  checkDocumentCountLimit: vi.fn(),
}));

vi.mock('@/business/server/document/countLimit', () => ({
  checkDocumentCountLimit,
}));
vi.mock('@/business/server/document/writeLimit', () => ({
  checkDocumentCharLimit,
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

const refuse = () => checkDocumentCharLimit.mockResolvedValue({ allowed: false, limit: 10 });

describe('DocumentService per-document character limit', () => {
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
    checkDocumentCharLimit.mockResolvedValue({ allowed: true });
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
    it('refuses over-limit content before inserting a row', async () => {
      refuse();

      await expect(
        service().createDocument({ content: 'x'.repeat(11), title: 'T' }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

      expect(checkDocumentCharLimit).toHaveBeenCalledWith(
        expect.objectContaining({ charCount: 11, userId: 'user-1', workspaceId: 'ws-1' }),
      );
      expect(documentModel.create).not.toHaveBeenCalled();
    });

    it('skips the check for a system write', async () => {
      refuse();

      await service().createDocument({
        content: 'x'.repeat(11),
        title: 'T',
        writeSource: 'system',
      });

      expect(checkDocumentCharLimit).not.toHaveBeenCalled();
      expect(documentModel.create).toHaveBeenCalled();
    });

    it('passes the agent source to the limit check', async () => {
      await service().createDocument({ content: 'abc', title: 'T', writeSource: 'agent' });

      expect(checkDocumentCharLimit).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'agent' }),
      );
    });

    it('measures editor data sent without matching content', async () => {
      refuse();

      await expect(
        service().createDocument({ content: '', editorData: longEditorData(11), title: 'T' }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

      expect(checkDocumentCharLimit).toHaveBeenCalledWith(
        expect.objectContaining({ charCount: 11 }),
      );
      expect(documentModel.create).not.toHaveBeenCalled();
    });

    it('does not check a document without content', async () => {
      refuse();

      await service().createDocument({ editorData: {}, title: 'T' });

      expect(documentModel.create).toHaveBeenCalled();
    });
  });

  describe('updateDocument', () => {
    it('refuses a write that makes the document longer than the limit', async () => {
      refuse();

      await expect(
        service().updateDocument('doc-1', { content: 'x'.repeat(20) }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

      expect(documentModel.update).not.toHaveBeenCalled();
    });

    it('allows a write that shrinks an already over-limit document', async () => {
      refuse();

      await service().updateDocument('doc-1', { content: 'x'.repeat(12) });

      expect(documentModel.update).toHaveBeenCalled();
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
      ).rejects.toMatchObject({ cause: { data: { code: 'DocumentCharLimitExceeded' } } });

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

    it('allows editor data that carries no more text than the stored body', async () => {
      refuse();

      await service().updateDocument('doc-1', { editorData: { root: {} } });

      expect(checkDocumentCharLimit).not.toHaveBeenCalled();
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
