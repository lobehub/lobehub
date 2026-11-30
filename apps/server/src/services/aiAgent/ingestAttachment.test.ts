// @vitest-environment node
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ingestAttachment } from './ingestAttachment';

const businessFileUploadCheck = vi.hoisted(() => vi.fn());

vi.mock('@/business/server/lambda-routers/file', () => ({
  businessFileTransferStorageCheck: vi.fn(),
  businessFileUploadCheck,
}));

const createFileService = () =>
  ({
    getFileAccessUrl: vi.fn().mockResolvedValue('https://cdn.test/a.pdf'),
    uploadFromBuffer: vi.fn().mockResolvedValue({ fileId: 'file-1', key: 'files/key' }),
  }) as any;

const source = () => ({
  buffer: Buffer.alloc(2048),
  mimeType: 'application/pdf',
  name: 'report.pdf',
  size: 4096,
});

describe('ingestAttachment storage quota', () => {
  beforeEach(() => {
    businessFileUploadCheck.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  it('blocks a private download before writing storage and accepts an explicitly allowed source', async () => {
    let requests = 0;
    const server = createServer((_, res) => {
      requests++;
      res.writeHead(200, { 'content-type': 'application/pdf' }).end('fixture');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const remote = {
        url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
        name: 'fixture.pdf',
      };
      const fileService = createFileService();
      vi.stubEnv('SSRF_ALLOW_IP_ADDRESS_LIST', undefined);
      await expect(ingestAttachment(remote, fileService, 'user-1')).rejects.toThrow('SSRF blocked');
      expect(requests).toBe(0);
      expect(fileService.uploadFromBuffer).not.toHaveBeenCalled();
      vi.stubEnv('SSRF_ALLOW_IP_ADDRESS_LIST', '127.0.0.1');
      await ingestAttachment(remote, fileService, 'user-1');
      expect(requests).toBe(1);
      expect(fileService.uploadFromBuffer).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 20000);

  it('charges the stored buffer length against the caller workspace', async () => {
    const fileService = createFileService();

    await ingestAttachment(source(), fileService, 'user-1', 'ws-1');

    expect(businessFileUploadCheck).toHaveBeenCalledWith(
      expect.objectContaining({
        actualSize: 2048,
        inputSize: 4096,
        userId: 'user-1',
        workspaceId: 'ws-1',
      }),
    );
    expect(fileService.uploadFromBuffer).toHaveBeenCalled();
  });

  it('never writes to storage when the quota check rejects', async () => {
    const fileService = createFileService();
    businessFileUploadCheck.mockRejectedValue(
      Object.assign(new Error('File storage is beyond the plan limit'), { code: 'FORBIDDEN' }),
    );

    await expect(ingestAttachment(source(), fileService, 'user-1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(fileService.uploadFromBuffer).not.toHaveBeenCalled();
  });
});
