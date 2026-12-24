import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileModel } from '@/database/models/file';
import type { LobeChatDatabase } from '@/database/type';

const getFullFileUrl = vi.hoisted(() => vi.fn());

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { getFullFileUrl };
  }),
}));

const { createEvidenceFileResolver } = await import('../evidenceFiles');

const HASH = 'a'.repeat(64);

describe('createEvidenceFileResolver', () => {
  beforeEach(() => {
    getFullFileUrl.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exposes the stored fileHash alongside display metadata', async () => {
    vi.spyOn(FileModel, 'getFileById').mockResolvedValue({
      fileHash: HASH,
      metadata: { height: 720, width: 1280 },
      name: 'after.png',
      url: 'files/2026-12-24/after.png',
    } as unknown as Awaited<ReturnType<typeof FileModel.getFileById>>);
    getFullFileUrl.mockResolvedValue('https://cdn.test/files/2026-12-24/after.png');

    const resolve = createEvidenceFileResolver({} as LobeChatDatabase, 'user-1');

    expect(await resolve('file-1')).toEqual({
      fileHash: HASH,
      fileHeight: 720,
      fileName: 'after.png',
      fileUrl: 'https://cdn.test/files/2026-12-24/after.png',
      fileWidth: 1280,
    });
  });

  it('returns fileHash: null when fileId is null, missing, or unhashed', async () => {
    const getFileById = vi.spyOn(FileModel, 'getFileById');
    const resolve = createEvidenceFileResolver({} as LobeChatDatabase, 'user-1');

    expect(await resolve(null)).toEqual({
      fileHash: null,
      fileHeight: null,
      fileName: null,
      fileUrl: null,
      fileWidth: null,
    });
    expect(getFileById).not.toHaveBeenCalled();

    getFileById.mockResolvedValueOnce(undefined);
    expect(await resolve('missing')).toMatchObject({ fileHash: null, fileUrl: null });

    getFileById.mockResolvedValueOnce({
      fileHash: null,
      metadata: null,
      name: 'legacy.png',
      url: null,
    } as unknown as Awaited<ReturnType<typeof FileModel.getFileById>>);
    expect(await resolve('legacy')).toEqual({
      fileHash: null,
      fileHeight: null,
      fileName: 'legacy.png',
      fileUrl: null,
      fileWidth: null,
    });
  });
});
