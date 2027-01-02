// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createArtboardToolService } from '../toolService';

const mocks = vi.hoisted(() => ({ quota: vi.fn(), readFile: vi.fn(), upload: vi.fn() }));

vi.mock('../index', async () => ({
  ArtboardService: class {
    readFile = mocks.readFile;
  },
  ArtboardServiceError: (await import('../errors')).ArtboardServiceError,
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    uploadFromBuffer = mocks.upload;
  },
}));
vi.mock('@/business/server/lambda-routers/file', () => ({ businessFileUploadCheck: mocks.quota }));

const bytes = new Uint8Array([1, 2, 3]);
const image = { bytes, contentType: 'image/webp', path: 'img/sheet.webp' };
const read = (path: string) =>
  createArtboardToolService({} as never, { userId: 'user_1', workspaceId: 'ws_1' }).readFile({
    id: 'art_1',
    path,
  });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.upload.mockResolvedValue({ fileId: 'file_1', url: 'https://app.test/f/file_1' });
});

describe('readFile of the artboard tool', () => {
  it('stores a copy of an image the model and other tools can open', async () => {
    mocks.readFile.mockResolvedValue(image);

    expect(await read('img/sheet.webp')).toEqual({
      content: null,
      contentType: 'image/webp',
      image: { fileId: 'file_1', mediaType: 'image/webp', url: 'https://app.test/f/file_1' },
      ok: true,
      path: 'img/sheet.webp',
      size: 3,
    });
    expect(mocks.quota).toHaveBeenCalled();
    expect(mocks.upload).toHaveBeenCalledWith(
      Buffer.from(bytes),
      'image/webp',
      expect.stringMatching(/^files\/user_1\/[^/]+\/sheet\.webp$/),
      expect.any(Function),
      { ref: { type: 'message' }, source: FileSource.ToolResult, visibility: 'private' },
    );
  });

  it('still answers when the image cannot be stored', async () => {
    mocks.readFile.mockResolvedValue(image);
    mocks.quota.mockRejectedValue(new Error('storage is full'));

    expect(await read('img/sheet.webp')).toMatchObject({ image: undefined, ok: true, size: 3 });
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('stores nothing for text files, SVG included, or fonts', async () => {
    mocks.readFile.mockResolvedValueOnce({
      bytes,
      content: '<svg/>',
      contentType: 'image/svg+xml',
      path: 'img/a.svg',
    });
    expect(await read('img/a.svg')).toMatchObject({ content: '<svg/>', image: undefined });

    mocks.readFile.mockResolvedValueOnce({ bytes, contentType: 'font/woff2', path: 'a.woff2' });
    expect(await read('a.woff2')).toMatchObject({ content: null, image: undefined });
    expect(mocks.upload).not.toHaveBeenCalled();
  });
});
