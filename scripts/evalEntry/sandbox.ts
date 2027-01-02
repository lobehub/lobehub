import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

import { SANDBOX_PORT } from './env';

/**
 * Hand LobeHub's sandbox to whoever started this command. LobeHub calls Onlyboxes' API on a local
 * port; each request leaves as a line of JSON, `{ id, method, path, body }`, and its answer comes back
 * as `{ id, status, body }`. A harness runs the commands where its task lives, and no port of the host
 * has to be reachable from this container.
 *
 * To export a file the harness only reads it: it answers with the content in `result.blob`, base64, and
 * the upload is made here, where LobeHub's file storage can be reached.
 */
export const sandbox = (input: Readable, output: Writable, port = SANDBOX_PORT) => {
  const waiting = new Map<number, (answer: { body: unknown; status: number }) => void>();
  let last = 0;

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    last += 1;
    const id = last;
    const answer = await new Promise<{ body: unknown; status: number }>((resolve) => {
      waiting.set(id, resolve);
      const body = text ? JSON.parse(text) : undefined;
      output.write(`${JSON.stringify({ body, id, method: request.method, path: request.url })}\n`);
    });
    waiting.delete(id);
    await upload(text, answer.body);
    response.writeHead(answer.status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(answer.body));
  });

  createInterface({ input })
    .on('line', (line) => {
      const { id, ...answer } = JSON.parse(line);
      waiting.get(id)?.(answer);
    })
    .on('close', () => {
      server.close();
      server.closeAllConnections();
    });

  server.listen(port, '127.0.0.1', () => output.write('{"ready":true}\n'));
  return server;
};

const upload = async (request: string, body: any) => {
  if (typeof body?.result?.blob !== 'string') return;
  const { blob, ...result } = body.result;
  const { headers, signed_url: url } = JSON.parse(request).input;
  const response = await fetch(url, {
    body: Buffer.from(blob, 'base64'),
    headers: { 'Content-Type': result.mime_type, ...headers },
    method: 'PUT',
  }).catch((error: Error) => error);
  body.result = result;
  if (response instanceof Error || !response.ok) {
    const message = response instanceof Error ? response.message : `HTTP ${response.status}`;
    body.status = 'failed';
    body.error = { code: 'execution_failed', message: `The file could not be stored: ${message}` };
  }
};
