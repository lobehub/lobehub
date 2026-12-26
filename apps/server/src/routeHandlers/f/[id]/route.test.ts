// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FileModel } from '@/database/models/file';
import type { FileItem } from '@/database/schemas';
import { getServerDB } from '@/database/server';
import { FileService } from '@/server/services/file';

import { GET } from './route';

const { context, membership } = vi.hoisted(() => ({ context: vi.fn(), membership: vi.fn() }));
vi.mock('@/libs/trpc/lambda/context', () => ({ createLambdaContext: context }));
vi.mock('@/database/models/workspace', () => ({ hasActiveWorkspaceMembership: membership }));

const fileServiceMocks = vi.hoisted(() => {
  const instance = {
    createCachedPreSignedUrlForPreview: vi.fn(),
    createDownloadUrl: vi.fn(),
    getFullFileUrl: vi.fn(),
  };

  return {
    FileService: vi.fn(function () {
      return instance;
    }),
    instance,
  };
});

vi.mock('@/database/models/file', () => ({
  FileModel: {
    getFileForProxy: vi.fn(),
  },
}));

vi.mock('@/database/server', () => ({
  getServerDB: vi.fn(),
}));

vi.mock('@/server/services/file', () => ({
  FileService: fileServiceMocks.FileService,
}));

describe('file proxy route', () => {
  const db = {} as LobeChatDatabase;

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(getServerDB).mockResolvedValue(db);
    vi.mocked(FileModel.getFileForProxy).mockResolvedValue({
      id: 'file-id',
      name: 'image.png',
      url: 'files/user-id/image.png',
      userId: 'owner-user-id',
      visitorFileId: null,
    } as FileItem & { visitorFileId: null });
    fileServiceMocks.instance.createCachedPreSignedUrlForPreview.mockResolvedValue(
      'https://s3.example.com/presigned-preview-url',
    );
    fileServiceMocks.instance.createDownloadUrl.mockResolvedValue(
      'https://s3.example.com/presigned-download-url',
    );
  });

  it.each([
    ['visitor', 'ws', 'ws', true, 302],
    ['visitor', null, null, false, 302],
    ['other', 'ws', 'ws', true, 404],
    [null, 'ws', 'ws', true, 404],
    ['visitor', 'ws', null, true, 404],
    ['visitor', 'ws', 'other', true, 404],
    ['visitor', 'ws', 'ws', false, 404],
  ] as const)(
    'checks visitor file access: %s, space %s, link %s, member %s',
    async (userId, workspaceId, requested, active, status) => {
      vi.mocked(FileModel.getFileForProxy).mockResolvedValue({
        id: 'file-id',
        name: 'image.png',
        url: 'files/visitor/upload.png',
        userId: 'visitor',
        visitorFileId: 'file-id',
        workspaceId,
      } as FileItem & { visitorFileId: string });
      context.mockResolvedValue({ authSessionId: userId && 'session', userId });
      membership.mockResolvedValue(active);
      const url = new URL('https://app.lobehub.com/f/file-id?download=1');
      if (requested) url.searchParams.set('workspaceId', requested);
      const response = await GET(new Request(url), { params: Promise.resolve({ id: 'file-id' }) });
      expect(response.status).toBe(status);
      expect(fileServiceMocks.instance.createDownloadUrl).toHaveBeenCalledTimes(
        status === 302 ? 1 : 0,
      );
    },
  );

  it('should redirect to a cached presigned preview URL instead of a public full file URL', async () => {
    const response = await GET(new Request('https://lobehub.com/f/file-id'), {
      params: Promise.resolve({ id: 'file-id' }),
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://s3.example.com/presigned-preview-url');
    expect(FileModel.getFileForProxy).toHaveBeenCalledWith(db, 'file-id');
    expect(FileService).toHaveBeenCalledWith(db, 'owner-user-id');
    expect(fileServiceMocks.instance.createCachedPreSignedUrlForPreview).toHaveBeenCalledWith(
      'files/user-id/image.png',
    );
    expect(fileServiceMocks.instance.getFullFileUrl).not.toHaveBeenCalled();
  });

  it('should redirect download requests to a content-disposition attachment URL', async () => {
    const response = await GET(new Request('https://lobehub.com/f/file-id?download=1'), {
      params: Promise.resolve({ id: 'file-id' }),
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://s3.example.com/presigned-download-url');
    expect(fileServiceMocks.instance.createDownloadUrl).toHaveBeenCalledWith(
      'files/user-id/image.png',
      'image.png',
    );
    expect(fileServiceMocks.instance.createCachedPreSignedUrlForPreview).not.toHaveBeenCalled();
  });
});
