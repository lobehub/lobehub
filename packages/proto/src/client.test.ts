import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Code, ConnectError } from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { afterEach, describe, expect, it } from 'vitest';

import { createGoClient } from './client';
import { HostService } from './oidc';

describe('createGoClient', () => {
  let server: Server | undefined;

  const listen = async (nameOf: (authorization: string | null) => Promise<string>) => {
    server = createServer(
      connectNodeAdapter({
        routes: (router) =>
          router.service(HostService, {
            resolveAccount: async (_, { requestHeader }) => ({
              name: await nameOf(requestHeader.get('authorization')),
            }),
          }),
      }),
    );
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  it('presents its credential with every call', async () => {
    const baseUrl = await listen(async (authorization) => String(authorization));
    const client = createGoClient(HostService, { baseUrl, token: 'secret' });

    await expect(client.resolveAccount({ accountId: 'a' })).resolves.toMatchObject({
      name: 'Bearer secret',
    });
  });

  it('refuses a credential that no header can carry without repeating it', () => {
    const create = () =>
      createGoClient(HostService, { baseUrl: 'http://127.0.0.1', token: 'first\nsecond' });

    expect(create).toThrow('visible ASCII');
    expect(create).not.toThrow(/first|second/);
  });

  it('gives up on a service that does not answer', async () => {
    const baseUrl = await listen(() => new Promise(() => {}));
    const client = createGoClient(HostService, { baseUrl, timeoutMs: 50, token: 'secret' });

    const error = await client.resolveAccount({ accountId: 'a' }).catch(ConnectError.from);
    expect(error).toMatchObject({ code: Code.DeadlineExceeded });
  });

  it('tells how each call went', async () => {
    const calls: [string, unknown][] = [];
    const baseUrl = await listen(async (authorization) => {
      if (authorization === 'Bearer refused') throw new ConnectError('no', Code.PermissionDenied);
      return 'a';
    });
    for (const token of ['secret', 'refused'])
      await createGoClient(HostService, {
        baseUrl,
        onCall: (method, ms, error) => {
          expect(ms).toBeGreaterThan(0);
          calls.push([method, error && ConnectError.from(error).code]);
        },
        token,
      })
        .resolveAccount({ accountId: 'a' })
        .catch(() => {});

    expect(calls).toEqual([
      ['ResolveAccount', undefined],
      ['ResolveAccount', Code.PermissionDenied],
    ]);
  });
});
