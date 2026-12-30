import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

import { STORAGE_PORT } from './env';

/**
 * File storage for one evaluation: the calls LobeHub makes to S3, path style, kept in memory.
 * Signatures are not looked at; only LobeHub in the same container reaches it.
 */
export const serveStorage = (port = STORAGE_PORT) => {
  const objects = new Map<string, { body: Buffer; type: string }>();

  return createServer(async (request, response) => {
    const { pathname } = new URL(request.url!, 'http://storage');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);

    switch (request.method) {
      case 'PUT': {
        const body = Buffer.concat(chunks);
        const type = request.headers['content-type'] ?? 'application/octet-stream';
        objects.set(pathname, { body, type });
        return response.writeHead(200, { ETag: etag(body) }).end();
      }
      case 'DELETE': {
        objects.delete(pathname);
        return response.writeHead(204).end();
      }
      case 'GET':
      case 'HEAD': {
        const found = objects.get(pathname);
        if (!found) return response.writeHead(404).end();
        response.writeHead(200, {
          'Content-Length': found.body.length,
          'Content-Type': found.type,
          'ETag': etag(found.body),
        });
        return response.end(request.method === 'GET' ? found.body : undefined);
      }
      default: {
        return response.writeHead(501).end();
      }
    }
  }).listen(port, '127.0.0.1');
};

const etag = (body: Buffer) => `"${createHash('md5').update(body).digest('hex')}"`;
