// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { uploadRouter } from './upload';

const mocks = vi.hoisted(() => {
  const transaction = {};
  return {
    assertKnowledgeBaseBrowsable: vi.fn(),
    checkHash: vi.fn(),
    create: vi.fn(),
    findKnowledgeBase: vi.fn(),
    serverDB: {
      transaction: vi.fn(async (callback: (trx: unknown) => unknown) => callback(transaction)),
    },
    transaction,
  };
});

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => mocks.serverDB) }));
vi.mock('@/business/server/lambda-routers/file', () => ({ businessFileUploadCheck: vi.fn() }));
vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/asyncTask', () => ({ AsyncTaskModel: vi.fn() }));
vi.mock('@/database/models/chunk', () => ({ ChunkModel: vi.fn() }));
vi.mock('@/database/models/document', () => ({ DocumentModel: vi.fn() }));
vi.mock('@/database/models/knowledgeBase', () => ({
  KnowledgeBaseModel: vi.fn(function () {
    return { findById: mocks.findKnowledgeBase };
  }),
}));
vi.mock('@/database/repositories/knowledge', () => ({ KnowledgeRepo: vi.fn() }));
vi.mock('@/server/services/document', () => ({ DocumentService: vi.fn() }));
vi.mock('@/server/services/knowledgeBaseAccess', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertKnowledgeBaseBrowsable: mocks.assertKnowledgeBaseBrowsable,
}));
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    const findById = vi.fn().mockResolvedValue({ fileHash: upload.hash });
    return { checkHash: mocks.checkHash, create: mocks.create, findById };
  }),
}));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {
      getFileAccessUrl: vi.fn(async ({ id }: { id: string }) => `https://lobehub.com/f/${id}`),
      getFileMetadata: vi.fn().mockResolvedValue({ contentLength: 100 }),
    };
  }),
}));
vi.mock('@/server/services/fileUpload', () => ({
  FileUploadService: vi.fn(function () {
    return {
      findLatest: vi.fn().mockResolvedValue({ fileId: 'settled-file-id', status: 'settled' }),
      hasAnyLiveSession: vi.fn().mockResolvedValue(false),
    };
  }),
}));

const upload = {
  fileType: 'text/plain',
  hash: 'kb-hash',
  knowledgeBaseId: 'kb-1',
  metadata: {},
  name: 'notes.txt',
  size: 100,
  url: 'files/notes.txt',
};

const knowledgeBase = { id: 'kb-1', userId: 'kb-owner', visibility: 'public', workspaceId: 'ws-1' };

const workspaceCaller = () =>
  uploadRouter.createCaller({ userId: 'member-1', workspaceId: 'ws-1' } as any);

describe('uploadRouter.createFile into a knowledge base', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkHash.mockResolvedValue({ isExist: false });
    mocks.create.mockResolvedValue({ id: 'file-1' });
    mocks.findKnowledgeBase.mockResolvedValue(knowledgeBase);
    mocks.assertKnowledgeBaseBrowsable.mockResolvedValue(undefined);
  });

  it('files the upload once the caller may browse the library', async () => {
    await workspaceCaller().createFile(upload);

    expect(mocks.assertKnowledgeBaseBrowsable).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'member-1', workspaceId: 'ws-1' }),
      'kb-1',
      { userId: 'kb-owner', visibility: 'public', workspaceId: 'ws-1' },
    );
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ knowledgeBaseId: 'kb-1' }),
      true,
      mocks.transaction,
    );
  });

  it('refuses a library the caller can only mount', async () => {
    mocks.assertKnowledgeBaseBrowsable.mockRejectedValue(new TRPCError({ code: 'FORBIDDEN' }));

    await expect(workspaceCaller().createFile(upload)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mocks.assertKnowledgeBaseBrowsable).toHaveBeenCalledOnce();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('leaves personal mode to the owner scope', async () => {
    await uploadRouter.createCaller({ userId: 'member-1' } as any).createFile(upload);

    expect(mocks.assertKnowledgeBaseBrowsable).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalled();
  });
});
