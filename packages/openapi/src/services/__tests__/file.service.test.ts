import { describe, expect, it, vi } from 'vitest';

import { ApiException } from '../../common/errors';
import { DeletedResourceSchema } from '../../types/common.type';
import {
  FileChunkStatusResponseSchema,
  FileDetailSchema,
  FileUrlResponseSchema,
} from '../../types/file.type';
import { FileUploadService } from '../file.service';

// Only the collaborators the service builds in its constructor are stubbed;
// the projection and response assembly under test stay real.
vi.mock('@/database/models/rbac', () => ({ RbacModel: class {} }));
vi.mock('@/database/models/file', () => ({ FileModel: class {} }));
vi.mock('@/database/models/document', () => ({ DocumentModel: class {} }));
vi.mock('@/database/models/chunk', () => ({ ChunkModel: class {} }));
vi.mock('@/database/models/asyncTask', () => ({ AsyncTaskModel: class {} }));
vi.mock('@/database/models/knowledgeBase', () => ({ KnowledgeBaseModel: class {} }));
vi.mock('@/server/modules/S3', () => ({ FileS3: class {} }));
vi.mock('@/server/services/document', () => ({ DocumentService: class {} }));
vi.mock('@/server/services/file', () => ({ FileService: class {} }));
vi.mock('@/business/server/lambda-routers/file', () => ({ businessFileUploadCheck: vi.fn() }));

const { assertKnowledgeBaseBrowsable } = vi.hoisted(() => ({
  assertKnowledgeBaseBrowsable: vi.fn(),
}));
vi.mock('@/server/services/knowledgeBaseAccess', () => ({ assertKnowledgeBaseBrowsable }));

/** A full `files` row, private columns included, as the database returns it. */
const fileRow = {
  accessedAt: new Date('2024-01-03T00:00:00Z'),
  chunkTaskId: 'task-chunk',
  clientId: null,
  createdAt: new Date('2024-01-01T00:00:00Z'),
  deletedAt: null,
  deletedBy: null,
  embeddingTaskId: null,
  fileHash: 'hash',
  fileType: 'image/png',
  id: 'file-1',
  metadata: { path: 'files/a.png' },
  name: 'a.png',
  parentId: null,
  size: 12,
  source: null,
  updatedAt: new Date('2024-01-02T00:00:00Z'),
  url: 'https://cdn.example.com/files/a.png',
  userId: 'user-1',
  visibility: 'public',
  workspaceId: null,
};

const buildService = () => {
  const service = new FileUploadService({} as any, 'user-1') as any;
  service.resolveOperationPermission = vi.fn().mockResolvedValue({ isPermitted: true });
  service.findFileByIdWithPermission = vi.fn().mockResolvedValue(fileRow);
  return service;
};

// Round-trip through JSON the way `c.json` does; `structuredClone` would keep the `Date` objects.
// oxlint-disable-next-line unicorn/prefer-structured-clone
const asJson = (value: unknown) => JSON.parse(JSON.stringify(value));

describe('FileUploadService response payloads', () => {
  it('keeps parsed page content out of the success log', async () => {
    const content = 'synthetic-private-page-text';
    const service = buildService();
    service.findFileByIdWithPermission.mockResolvedValue({
      ...fileRow,
      fileType: 'application/pdf',
    });
    service.documentService = {
      parseFile: vi.fn().mockResolvedValue({ content, pages: [{ content }] }),
    };
    service.log = vi.fn();

    await expect(service.parseFile('file-1', { skipExist: true })).resolves.toMatchObject({
      content,
      metadata: { pages: 1 },
      parseStatus: 'completed',
    });
    expect(JSON.stringify(service.log.mock.calls)).not.toContain(content);
    expect(service.log).toHaveBeenCalledWith(
      'info',
      'File parsed successfully',
      expect.objectContaining({ pageCount: 1 }),
    );
  });

  // Regression: DELETE /files/:id answered with no `data` at all.
  it('reports the deleted file id', async () => {
    const service = buildService();
    service.coreFileService = { deleteFile: vi.fn() };
    service.fileModel = { delete: vi.fn() };

    const result = await service.deleteFile('file-1');

    expect(result).toEqual({ deleted: true, id: 'file-1' });
    expect(service.fileModel.delete).toHaveBeenCalledWith('file-1');
    expect(() => DeletedResourceSchema.parse(result)).not.toThrow();
  });

  it('returns only the public file columns in a file detail', async () => {
    const result = asJson(await buildService().getFileDetail('file-1'));

    expect(() => FileDetailSchema.parse(result)).not.toThrow();
    expect(result.file).not.toHaveProperty('userId');
  });

  it('matches the documented pre-signed URL payload', async () => {
    const service = buildService();
    service.s3Service = { createPreSignedUrlForPreview: vi.fn().mockResolvedValue('https://s') };

    const result = await service.getFileUrl('file-1', { expiresIn: 60 });

    expect(() => FileUrlResponseSchema.parse(result)).not.toThrow();
  });

  it('matches the documented chunk status payload', async () => {
    const service = buildService();
    service.chunkModel = { countByFileId: vi.fn().mockResolvedValue(3) };
    service.asyncTaskModel = {
      findById: vi.fn().mockResolvedValue({
        error: { body: { detail: 'boom' }, name: 'ChunkError' },
        id: 'task-chunk',
        status: 'error',
      }),
    };

    const result = asJson(await service.getFileChunkStatus('file-1'));

    expect(() => FileChunkStatusResponseSchema.parse(result)).not.toThrow();
  });
});

describe('FileUploadService.parseFile', () => {
  const buildParseService = (parseFile: () => Promise<unknown>) => {
    const service = buildService();
    service.findFileByIdWithPermission = vi
      .fn()
      .mockResolvedValue({ ...fileRow, fileType: 'application/pdf', name: 'a.pdf' });
    service.documentModel = { findByFileId: vi.fn().mockResolvedValue(undefined) };
    service.documentService = { parseFile: vi.fn(parseFile) };
    return service;
  };

  it('returns the parsed content when parsing succeeds', async () => {
    const service = buildParseService(async () => ({
      content: 'hello',
      pages: [{}],
      title: 'Doc',
      totalCharCount: 5,
      totalLineCount: 1,
    }));

    const result = await service.parseFile('file-1');

    expect(result).toMatchObject({ content: 'hello', fileId: 'file-1', parseStatus: 'completed' });
  });

  // Regression: a failed parse answered HTTP 200 "File parsed successfully" with
  // `parseStatus: 'failed'` in the payload instead of an error.
  it('raises a 422 unprocessable_entity error when parsing fails', async () => {
    const service = buildParseService(async () => {
      throw new Error('corrupt PDF');
    });

    const error = await service.parseFile('file-1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiException);
    expect(error).toMatchObject({
      code: 'unprocessable_entity',
      message: 'File could not be parsed: corrupt PDF',
      status: 422,
    });
  });
});

describe('FileUploadService.uploadFile into a knowledge base', () => {
  const upload = () => new File(['hello'], 'a.txt', { type: 'text/plain' });

  const buildUploadService = (knowledgeBase: unknown) => {
    const service = new FileUploadService({} as any, 'member-1', 'ws-1') as any;
    service.resolveOperationPermission = vi.fn().mockResolvedValue({ isPermitted: true });
    service.knowledgeBaseModel = { findById: vi.fn().mockResolvedValue(knowledgeBase) };
    service.validateFile = vi.fn().mockRejectedValue(new Error('stop after the KB check'));
    service.log = vi.fn();
    return service;
  };

  const knowledgeBase = {
    id: 'kb-1',
    userId: 'kb-owner',
    visibility: 'public',
    workspaceId: 'ws-1',
  };

  it('refuses a knowledge base the caller cannot see', async () => {
    const service = buildUploadService(undefined);

    await expect(service.uploadFile(upload(), { knowledgeBaseId: 'kb-1' })).rejects.toMatchObject({
      name: 'NotFoundError',
    });
    expect(service.validateFile).not.toHaveBeenCalled();
  });

  it('refuses a knowledge base the caller cannot browse', async () => {
    const service = buildUploadService(knowledgeBase);
    assertKnowledgeBaseBrowsable.mockRejectedValueOnce(new Error('FORBIDDEN'));

    await expect(service.uploadFile(upload(), { knowledgeBaseId: 'kb-1' })).rejects.toMatchObject({
      name: 'AuthorizationError',
    });
    expect(assertKnowledgeBaseBrowsable).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'member-1', workspaceId: 'ws-1' }),
      'kb-1',
      expect.objectContaining({ userId: 'kb-owner', workspaceId: 'ws-1' }),
    );
    expect(service.validateFile).not.toHaveBeenCalled();
  });

  it('goes on with the upload once the knowledge base passes', async () => {
    const service = buildUploadService(knowledgeBase);
    assertKnowledgeBaseBrowsable.mockResolvedValueOnce(undefined);

    await expect(service.uploadFile(upload(), { knowledgeBaseId: 'kb-1' })).rejects.toThrow(
      'stop after the KB check',
    );
    expect(service.validateFile).toHaveBeenCalled();
  });
});
