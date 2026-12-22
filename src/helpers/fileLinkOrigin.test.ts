// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getFileThumbnailUrl } from './fileLinkOrigin';

const serverConfig = vi.hoisted(() => ({ fileLinkOrigin: undefined as string | undefined }));
vi.mock('@/store/serverConfig', () => ({ getServerConfigStoreState: () => ({ serverConfig }) }));

const LARGE = 5_000_000;

describe('getFileThumbnailUrl', () => {
  beforeEach(() => {
    serverConfig.fileLinkOrigin = 'https://edge.example.com';
  });

  it('asks for the resized copy of a large file on the file host', () => {
    expect(getFileThumbnailUrl('https://edge.example.com/f/file_1', LARGE, 'image/png')).toBe(
      'https://edge.example.com/f/file_1?w=720',
    );
  });

  it('keeps the original for a small file', () => {
    expect(getFileThumbnailUrl('https://edge.example.com/f/file_1', 100_000, 'image/png')).toBe(
      'https://edge.example.com/f/file_1',
    );
  });

  it.each(['image/gif', 'image/svg+xml', 'image/avif', 'application/pdf', undefined])(
    'keeps the original for a type that is not resized: %s',
    (fileType) => {
      expect(getFileThumbnailUrl('https://edge.example.com/f/file_1', LARGE, fileType)).toBe(
        'https://edge.example.com/f/file_1',
      );
    },
  );

  it.each([
    'https://storage.example/image.png?X-Amz-Signature=abc',
    'https://other.example/f/file_1',
    'blob:https://edge.example.com/id',
    'data:image/png;base64,abc',
    '/f/file_1',
    '',
  ])('leaves a URL that is not a stored file link alone: %s', (url) => {
    expect(getFileThumbnailUrl(url, LARGE, 'image/png')).toBe(url);
  });
});
