// @vitest-environment node
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { S3Client } from '@aws-sdk/client-s3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRequestHandler } from './client';
import { S3 } from './index';

vi.mock('@/envs/file', () => ({
  fileEnv: { S3_PREVIEW_URL_EXPIRE_IN: 7200 },
}));

/**
 * The real SDK against a local HTTP server, so the assertions count the TCP
 * connections storage would see.
 */
describe('S3 connections', () => {
  let connections: number;
  let endpoint: string;
  /** Makes the server drop the connection of the first request for each path. */
  let dropFirstRequest: boolean;
  let respond: RequestListener;
  let server: Server;

  beforeEach(async () => {
    connections = 0;
    dropFirstRequest = false;
    respond = (_, response) => {
      response.writeHead(200, { 'content-length': '5' });
      response.end('hello');
    };
    const seen = new Set<string | undefined>();
    server = createServer((request, response) => {
      if (dropFirstRequest && !seen.has(request.url)) {
        seen.add(request.url);
        request.socket.destroy();
        return;
      }
      respond(request, response);
    });
    server.on('connection', () => {
      connections += 1;
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const createS3 = () =>
    new S3('key', 'secret', endpoint, { bucket: 'bucket', forcePathStyle: true });

  const countOpenConnections = () =>
    new Promise<number>((resolve, reject) => {
      server.getConnections((error, count) => (error ? reject(error) : resolve(count)));
    });

  it('reuses one connection when every read builds its own instance', async () => {
    for (let index = 0; index < 20; index += 1) {
      await expect(createS3().getFileContent(`files/${index}.md`)).resolves.toBe('hello');
    }

    expect(connections).toBe(1);
  });

  it('opens no more connections than reads running at once', async () => {
    for (let round = 0; round < 4; round += 1) {
      await Promise.all(
        Array.from({ length: 5 }, (_, index) => createS3().getFileContent(`files/${index}.md`)),
      );
    }

    expect(connections).toBeLessThanOrEqual(5);
  });

  it('closes the connection of an object refused for its size', async () => {
    await expect(createS3().getFileByteArray('files/large.bin', { maxBytes: 1 })).rejects.toThrow(
      'more than the 1-byte limit',
    );

    expect(connections).toBe(1);
    await vi.waitFor(async () => expect(await countOpenConnections()).toBe(0));
  });

  it('keeps the retries of one caller from using up those of another', async () => {
    dropFirstRequest = true;

    // Under 128, the most connections macOS lets wait to be accepted. More than
    // that and it resets some, which costs those reads another retry.
    const results = await Promise.allSettled(
      Array.from({ length: 100 }, (_, index) => createS3().getFileContent(`files/${index}.md`)),
    );

    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(0);
  });

  describe('stalled requests', () => {
    const STALL_LIMIT_MS = 300;

    const createS3WithShortLimit = () => {
      const s3 = createS3();
      const { config } = (s3 as unknown as { client: S3Client }).client;
      config.requestHandler = createRequestHandler(STALL_LIMIT_MS);
      return s3;
    };

    it('drops a request that gets no answer, so its place in the pool is freed', async () => {
      const answer = respond;
      let requests = 0;
      respond = (request, response) => {
        requests += 1;
        if (requests > 1) answer(request, response);
      };

      await expect(createS3WithShortLimit().getFileContent('files/a.md')).resolves.toBe('hello');
      expect(requests).toBe(2);
    });

    it('leaves a large upload alone, which has its own connection', async () => {
      let requests = 0;
      respond = (request, response) => {
        requests += 1;
        request.resume();
        request.on('end', () => setTimeout(() => response.end(), STALL_LIMIT_MS * 4));
      };

      await createS3WithShortLimit().uploadBuffer('files/a.bin', Buffer.alloc(3 * 1024 * 1024));
      expect(requests).toBe(1);
    });
  });
});
