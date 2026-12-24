import { describe, expect, it, vi } from 'vitest';

import { HostService as LoopHostService } from './gen/lobehub/loop/v1/host_pb';
import { HostService, TokenService } from './oidc';
import { createRpcHandler, rpcService } from './server';

describe('createRpcHandler', () => {
  const resolveAccount = vi.fn(async () => ({ active: true }));
  const answer = createRpcHandler({
    credentials: [
      { name: 'oidc', token: 'secret' },
      { name: 'oidc', token: 'next-secret' },
      { name: 'other', token: 'other-secret' },
    ],
    services: [
      rpcService(HostService, { callers: ['oidc'], implementation: { resolveAccount } as never }),
      rpcService(TokenService, { callers: ['other'], implementation: {} as never }),
    ],
  });
  const call = (path: string, authorization?: string) =>
    answer(
      new Request(`http://main.test${path}`, {
        body: '{"accountId":"a"}',
        headers: { 'content-type': 'application/json', ...(authorization && { authorization }) },
        method: 'POST',
      }),
    );
  const path = '/lobehub.oidc.v1.HostService/ResolveAccount';

  it.each(['Bearer secret', 'Bearer next-secret'])('answers a caller with %s', async (token) => {
    const response = await call(path, token);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ active: true });
  });

  it.each([
    [undefined, 401],
    ['Bearer wrong', 401],
    ['secret', 401],
    ['Bearer ', 401],
    // It is known, but this service is not for it.
    ['Bearer other-secret', 403],
  ])('refuses %s without running anything', async (authorization, status) => {
    resolveAccount.mockClear();

    expect((await call(path, authorization)).status).toBe(status);
    expect(resolveAccount).not.toHaveBeenCalled();
  });

  it('does not know other paths', async () => {
    expect((await call('/other', 'Bearer secret')).status).toBe(404);
  });

  it('reads a message of 1 MiB, or as much as the service allows', async () => {
    const onTurnEvent = vi.fn(async () => ({}));
    const both = createRpcHandler({
      credentials: [{ name: 'caller', token: 'secret' }],
      services: [
        rpcService(HostService, {
          callers: ['caller'],
          implementation: { resolveAccount } as never,
        }),
        rpcService(LoopHostService, {
          callers: ['caller'],
          implementation: { onTurnEvent } as never,
          options: { readMaxBytes: 4 << 20 },
        }),
      ],
    });
    const send = (method: string, field: string, size: number) =>
      both(
        new Request(`http://main.test/${method}`, {
          body: JSON.stringify({ [field]: 'x'.repeat(size) }),
          headers: { 'authorization': 'Bearer secret', 'content-type': 'application/json' },
          method: 'POST',
        }),
      );
    const small = 'lobehub.oidc.v1.HostService/ResolveAccount';
    const large = 'lobehub.loop.v1.HostService/OnTurnEvent';

    expect((await send(small, 'accountId', 1000)).status).toBe(200);
    expect((await send(small, 'accountId', 1 << 20)).status).toBe(429);
    expect((await send(large, 'turnId', 1 << 20)).status).toBe(200);
    expect((await send(large, 'turnId', 4 << 20)).status).toBe(429);
  });
});
