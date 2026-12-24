import { afterEach, describe, expect, it, vi } from 'vitest';

import { uploadFileBuffer } from './uploadLocalFile';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('uploadFileBuffer', () => {
  it('stores image dimensions in file metadata for stable evidence layout', async () => {
    const png = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
    png.writeUInt32BE(1600, 16);
    png.writeUInt32BE(900, 20);
    const createFile = vi.fn().mockResolvedValue({ id: 'file-1' });
    const client = {
      file: {
        checkFileHash: { mutate: vi.fn().mockResolvedValue({ isExist: true, url: 'files/x.png' }) },
        createFile: { mutate: createFile },
      },
    } as unknown as Parameters<typeof uploadFileBuffer>[0];

    await uploadFileBuffer(
      client,
      { buffer: png, fileName: 'evidence.png', fileType: 'image/png' },
      {},
    );

    expect(createFile).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ height: 900, width: 1600 }),
      }),
    );
  });

  it('releases a reservation when durable file creation fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    const abortS3Upload = vi.fn().mockResolvedValue({ success: true });
    const client = {
      file: {
        checkFileHash: { mutate: vi.fn().mockResolvedValue({ isExist: false }) },
        createFile: { mutate: vi.fn().mockRejectedValue(new Error('create failed')) },
      },
      upload: {
        abortS3Upload: { mutate: abortS3Upload },
        createS3PreSignedUrl: { mutate: vi.fn().mockResolvedValue('https://s3/presigned') },
      },
    } as unknown as Parameters<typeof uploadFileBuffer>[0];

    await expect(
      uploadFileBuffer(client, {
        buffer: Buffer.from('file'),
        fileName: 'file.txt',
        fileType: 'text/plain',
      }),
    ).rejects.toThrow('create failed');

    expect(abortS3Upload).toHaveBeenCalledWith({
      pathname: expect.stringMatching(/^files\//),
    });
  });

  it('puts the bytes of a buffer over shared memory, not its text', async () => {
    // What sharp's WebAssembly build returns: a view into its growable shared memory.
    const memory = new SharedArrayBuffer(64, { maxByteLength: 128 });
    const buffer = Buffer.from(memory, 8, 10).fill(0xff);
    const sent: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const body = await new Request(url, { body: init.body, method: 'PUT' }).arrayBuffer();
        sent.push(body.byteLength);
        return { ok: true };
      }),
    );
    const client = {
      file: {
        checkFileHash: { mutate: vi.fn().mockResolvedValue({ isExist: false }) },
        createFile: { mutate: vi.fn().mockResolvedValue({ id: 'file-1' }) },
      },
      upload: {
        createS3PreSignedUrl: { mutate: vi.fn().mockResolvedValue('https://s3/presigned') },
      },
    } as unknown as Parameters<typeof uploadFileBuffer>[0];

    await uploadFileBuffer(client, { buffer, fileName: 'a.jpg', fileType: 'image/jpeg' });

    expect(sent).toEqual([10]);
  });

  it('names the socket-level cause when the storage PUT fails at the network layer', async () => {
    const networkError = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(networkError));
    const abortS3Upload = vi.fn().mockResolvedValue({ success: true });
    const client = {
      file: { checkFileHash: { mutate: vi.fn().mockResolvedValue({ isExist: false }) } },
      upload: {
        abortS3Upload: { mutate: abortS3Upload },
        createS3PreSignedUrl: { mutate: vi.fn().mockResolvedValue('https://s3/presigned') },
      },
    } as unknown as Parameters<typeof uploadFileBuffer>[0];

    await expect(
      uploadFileBuffer(client, {
        buffer: Buffer.from('file'),
        fileName: 'shot.png',
        fileType: 'image/png',
      }),
    ).rejects.toThrow('Upload to storage failed: fetch failed (ECONNRESET)');
    expect(abortS3Upload).toHaveBeenCalled();
  });
});
