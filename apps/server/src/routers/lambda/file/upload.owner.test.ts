// @vitest-environment node
import type { inferProcedureInput } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LambdaContext } from '@/libs/trpc/lambda/context';

import { uploadRouter } from './upload';

const mocks = vi.hoisted(() => {
  const transaction = {};
  return {
    checkHash: vi.fn(),
    create: vi.fn(),
    findById: vi.fn(),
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
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return { checkHash: mocks.checkHash, create: mocks.create, findById: mocks.findById };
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
  fileType: 'image/png',
  hash: 'owner-hash',
  metadata: {},
  name: 'photo.png',
  size: 100,
  url: 'files/photo.png',
};

type UploadInput = inferProcedureInput<typeof uploadRouter.createFile>;

// The procedure builds its own models from the user id; the rest of the
// request context is unused here.
const personalContext = { userId: 'user-1' } as unknown as LambdaContext;

const caller = () => uploadRouter.createCaller(personalContext);

const storedOwner = () => mocks.create.mock.calls[0][0].owner;

describe('uploadRouter.createFile owner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkHash.mockResolvedValue({ isExist: false });
    mocks.create.mockResolvedValue({ id: 'file-1' });
    mocks.findKnowledgeBase.mockResolvedValue({ id: 'kb-1', userId: 'user-1' });
    mocks.findById.mockResolvedValue({ fileHash: upload.hash });
  });

  it('files the same bytes again for a new owner instead of returning the earlier upload', async () => {
    // The same object was uploaded into a chat; uploading it into the Drive is
    // not a retry of that upload, even though every other field matches.
    mocks.checkHash.mockResolvedValue({ isExist: true, url: upload.url });
    mocks.findById.mockResolvedValue({
      fileHash: upload.hash,
      fileType: upload.fileType,
      id: 'settled-file-id',
      metadata: upload.metadata,
      name: upload.name,
      ownerType: 'message',
      parentId: null,
      size: upload.size,
      source: null,
      url: upload.url,
    });

    const result = await caller().createFile({ ...upload, owner: { type: 'library' } });

    expect(result.id).toBe('file-1');
    expect(storedOwner()).toEqual({ type: 'library' });
  });

  it('stores the owner the upload names, with its kind', async () => {
    await caller().createFile({ ...upload, owner: { kind: 'agent', type: 'avatar' } });

    expect(storedOwner()).toEqual({ kind: 'agent', type: 'avatar' });
  });

  it('takes the owner from the source when an upload names none', async () => {
    // An operation-token tool-result upload, or a chat attachment from an older client.
    await caller().createFile({ ...upload, source: 'chat-attachment' });

    expect(storedOwner()).toEqual({ type: 'message' });
  });

  it('treats an upload that names no owner as library material', async () => {
    await caller().createFile(upload);

    expect(storedOwner()).toEqual({ type: 'library' });
  });

  it('refuses an owner id, which only the server binds', async () => {
    // What a client could send over the wire; the input type has no owner id.
    const forged = {
      ...upload,
      owner: { id: 'msg-of-someone-else', type: 'message' },
    } as unknown as UploadInput;

    await expect(caller().createFile(forged)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('files an upload into a knowledge base as library material, whatever owner it names', async () => {
    await caller().createFile({ ...upload, knowledgeBaseId: 'kb-1', owner: { type: 'message' } });

    expect(storedOwner()).toEqual({ type: 'library' });
  });
});
