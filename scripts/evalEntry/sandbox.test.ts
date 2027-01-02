// @vitest-environment node
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import { sandbox } from './sandbox';
import { serveStorage } from './storage';

let server: Server | undefined;
afterEach(() => server?.close());

const open = async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  server = sandbox(input, output, 0);
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  expect(await next()).toEqual({ ready: true });
  const { port } = server.address() as AddressInfo;
  const call = (path: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      body: body === undefined ? undefined : JSON.stringify(body),
      method: body === undefined ? 'GET' : 'POST',
    });
  const answer = (value: unknown) => input.write(`${JSON.stringify(value)}\n`);
  return { answer, call, input, next };
};

describe('sandbox', () => {
  it('passes a request on as a line and gives back its answer', async () => {
    const { answer, call, next } = await open();
    const response = call('/api/v1/commands/terminal', { command: 'echo "a\nb"' });

    const { id, ...request } = await next();
    expect(request).toEqual({
      body: { command: 'echo "a\nb"' },
      method: 'POST',
      path: '/api/v1/commands/terminal',
    });
    answer({ body: { stdout: 'a\nb\n' }, id, status: 200 });

    expect(await (await response).json()).toEqual({ stdout: 'a\nb\n' });
  });

  it('matches answers that come in another order', async () => {
    const { answer, call, next } = await open();
    const slow = call('/api/v1/tasks/slow');
    const first = await next();
    const fast = call('/api/v1/tasks/fast');
    const second = await next();

    answer({ body: { task: 'fast' }, id: second.id, status: 200 });
    answer({ body: { task: 'slow' }, id: first.id, status: 404 });

    expect(await (await fast).json()).toEqual({ task: 'fast' });
    const late = await slow;
    expect(late.status).toBe(404);
    expect(await late.json()).toEqual({ task: 'slow' });
  });

  it('drops waiting requests when the caller goes away', async () => {
    const { call, input, next } = await open();
    const response = call('/api/v1/tasks/x');
    await next();
    input.end();

    await expect(response).rejects.toThrow();
  });

  it('stores an exported file itself', async () => {
    const storage = serveStorage(0);
    await once(storage, 'listening');
    const url = `http://127.0.0.1:${(storage.address() as AddressInfo).port}/eval/note.md`;
    const { answer, call, next } = await open();
    try {
      const response = call('/api/v1/tasks', { input: { signed_url: url } });
      const { id } = await next();
      const blob = Buffer.from('# Note').toString('base64');
      const result = { mime_type: 'text/markdown', size_bytes: 6 };
      answer({ body: { result: { ...result, blob }, status: 'succeeded' }, id, status: 200 });

      expect(await (await response).json()).toEqual({ result, status: 'succeeded' });
      expect(await (await fetch(url)).text()).toBe('# Note');
    } finally {
      storage.close();
    }
  });

  it('preserves U+2028 and U+2029 separators in requests and answers without breaking JSONL framing', async () => {
    const { answer, call, next } = await open();
    const text = 'line\u2028sep\u2029end';
    const response = call('/api/v1/commands/terminal', { command: text });

    const { id, ...request } = await next();
    expect(request.body).toEqual({ command: text });
    answer({ body: { stdout: text }, id, status: 200 });

    expect(await (await response).json()).toEqual({ stdout: text });

    // Confirm the bridge stays alive for subsequent calls.
    const followUp = call('/api/v1/tasks/ok');
    const second = await next();
    answer({ body: { ok: true }, id: second.id, status: 200 });
    expect(await (await followUp).json()).toEqual({ ok: true });
  });
});
