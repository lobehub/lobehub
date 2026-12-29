// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { agentShareFileAccessScope } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveAttachmentMetadata, resolveAttachmentsByFileIds } from './resolveAttachments';

const mocks = vi.hoisted(() => ({
  createCachedPreSignedUrlForPreview: vi.fn(),
  findByIds: vi.fn(),
  getFileAccessUrl: vi.fn(),
  getFullFileUrl: vi.fn(),
  parseFile: vi.fn(),
}));

vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn().mockImplementation(function () {
    return {
      findByIds: mocks.findByIds,
    };
  }),
}));

vi.mock('@/server/services/document', () => ({
  DocumentService: vi.fn().mockImplementation(function () {
    return { parseFile: mocks.parseFile };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      createCachedPreSignedUrlForPreview: mocks.createCachedPreSignedUrlForPreview,
      getFileAccessUrl: mocks.getFileAccessUrl,
      getFullFileUrl: mocks.getFullFileUrl,
    };
  }),
  getFileProxyUrl: (fileId: string) => `https://app.lobehub.com/f/${fileId}`,
}));

describe('resolveAttachmentMetadata', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns a stable proxy URL alongside refreshed preview URLs', async () => {
    mocks.findByIds.mockResolvedValue([
      {
        fileType: 'application/pdf',
        id: 'file_historical',
        name: 'report.pdf',
        size: 42,
        url: 'tasks/report.pdf',
      },
    ]);
    mocks.getFullFileUrl.mockResolvedValue(
      'https://storage.example.com/tasks/report.pdf?X-Amz-Signature=current',
    );

    const result = await resolveAttachmentMetadata({
      db: {} as LobeChatDatabase,
      fileIds: ['file_historical'],
      userId: 'user-1',
    });

    expect(result).toEqual([
      {
        downloadUrl: 'https://app.lobehub.com/f/file_historical',
        fileType: 'application/pdf',
        id: 'file_historical',
        name: 'report.pdf',
        size: 42,
        url: 'https://storage.example.com/tasks/report.pdf?X-Amz-Signature=current',
      },
    ]);
  });

  it('never signs or parses another workspace member’s public attachment for a visitor', async () => {
    mocks.findByIds.mockResolvedValue([
      {
        fileType: 'image/png',
        id: 'own',
        name: 'image.png',
        size: 42,
        url: 'own.png',
        userId: 'visitor',
      },
      {
        fileType: 'text/plain',
        id: 'other',
        name: 'other.txt',
        size: 9,
        url: 'other.txt',
        userId: 'member',
      },
    ]);
    mocks.createCachedPreSignedUrlForPreview.mockResolvedValue('https://signed.test/own');
    const result = await resolveAttachmentsByFileIds({
      db: {} as LobeChatDatabase,
      fileIds: ['own', 'other'],
      userId: 'visitor',
      visitorOwned: true,
      workspaceId: 'ws',
    });
    expect(result.orderedFileIds).toEqual(['own']);
    expect(result.imageList[0].url).toBe('https://signed.test/own');
    expect(mocks.createCachedPreSignedUrlForPreview).toHaveBeenCalledTimes(1);
    expect(mocks.parseFile).not.toHaveBeenCalled();
    expect(mocks.getFileAccessUrl).not.toHaveBeenCalled();
  });

  it('uses the provenance-scoped reader for an agent-share run', async () => {
    const fileAccessScope = agentShareFileAccessScope({
      shareId: 'share-1',
      visitorUserId: 'visitor-1',
    });
    mocks.findByIds.mockResolvedValue([
      {
        fileType: 'image/png',
        id: 'file-visitor',
        name: 'cat.png',
        size: 42,
        url: 'agent-share/cat.png',
      },
    ]);
    mocks.getFileAccessUrl.mockResolvedValue('https://app.lobehub.com/f/file-visitor');

    const result = await resolveAttachmentsByFileIds({
      db: {} as LobeChatDatabase,
      fileAccessScope,
      fileIds: ['file-visitor'],
      userId: 'creator-1',
    });

    expect(mocks.findByIds).toHaveBeenCalledWith(['file-visitor'], fileAccessScope);
    expect(result.orderedFileIds).toEqual(['file-visitor']);
    // The model input layer reads the type to keep formats such as SVG out of vision parts.
    expect(result.imageList).toEqual([
      {
        alt: 'cat.png',
        id: 'file-visitor',
        mimeType: 'image/png',
        url: 'https://app.lobehub.com/f/file-visitor',
      },
    ]);
  });

  it('passes share provenance into document parsing', async () => {
    const fileAccessScope = agentShareFileAccessScope({
      shareId: 'share-1',
      visitorUserId: 'visitor-1',
    });
    mocks.findByIds.mockResolvedValue([
      {
        fileType: 'application/pdf',
        id: 'file-visitor-pdf',
        name: 'report.pdf',
        size: 42,
        url: 'agent-share/report.pdf',
      },
    ]);
    mocks.getFileAccessUrl.mockResolvedValue('https://app.lobehub.com/f/file-visitor-pdf');
    mocks.parseFile.mockResolvedValue({ content: 'Visitor report' });

    const result = await resolveAttachmentsByFileIds({
      db: {} as LobeChatDatabase,
      fileAccessScope,
      fileIds: ['file-visitor-pdf'],
      userId: 'creator-1',
    });

    expect(mocks.parseFile).toHaveBeenCalledWith('file-visitor-pdf', fileAccessScope);
    expect(result.fileList).toEqual([
      expect.objectContaining({ content: 'Visitor report', id: 'file-visitor-pdf' }),
    ]);
  });

  it('reports the original size of text that was cut at parse time', async () => {
    mocks.findByIds.mockResolvedValue([
      { fileType: 'text/csv', id: 'file-big', name: 'big.csv', size: 42, url: 'files/big.csv' },
    ]);
    mocks.getFileAccessUrl.mockResolvedValue('https://app.lobehub.com/f/file-big');
    mocks.parseFile.mockResolvedValue({
      content: 'head',
      metadata: { originalCharCount: 9_000_000, truncated: true },
    });

    const result = await resolveAttachmentsByFileIds({
      db: {} as LobeChatDatabase,
      fileIds: ['file-big'],
      userId: 'user-1',
    });

    expect(result.fileList).toEqual([
      expect.objectContaining({ content: 'head', id: 'file-big', originalCharCount: 9_000_000 }),
    ]);
  });

  // Regression: the turn's own attachments were signed here, while every later step reloads
  // them through the file access URL. The first and second LLM calls then rendered different
  // `url=` attributes in `<files_info>`, breaking the provider prompt cache at that message.
  it('resolves attachments to the same file access URL the runtime reloads them with', async () => {
    mocks.findByIds.mockResolvedValue([
      { fileType: 'image/png', id: 'file-image', name: 'chart.png', size: 42, url: 'files/c.png' },
      { fileType: 'text/plain', id: 'file-doc', name: 'notes.txt', size: 42, url: 'files/n.txt' },
    ]);
    mocks.getFullFileUrl.mockResolvedValue(
      'https://storage.example.com/files/c.png?X-Amz-Signature=rotating',
    );
    mocks.getFileAccessUrl.mockImplementation(
      async (file: { id: string }) => `https://app.lobehub.com/f/${file.id}`,
    );
    mocks.parseFile.mockResolvedValue({ content: 'notes' });

    const result = await resolveAttachmentsByFileIds({
      db: {} as LobeChatDatabase,
      fileIds: ['file-image', 'file-doc'],
      userId: 'user-1',
    });

    expect(result.imageList.map((image) => image.url)).toEqual([
      'https://app.lobehub.com/f/file-image',
    ]);
    expect(result.fileList.map((file) => file.url)).toEqual(['https://app.lobehub.com/f/file-doc']);
  });
});
