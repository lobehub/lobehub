// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FileModel } from '@/database/models/file';
import type { FileItem } from '@/database/schemas';
import { getServerDB } from '@/database/server';

import { GET } from './route';

/**
 * The redirect target of `/f/:id` resolved by the real S3 file implementation
 * and SDK presigner, for Cloudflare R2 served through a custom domain (#15503).
 */
const R2_ENDPOINT = 'https://0b33a03b5c993fd2f453379dc36558e5.r2.cloudflarestorage.com';
const R2_BUCKET_HOST = 'https://lobe.0b33a03b5c993fd2f453379dc36558e5.r2.cloudflarestorage.com';
const CUSTOM_DOMAIN = 'https://files.example.com';
const KEY = 'files/494311/5d4fe402-080a-4885-bf54-eed290e1a21e.png';

const config = {
  S3_ACCESS_KEY_ID: 'test-access-key',
  S3_BUCKET: 'lobe',
  S3_ENABLE_PATH_STYLE: false,
  S3_ENDPOINT: R2_ENDPOINT,
  S3_PREVIEW_URL_EXPIRE_IN: 7200,
  S3_PUBLIC_DOMAIN: CUSTOM_DOMAIN as string | undefined,
  S3_SECRET_ACCESS_KEY: 'test-secret-key',
  S3_SET_ACL: true,
};

vi.mock('@/envs/file', () => ({
  get fileEnv() {
    return config;
  },
}));

vi.mock('@/envs/redis', () => ({
  getRedisConfig: () => ({ enabled: false, prefix: 'lobechat', tls: false, url: '' }),
}));

vi.mock('@/server/modules/Redis', () => ({
  initializeRedis: vi.fn(),
  isRedisEnabled: () => false,
}));

vi.mock('@/database/models/file', () => ({
  FileModel: { getFileById: vi.fn() },
}));

vi.mock('@/database/server', () => ({
  getServerDB: vi.fn(),
}));

// FileService only forwards these calls to its S3 implementation; binding the
// route to the implementation keeps the real URL logic without FileService's
// unrelated dependencies.
vi.mock('@/server/services/file', async () => {
  const { S3StaticFileImpl } = await import('@/server/services/file/impls/s3');
  return {
    FileService: function (db: LobeChatDatabase) {
      return new S3StaticFileImpl(db);
    },
  };
});

const requestFile = (query = '') =>
  GET(new Request(`https://lobehub.example.com/f/file-id${query}`), {
    params: Promise.resolve({ id: 'file-id' }),
  });

describe('file proxy storage URL on R2 with a custom domain', () => {
  beforeEach(() => {
    config.S3_PUBLIC_DOMAIN = CUSTOM_DOMAIN;
    config.S3_SET_ACL = true;

    vi.mocked(getServerDB).mockResolvedValue({} as LobeChatDatabase);
    vi.mocked(FileModel.getFileById).mockResolvedValue({
      id: 'file-id',
      name: 'image.png',
      url: KEY,
      userId: 'owner-user-id',
    } as FileItem);
  });

  it('redirects previews to the public domain when the bucket is public', async () => {
    const response = await requestFile();

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${CUSTOM_DOMAIN}/${KEY}`);
  });

  it('keeps a presigned R2 URL when the bucket is not declared public', async () => {
    config.S3_SET_ACL = false;

    const location = (await requestFile()).headers.get('location')!;

    expect(location.startsWith(`${R2_BUCKET_HOST}/${KEY}?`)).toBe(true);
    expect(new URL(location).searchParams.get('X-Amz-Signature')).toBeTruthy();
  });

  it('keeps a presigned attachment URL for downloads', async () => {
    const location = (await requestFile('?download=1')).headers.get('location')!;

    expect(location.startsWith(`${R2_BUCKET_HOST}/${KEY}?`)).toBe(true);
    expect(new URL(location).searchParams.get('response-content-disposition')).toBe(
      "attachment; filename*=UTF-8''image.png",
    );
  });
});
