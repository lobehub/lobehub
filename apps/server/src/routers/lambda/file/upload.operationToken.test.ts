// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FileSource } from '@/types/files';

import { uploadRouter } from './upload';

const mocks = vi.hoisted(() => {
  const transaction = {};
  return {
    checkHash: vi.fn(),
    create: vi.fn(),
    findOperation: vi.fn(),
    getAgentVisibility: vi.fn(),
    serverDB: {
      transaction: vi.fn(async (callback: (trx: unknown) => unknown) => callback(transaction)),
    },
    transaction,
  };
});

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => mocks.serverDB) }));
vi.mock('@/business/server/lambda-routers/file', () => ({
  businessFileUploadCheck: vi.fn(),
}));
vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn(function () {
    return { getAgentVisibility: mocks.getAgentVisibility };
  }),
}));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn(function () {
    return { findById: mocks.findOperation };
  }),
}));
vi.mock('@/database/models/asyncTask', () => ({ AsyncTaskModel: vi.fn() }));
vi.mock('@/database/models/chunk', () => ({ ChunkModel: vi.fn() }));
vi.mock('@/database/models/document', () => ({ DocumentModel: vi.fn() }));
vi.mock('@/database/models/knowledgeBase', () => ({ KnowledgeBaseModel: vi.fn() }));
vi.mock('@/database/repositories/knowledge', () => ({ KnowledgeRepo: vi.fn() }));
vi.mock('@/server/services/document', () => ({ DocumentService: vi.fn() }));
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    // The file its upload settled into, under the same content hash.
    const findById = vi.fn().mockResolvedValue({ fileHash: 'evidence-hash' });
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
      // The caller's own upload of the pathname, already settled once.
      findLatest: vi.fn().mockResolvedValue({ fileId: 'settled-file-id', status: 'settled' }),
      hasAnyLiveSession: vi.fn().mockResolvedValue(false),
    };
  }),
}));

const upload = {
  fileType: 'image/png',
  hash: 'evidence-hash',
  metadata: {},
  name: 'R11-ENV-recheck.png',
  size: 100,
  url: 'files/2026-10-21/evidence-hash.png',
};

const operationCaller = (
  capabilities = [
    'hetero:ingest',
    'hetero:finish',
    'hetero:intervention:read',
    'acceptance:evidence',
  ],
) =>
  uploadRouter.createCaller({
    heteroOperationCapabilities: capabilities,
    heteroOperationScope: 'op_task_run',
    userId: 'operation-owner',
    workspaceId: 'workspace-1',
  } as any);

const chatRunCaller = () =>
  operationCaller(['hetero:ingest', 'hetero:finish', 'hetero:intervention:read']);

describe('uploadRouter.createFile with a run operation token', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkHash.mockResolvedValue({ isExist: false });
    mocks.create.mockResolvedValue({ id: 'evidence-file' });
  });

  it('files the upload as private acceptance evidence', async () => {
    // The acceptance CLI uploads evidence with no source or visibility. Under the
    // run's token it must not land in the creator's resource library.
    await operationCaller().createFile(upload);

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        knowledgeBaseId: undefined,
        parentId: undefined,
        source: FileSource.Acceptance,
        visibility: 'private',
      }),
      true,
      mocks.transaction,
    );
  });

  it.each([
    ['a document parent', { parentId: 'docs_owner_folder' }],
    ['a knowledge base', { knowledgeBaseId: 'kb_owner' }],
    ['public visibility', { visibility: 'public' as const }],
    ['another source', { source: FileSource.PageEditor }],
  ])('refuses %s', async (_label, extra) => {
    await expect(operationCaller().createFile({ ...upload, ...extra })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('leaves a user session free to file into its library', async () => {
    await uploadRouter
      .createCaller({ userId: 'operation-owner', workspaceId: 'workspace-1' } as any)
      .createFile({ ...upload, source: FileSource.PageEditor, visibility: 'public' });

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ source: FileSource.PageEditor, visibility: 'public' }),
      true,
      mocks.transaction,
    );
  });
});

describe('uploadRouter.createFile with a chat run operation token', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkHash.mockResolvedValue({ isExist: false });
    mocks.create.mockResolvedValue({ id: 'tool-image' });
  });

  it.each([
    ['names it', { source: FileSource.ToolResult }],
    // The image uploader of a CLI already on a device sends no source.
    ['names no source', {}],
  ])('files a tool-result image when the upload %s', async (_label, extra) => {
    await expect(chatRunCaller().createFile({ ...upload, ...extra })).resolves.toEqual({
      id: 'tool-image',
      url: 'https://lobehub.com/f/tool-image',
    });

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ source: FileSource.ToolResult, visibility: 'private' }),
      true,
      mocks.transaction,
    );
  });

  it.each([
    ['acceptance evidence', { source: FileSource.Acceptance }],
    ['a library source', { source: FileSource.PageEditor }],
    ['an unknown source', { source: 'not-a-source' }],
    ['a knowledge base', { knowledgeBaseId: 'kb_owner', source: FileSource.ToolResult }],
    ['public visibility', { source: FileSource.ToolResult, visibility: 'public' as const }],
  ])('refuses %s', async (_label, extra) => {
    await expect(chatRunCaller().createFile({ ...upload, ...extra })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('lets a Task run name a tool-result image alongside its evidence', async () => {
    await operationCaller().createFile({ ...upload, source: FileSource.ToolResult });

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ source: FileSource.ToolResult, visibility: 'private' }),
      true,
      mocks.transaction,
    );
  });
});

describe('uploadRouter.createFile for a file the agent uploads on purpose', () => {
  // `lh file upload` in a run names the agent; the image uploader and the acceptance CLI do not.
  const agentUpload = { ...upload, conversationAgentId: 'agt_named_by_the_client' };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkHash.mockResolvedValue({ isExist: false });
    mocks.create.mockResolvedValue({ id: 'shared-file' });
    mocks.findOperation.mockResolvedValue({ agentId: 'agt_run' });
    mocks.getAgentVisibility.mockResolvedValue('public');
  });

  it.each([
    ['a chat run', chatRunCaller],
    ['a Task run', operationCaller],
  ])('is public for a public agent in %s', async (_label, caller) => {
    // Regression: the file was private, so the agent that uploaded it was then told that the
    // file does not exist.
    await caller().createFile(agentUpload);

    expect(mocks.findOperation).toHaveBeenCalledWith('op_task_run');
    expect(mocks.getAgentVisibility).toHaveBeenCalledWith('agt_run');
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ source: FileSource.ToolResult, visibility: 'public' }),
      true,
      mocks.transaction,
    );
  });

  it.each([
    ['the agent is private', () => mocks.getAgentVisibility.mockResolvedValue('private'), {}],
    ['the agent is gone', () => mocks.getAgentVisibility.mockResolvedValue(null), {}],
    ['the run has no agent', () => mocks.findOperation.mockResolvedValue({ agentId: null }), {}],
    ['private is asked for', () => {}, { visibility: 'private' as const }],
    ['it is a tool-result image', () => {}, { source: FileSource.ToolResult }],
  ])('stays private when %s', async (_label, arrange, extra) => {
    arrange();

    await chatRunCaller().createFile({ ...agentUpload, ...extra });

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ source: FileSource.ToolResult, visibility: 'private' }),
      true,
      mocks.transaction,
    );
  });

  it('cannot ask for public visibility itself', async () => {
    await expect(
      chatRunCaller().createFile({ ...agentUpload, visibility: 'public' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
