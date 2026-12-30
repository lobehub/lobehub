// @vitest-environment node
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';

import { expect, it } from 'vitest';

import { serveStorage } from './storage';

it('keeps what was put there', async () => {
  const server = serveStorage(0);
  await once(server, 'listening');
  const file = `http://127.0.0.1:${(server.address() as AddressInfo).port}/eval/a%20b.md`;
  try {
    expect((await fetch(file)).status).toBe(404);

    const headers = { 'Content-Type': 'text/markdown' };
    const put = await fetch(`${file}?X-Amz-Signature=x`, { body: '# A', headers, method: 'PUT' });
    const head = await fetch(file, { method: 'HEAD' });
    expect(head.headers.get('content-length')).toBe('3');
    expect(head.headers.get('etag')).toBe(put.headers.get('etag'));

    const got = await fetch(file);
    expect(got.headers.get('content-type')).toBe('text/markdown');
    expect(await got.text()).toBe('# A');

    await fetch(file, { method: 'DELETE' });
    expect((await fetch(file)).status).toBe(404);
  } finally {
    server.close();
  }
});
