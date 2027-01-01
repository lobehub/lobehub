// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AsyncTaskModel } from '@/database/models/asyncTask';
import { ChunkModel } from '@/database/models/chunk';
import { DocumentModel } from '@/database/models/document';
import { EmbeddingModel } from '@/database/models/embedding';
import { FileModel } from '@/database/models/file';
import { MessageModel } from '@/database/models/message';
import { router } from '@/libs/trpc/lambda';
import { ChunkService } from '@/server/services/chunk';
import { DocumentService } from '@/server/services/document';
import { AsyncTaskStatus } from '@/types/asyncTask';

import { chunkRouter } from '../chunk';

vi.mock('@/database/models/asyncTask', () => ({ AsyncTaskModel: vi.fn() }));
// readKnowledge checks whether a docs_* document was deleted from every agent; these
// documents never were.
vi.mock('@/database/models/agentDocuments', () => ({
  AgentDocumentModel: vi.fn(function () {
    return { listRevokedFromAllAgents: async () => [] };
  }),
}));
vi.mock('@/database/models/chunk', () => ({ ChunkModel: vi.fn() }));
vi.mock('@/database/models/document', () => ({ DocumentModel: vi.fn() }));
vi.mock('@/database/models/embedding', () => ({ EmbeddingModel: vi.fn() }));
vi.mock('@/database/models/file', () => ({ FileModel: vi.fn() }));
vi.mock('@/database/models/message', () => ({ MessageModel: vi.fn() }));
vi.mock('@/server/services/chunk', () => ({ ChunkService: vi.fn() }));
vi.mock('@/server/services/document', () => ({ DocumentService: vi.fn() }));
vi.mock('@/database/server', () => ({ getServerDB: vi.fn() }));

describe('chunkRouter.getFileContents — ID branching', () => {
  const userId = 'user_test';
  let mockCtx: any;
  const queue = vi.fn().mockResolvedValue('task_new');
  const tasks = { delete: vi.fn(), findById: vi.fn() };
  let documentModelMock: any;
  let fileModelMock: any;
  let documentServiceMock: any;

  beforeEach(() => {
    vi.clearAllMocks();

    documentModelMock = { findById: vi.fn(), findByFileId: vi.fn() };
    fileModelMock = { findById: vi.fn() };
    documentServiceMock = { parseFile: vi.fn() };

    vi.mocked(DocumentModel).mockImplementation(function () {
      return documentModelMock;
    });
    vi.mocked(FileModel).mockImplementation(function () {
      return fileModelMock;
    });
    vi.mocked(DocumentService).mockImplementation(function () {
      return documentServiceMock;
    });
    vi.mocked(AsyncTaskModel).mockImplementation(function () {
      return tasks as any;
    });
    vi.mocked(ChunkModel).mockImplementation(function () {
      return {} as any;
    });
    vi.mocked(EmbeddingModel).mockImplementation(function () {
      return {} as any;
    });
    vi.mocked(MessageModel).mockImplementation(function () {
      return {} as any;
    });
    vi.mocked(ChunkService).mockImplementation(function () {
      return { enqueueFileParse: queue } as any;
    });

    mockCtx = {
      userId,
      asyncTaskModel: {},
      chunkModel: {},
      chunkService: {},
      documentModel: documentModelMock,
      documentService: documentServiceMock,
      embeddingModel: {},
      fileModel: fileModelMock,
      messageModel: {},
      searchRepo: {},
    };
  });

  it('requires explicit opt-in even if the saved MIME differs from the upload', async () => {
    fileModelMock.findById.mockResolvedValue({ fileType: 'video/mp4', id: 'file_clip' });
    const caller = chunkRouter.createCaller(mockCtx);
    await caller.createParseFileTask({ id: 'file_clip' });
    expect(queue).not.toHaveBeenCalled();

    await caller.createParseFileTask({ id: 'file_clip', transcribeVideo: true });
    expect(queue).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'file_clip' }),
      expect.objectContaining({ transcribeVideo: true }),
    );
  });

  it('only retries a previously failed video transcription', async () => {
    const file = { fileType: 'video/mp4', id: 'file_clip' };
    const caller = chunkRouter.createCaller(mockCtx);
    fileModelMock.findById.mockResolvedValue(file);
    await caller.retryParseFileTask({ id: file.id });
    fileModelMock.findById.mockResolvedValue({ ...file, chunkTaskId: 'task' });
    tasks.findById.mockResolvedValue({ status: AsyncTaskStatus.Processing });
    await caller.retryParseFileTask({ id: file.id });
    expect(tasks.delete).not.toHaveBeenCalled();
    expect(queue).not.toHaveBeenCalled();

    tasks.findById.mockResolvedValue({ status: AsyncTaskStatus.Error });
    await caller.retryParseFileTask({ id: file.id });
    expect(queue).toHaveBeenCalledTimes(1);
    expect(tasks.delete).toHaveBeenCalledWith('task');
  });

  it.each(['createParseFileTask', 'retryParseFileTask'] as const)(
    'requires both file and model permissions for %s on videos',
    async (method) => {
      fileModelMock.findById.mockResolvedValue({ fileType: 'video/webm', id: 'file_clip' });
      for (const scope of ['file:read', 'model:invoke']) {
        const caller = router({ chunk: chunkRouter }).createCaller({
          ...mockCtx,
          apiKeyScopes: ['knowledge:write', scope],
        });
        const request = { id: 'file_clip', transcribeVideo: true };
        await expect(caller.chunk[method](request)).rejects.toMatchObject({
          code: 'FORBIDDEN',
          message: 'Video indexing requires file:read and model:invoke.',
        });
      }
    },
  );

  it('reads docs_* directly from documents table without touching files', async () => {
    documentModelMock.findById.mockResolvedValue({
      content: '# 推荐信\n\nMain body text here.',
      filename: '推荐信.md',
      id: 'docs_pPAXDRIqlgxrG0HV',
      metadata: { tag: 'letter' },
      title: '推荐信',
    });

    const caller = chunkRouter.createCaller(mockCtx);
    const result = await caller.getFileContents({ fileIds: ['docs_pPAXDRIqlgxrG0HV'] });

    expect(documentModelMock.findById).toHaveBeenCalledWith('docs_pPAXDRIqlgxrG0HV');
    expect(fileModelMock.findById).not.toHaveBeenCalled();
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      content: '# 推荐信\n\nMain body text here.',
      fileId: 'docs_pPAXDRIqlgxrG0HV',
      filename: '推荐信',
      metadata: { tag: 'letter' },
    });
    expect(result[0].error).toBeUndefined();
  });

  it('returns "Document not found" for missing docs_* id', async () => {
    documentModelMock.findById.mockResolvedValue(undefined);

    const caller = chunkRouter.createCaller(mockCtx);
    const result = await caller.getFileContents({ fileIds: ['docs_missing'] });

    expect(result[0]).toMatchObject({
      content: '',
      error: 'Document not found',
      fileId: 'docs_missing',
    });
    expect(fileModelMock.findById).not.toHaveBeenCalled();
  });

  it('falls through to file lookup for file_* id', async () => {
    fileModelMock.findById.mockResolvedValue({ id: 'file_xyz', name: 'doc.pdf' });
    documentModelMock.findByFileId.mockResolvedValue({
      content: 'parsed pdf content',
      metadata: null,
    });

    const caller = chunkRouter.createCaller(mockCtx);
    const result = await caller.getFileContents({ fileIds: ['file_xyz'] });

    expect(fileModelMock.findById).toHaveBeenCalledWith('file_xyz');
    expect(documentModelMock.findByFileId).toHaveBeenCalledWith('file_xyz');
    expect(documentModelMock.findById).not.toHaveBeenCalled();
    expect(result[0]).toMatchObject({
      content: 'parsed pdf content',
      fileId: 'file_xyz',
      filename: 'doc.pdf',
    });
  });

  it('returns "File not found" for missing file_* id', async () => {
    fileModelMock.findById.mockResolvedValue(undefined);

    const caller = chunkRouter.createCaller(mockCtx);
    const result = await caller.getFileContents({ fileIds: ['file_missing'] });

    expect(result[0]).toMatchObject({
      content: '',
      error: 'File not found',
      fileId: 'file_missing',
    });
  });

  it('handles mixed batch of docs_* and file_*', async () => {
    documentModelMock.findById.mockResolvedValue({
      content: 'doc content',
      filename: 'note.md',
      id: 'docs_a',
      title: 'Note',
    });
    fileModelMock.findById.mockResolvedValue({ id: 'file_b', name: 'paper.pdf' });
    documentModelMock.findByFileId.mockResolvedValue({
      content: 'pdf content',
      metadata: null,
    });

    const caller = chunkRouter.createCaller(mockCtx);
    const result = await caller.getFileContents({ fileIds: ['docs_a', 'file_b'] });

    expect(result).toHaveLength(2);
    const docsResult = result.find((r) => r.fileId === 'docs_a');
    const fileResult = result.find((r) => r.fileId === 'file_b');
    expect(docsResult?.content).toBe('doc content');
    expect(fileResult?.content).toBe('pdf content');
  });
});
