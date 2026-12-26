// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AsyncTaskModel } from '@/database/models/asyncTask';
import { ChunkModel } from '@/database/models/chunk';
import { DocumentModel } from '@/database/models/document';
import { EmbeddingModel } from '@/database/models/embedding';
import { FileModel } from '@/database/models/file';
import { MessageModel } from '@/database/models/message';
import { ChunkService } from '@/server/services/chunk';
import { DocumentService } from '@/server/services/document';
import { FileService } from '@/server/services/file';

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
vi.mock('@/server/services/file', () => ({ FileService: vi.fn() }));
vi.mock('@/database/server', () => ({ getServerDB: vi.fn() }));

describe('chunkRouter.getFileContents — ID branching', () => {
  const userId = 'user_test';
  let mockCtx: any;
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
      return {} as any;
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
      return {} as any;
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

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does not issue a preview for an inaccessible video', async () => {
    const sign = vi.fn();
    vi.mocked(FileService).mockImplementation(function () {
      return { createPreSignedUrlForPreview: sign } as any;
    });
    const caller = chunkRouter.createCaller(mockCtx);
    await expect(caller.getVideoPreview({ id: 'missing' })).resolves.toBeNull();
    expect(sign).not.toHaveBeenCalled();
  });

  it.each(['pending', 'processing'])(
    'checks the header before reporting a %s preview',
    async (status) => {
      vi.stubEnv('VIDEO_TRANSCRIPTION_COMMAND', '/opt/transcribe');
      fileModelMock.findById.mockResolvedValue({
        fileType: 'video/mp2t',
        name: 'lesson.ts',
        size: 4096,
        url: 'key.ts',
        chunkTaskId: 'task',
      });
      vi.mocked(AsyncTaskModel).mockImplementation(function () {
        return {
          findById: vi.fn().mockResolvedValue({ status, createdAt: new Date() }),
        } as any;
      });
      const video = new Uint8Array(377);
      video[0] = video[188] = video[376] = 0x47;
      const read = vi
        .fn()
        .mockResolvedValueOnce(Buffer.from('export const x = 1;'.padEnd(377)))
        .mockResolvedValueOnce(video);
      vi.mocked(FileService).mockImplementation(function () {
        return {
          getFileByteArray: read,
          getFileMetadata: vi
            .fn()
            .mockRejectedValue(Object.assign(new Error('Preview missing'), { name: 'NotFound' })),
        } as any;
      });
      const caller = chunkRouter.createCaller(mockCtx);
      expect(await caller.getVideoPreview({ id: 'source', includeStatus: true })).toBeNull();
      expect(await caller.getVideoPreview({ id: 'vid', includeStatus: true })).toEqual({
        status: 'pending',
      });
      expect(await caller.getVideoPreview({ id: 'vid' })).toBeNull();
      expect(read).toHaveBeenCalledTimes(2);
    },
  );

  it('checks only sync bytes when the file opens before the parse task exists', async () => {
    vi.stubEnv('VIDEO_TRANSCRIPTION_COMMAND', '/opt/transcribe');
    fileModelMock.findById.mockResolvedValue({
      fileType: 'video/mp2t',
      name: 'lesson.ts',
      url: 'key.ts',
      createdAt: new Date(),
      size: 120000000,
    });
    const header = new Uint8Array(377);
    header[0] = header[188] = header[376] = 0x47;
    const read = vi.fn().mockResolvedValueOnce(header).mockResolvedValueOnce(new Uint8Array(377));
    vi.mocked(FileService).mockImplementation(function () {
      return {
        getFileByteArray: read,
        getFileMetadata: vi
          .fn()
          .mockRejectedValue(Object.assign(new Error('Missing'), { name: 'NoSuchKey' })),
      } as any;
    });
    const caller = chunkRouter.createCaller(mockCtx);
    const input = { id: 'vid', includeStatus: true };
    expect(await caller.getVideoPreview(input)).toEqual({ status: 'pending' });
    expect(read).toHaveBeenCalledWith('key.ts', { prefixBytes: 377, maxBytes: 377 });
    expect(await caller.getVideoPreview(input)).toBeNull();
  });

  it('waits on a preview HEAD 403 only while a video task is active', async () => {
    vi.stubEnv('VIDEO_TRANSCRIPTION_COMMAND', '/opt/transcribe');
    fileModelMock.findById.mockResolvedValue({
      chunkTaskId: 'task',
      fileType: 'video/mp2t',
      name: 'example.ts',
      size: 4096,
      url: 'example.ts',
    });
    const findById = vi
      .fn()
      .mockResolvedValueOnce({ createdAt: new Date(), status: 'processing' })
      .mockResolvedValueOnce({ createdAt: new Date(), status: 'success' });
    vi.mocked(AsyncTaskModel).mockImplementation(function () {
      return { findById } as unknown as AsyncTaskModel;
    });
    const denied = Object.assign(new Error('Preview denied'), {
      $metadata: { httpStatusCode: 403 },
    });
    const video = new Uint8Array(377);
    video[0] = video[188] = video[376] = 0x47;
    const read = vi
      .fn()
      .mockResolvedValueOnce(Buffer.from('export const x = 1;'.padEnd(377)))
      .mockResolvedValueOnce(video)
      .mockResolvedValueOnce(video)
      .mockRejectedValueOnce(new Error('Source denied'));
    vi.mocked(FileService).mockImplementation(function () {
      return {
        getFileByteArray: read,
        getFileMetadata: vi.fn().mockRejectedValue(denied),
      } as unknown as FileService;
    });

    const caller = chunkRouter.createCaller(mockCtx);
    const input = { id: 'example', includeStatus: true };
    await expect(caller.getVideoPreview(input)).resolves.toBeNull();
    expect(read).toHaveBeenCalledWith('example.ts', { prefixBytes: 377, maxBytes: 377 });
    await expect(caller.getVideoPreview(input)).resolves.toEqual({ status: 'pending' });
    await expect(caller.getVideoPreview(input)).rejects.toThrow('Preview denied');
    await expect(caller.getVideoPreview(input)).rejects.toThrow('Source denied');
  });

  it.each([0, 60_001])('reports disabled transcription for a %d ms old video', async (age) => {
    vi.stubEnv('VIDEO_TRANSCRIPTION_COMMAND', undefined);
    fileModelMock.findById.mockResolvedValue({
      createdAt: new Date(Date.now() - age),
      fileType: 'video/mp2t',
      name: 'lesson.ts',
      size: 4096,
      url: 'key.ts',
    });
    const video = new Uint8Array(377);
    video[0] = video[188] = video[376] = 0x47;
    const read = vi
      .fn()
      .mockResolvedValueOnce(Buffer.from('export const x = 1;'.padEnd(377)))
      .mockResolvedValueOnce(video);
    vi.mocked(FileService).mockImplementation(function () {
      return {
        getFileByteArray: read,
        getFileMetadata: vi
          .fn()
          .mockRejectedValue(Object.assign(new Error('Missing'), { name: 'NoSuchKey' })),
      } as unknown as FileService;
    });
    const caller = chunkRouter.createCaller(mockCtx);
    const input = { id: 'vid', includeStatus: true };
    await expect(caller.getVideoPreview(input)).resolves.toBeNull();
    await expect(caller.getVideoPreview(input)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });

  it('signs only the private derivative of the current file', async () => {
    vi.stubEnv('VIDEO_TRANSCRIPTION_COMMAND', undefined);
    fileModelMock.findById.mockResolvedValue({
      fileType: 'video/mp2t',
      name: 'lesson.ts',
      url: 'key.ts',
    });
    const sign = vi.fn().mockResolvedValue('signed');
    vi.mocked(FileService).mockImplementation(function () {
      return {
        createPreSignedUrlForPreview: sign,
        getFileMetadata: vi.fn().mockResolvedValue({ contentLength: 123 }),
      } as any;
    });
    const caller = chunkRouter.createCaller(mockCtx);
    expect(await caller.getVideoPreview({ id: 'vid' })).toBe('signed');
    expect(sign).toHaveBeenCalledWith(
      expect.stringMatching(/^video-previews\/[a-f0-9]{64}\.mp4$/),
      3 * 3600,
    );
  });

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
