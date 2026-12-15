import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isPdfFile } from '@/features/FileViewer/fileType';

import { FileService } from './index';

const {
  mockDeleteKnowledgeItemsByQuery,
  mockGetDocumentById,
  mockGetFileItemById,
  mockNotifyStorageUsageChanged,
  mockRemoveFile,
  mockRemoveFiles,
  mockRemoveUnreferencedFile,
} = vi.hoisted(() => ({
  mockDeleteKnowledgeItemsByQuery: vi.fn(),
  mockGetDocumentById: vi.fn(),
  mockGetFileItemById: vi.fn(),
  mockNotifyStorageUsageChanged: vi.fn(),
  mockRemoveFile: vi.fn(),
  mockRemoveFiles: vi.fn(),
  mockRemoveUnreferencedFile: vi.fn(),
}));

vi.mock('@/business/client/onStorageUsageChanged', () => ({
  notifyStorageUsageChanged: mockNotifyStorageUsageChanged,
}));

vi.mock('@/libs/trpc/client', () => {
  const lambdaClient = {
    document: {
      getDocumentById: { query: mockGetDocumentById },
    },
    file: {
      deleteKnowledgeItemsByQuery: { mutate: mockDeleteKnowledgeItemsByQuery },
      getFileItemById: { query: mockGetFileItemById },
      removeFile: { mutate: mockRemoveFile },
      removeFiles: { mutate: mockRemoveFiles },
      removeUnreferencedFile: { mutate: mockRemoveUnreferencedFile },
    },
  };
  return { lambdaClient, scopedLambdaClient: () => lambdaClient };
});

describe('FileService.getKnowledgeItem', () => {
  const service = new FileService();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses the backing file metadata when resolving a file-backed PDF document', async () => {
    mockGetDocumentById.mockResolvedValue({
      createdAt: new Date('2026-07-22T00:00:00.000Z'),
      fileId: 'file_pdf',
      fileType: 'custom/document',
      filename: 'PDF title without extension',
      id: 'docs_pdf',
      source: 'https://app.lobehub.com/f/file_pdf',
      sourceType: 'file',
      title: 'PDF title without extension',
      totalCharCount: 12_345,
      updatedAt: new Date('2026-07-22T00:00:00.000Z'),
    });
    mockGetFileItemById.mockResolvedValue({
      createdAt: new Date('2026-07-22T00:00:00.000Z'),
      fileType: 'application/pdf',
      id: 'file_pdf',
      name: 'original.pdf',
      size: 98_765,
      sourceType: 'file',
      updatedAt: new Date('2026-07-22T00:00:00.000Z'),
      url: 'https://app.lobehub.com/f/file_pdf',
    });

    const result = await service.getKnowledgeItem('docs_pdf');

    expect(result).toMatchObject({
      fileId: 'file_pdf',
      fileType: 'application/pdf',
      id: 'docs_pdf',
      name: 'original.pdf',
      size: 98_765,
      sourceType: 'document',
      url: 'https://app.lobehub.com/f/file_pdf',
    });
    expect(
      isPdfFile({ fileName: result?.name, fileType: result?.fileType, path: result?.url }),
    ).toBe(true);
  });

  it('keeps native documents as pages without requesting backing file metadata', async () => {
    mockGetDocumentById.mockResolvedValue({
      createdAt: new Date('2026-07-22T00:00:00.000Z'),
      fileId: null,
      fileType: 'custom/document',
      filename: 'Native page',
      id: 'docs_page',
      source: 'page',
      sourceType: 'api',
      title: 'Native page',
      totalCharCount: 100,
      updatedAt: new Date('2026-07-22T00:00:00.000Z'),
    });

    const result = await service.getKnowledgeItem('docs_page');

    expect(mockGetFileItemById).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      fileId: null,
      fileType: 'custom/document',
      id: 'docs_page',
      name: 'Native page',
      sourceType: 'document',
    });
    expect(
      isPdfFile({ fileName: result?.name, fileType: result?.fileType, path: result?.url }),
    ).toBe(false);
  });
});

describe('FileService delete storage usage notification', () => {
  const service = new FileService();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('notifies storage usage listeners after deleting a file', async () => {
    mockRemoveFile.mockResolvedValue(undefined);

    await service.removeFile('file_1');

    expect(mockRemoveFile).toHaveBeenCalledWith({ id: 'file_1' });
    expect(mockNotifyStorageUsageChanged).toHaveBeenCalledTimes(1);
  });

  it('does not notify storage usage listeners when file deletion fails', async () => {
    mockRemoveFile.mockRejectedValue(new Error('delete failed'));

    await expect(service.removeFile('file_1')).rejects.toThrow('delete failed');
    expect(mockNotifyStorageUsageChanged).not.toHaveBeenCalled();
  });

  it('notifies storage usage listeners after removeUnreferencedFile', async () => {
    mockRemoveUnreferencedFile.mockResolvedValue(undefined);

    await service.removeUnreferencedFile('file_2');

    expect(mockNotifyStorageUsageChanged).toHaveBeenCalledTimes(1);
  });

  it('notifies storage usage listeners only when removeFiles deletes non-empty ids', async () => {
    mockRemoveFiles.mockResolvedValue(undefined);

    await service.removeFiles([]);
    expect(mockNotifyStorageUsageChanged).not.toHaveBeenCalled();

    await service.removeFiles(['file_1', 'file_2']);
    expect(mockNotifyStorageUsageChanged).toHaveBeenCalledTimes(1);
  });

  it('notifies storage usage listeners only when deleteKnowledgeItemsByQuery deletes items', async () => {
    mockDeleteKnowledgeItemsByQuery.mockResolvedValueOnce({ count: 0 });
    await service.deleteKnowledgeItemsByQuery({ q: 'missing' });
    expect(mockNotifyStorageUsageChanged).not.toHaveBeenCalled();

    mockDeleteKnowledgeItemsByQuery.mockResolvedValueOnce({ count: 3 });
    await service.deleteKnowledgeItemsByQuery({ q: 'pdf' });
    expect(mockNotifyStorageUsageChanged).toHaveBeenCalledTimes(1);
  });
});
