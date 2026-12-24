import { describe, expect, it, vi } from 'vitest';

import { HostService } from './oidc';
import { createGoHost } from './server';

describe('createGoHost', () => {
  const resolveAccount = vi.fn(async () => ({ active: true }));
  const host = createGoHost({
    basePath: '/api/host',
    routes: (router) => router.service(HostService, { resolveAccount }),
    token: 'secret',
  });
  const call = (path: string, authorization?: string) =>
    host(
      new Request(`http://main.test${path}`, {
        body: '{"accountId":"a"}',
        headers: { 'content-type': 'application/json', ...(authorization && { authorization }) },
        method: 'POST',
      }),
    );
  const path = '/api/host/lobehub.oidc.v1.HostService/ResolveAccount';

  it('answers a caller with the credential', async () => {
    const response = await call(path, 'Bearer secret');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ active: true });
  });

  it.each([undefined, 'Bearer wrong', 'secret', 'Bearer '])(
    'refuses %s without running anything',
    async (authorization) => {
      resolveAccount.mockClear();

      expect((await call(path, authorization)).status).toBe(401);
      expect(resolveAccount).not.toHaveBeenCalled();
    },
  );

  it('does not know other paths', async () => {
    expect((await call('/api/host/other', 'Bearer secret')).status).toBe(404);
  });
});
