import { type LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DocumentModel } from '@/database/models/document';
import { FileModel } from '@/database/models/file';
import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';

import { DocumentService } from './index';

vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => null }));
vi.mock('@/database/models/document');
vi.mock('@/database/models/file');
vi.mock('@/database/models/knowledgeBase');
vi.mock('../file');
vi.mock('./history');

/**
 * `createDocument` validates the navigation parent before any row — the
 * library's mirror file included — is written. The parent is read to check the
 * link only: a library child still takes its visibility from the library.
 */
describe('DocumentService.createDocument — navigation parent', () => {
  const documentModel = {
    create: vi.fn(),
    findById: vi.fn(),
    isAncestorOf: vi.fn(),
  };
  const fileModel = { create: vi.fn() };
  const knowledgeBaseModel = { findById: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    documentModel.create.mockResolvedValue({ id: 'doc-1' });
    fileModel.create.mockResolvedValue({ id: 'file-1' });
    knowledgeBaseModel.findById.mockResolvedValue({ id: 'kb-1', visibility: 'public' });
    vi.mocked(DocumentModel).mockImplementation(function () {
      return documentModel as any;
    });
    vi.mocked(FileModel).mockImplementation(function () {
      return fileModel as any;
    });
    vi.mocked(KnowledgeBaseModel).mockImplementation(function () {
      return knowledgeBaseModel as any;
    });
  });

  const createChild = (parentId: string) =>
    new DocumentService({} as LobeChatDatabase, 'user-1', 'ws-1').createDocument({
      editorData: {},
      knowledgeBaseId: 'kb-1',
      parentId,
      title: 'Child',
    });

  it('files a library child under a folder and keeps the library visibility', async () => {
    documentModel.findById.mockResolvedValue({
      fileType: 'custom/folder',
      id: 'parent-1',
      knowledgeBaseId: 'kb-1',
      visibility: 'private',
    });

    await createChild('parent-1');

    expect(documentModel.findById).toHaveBeenCalledTimes(1);
    expect(documentModel.findById).toHaveBeenCalledWith('parent-1');
    expect(fileModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: 'parent-1', visibility: 'public' }),
      false,
    );
    expect(documentModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: 'parent-1', visibility: 'public' }),
    );
  });

  it('refuses a missing parent before writing anything', async () => {
    documentModel.findById.mockResolvedValue(undefined);

    await expect(createChild('missing-parent')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'DOCUMENT_PARENT_NOT_FOUND',
    });
    expect(fileModel.create).not.toHaveBeenCalled();
    expect(documentModel.create).not.toHaveBeenCalled();
  });

  it('refuses a parent from another library before writing anything', async () => {
    documentModel.findById.mockResolvedValue({
      fileType: 'custom/folder',
      id: 'parent-2',
      knowledgeBaseId: 'kb-2',
    });

    await expect(createChild('parent-2')).rejects.toMatchObject({
      message: 'DOCUMENT_PARENT_OUTSIDE_KNOWLEDGE_BASE',
    });
    expect(fileModel.create).not.toHaveBeenCalled();
    expect(documentModel.create).not.toHaveBeenCalled();
  });

  it('refuses a page as the parent of a library child', async () => {
    documentModel.findById.mockResolvedValue({
      fileType: 'custom/document',
      id: 'page-1',
      knowledgeBaseId: 'kb-1',
    });

    await expect(createChild('page-1')).rejects.toMatchObject({
      message: 'DOCUMENT_PARENT_NOT_FOLDER',
    });
    expect(documentModel.create).not.toHaveBeenCalled();
  });
});
