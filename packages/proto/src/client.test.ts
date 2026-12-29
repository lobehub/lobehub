import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import { Code, ConnectError } from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createGoClient } from './client';
import { HostService } from './oidc';
import { type InternalTls, openInternalTls } from './tls';
import { createTestCa, createTlsDir, writeTls } from './tls.testHelper';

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
    vi.restoreAllMocks();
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

  describe('with a certificate', () => {
    const opened: InternalTls[] = [];
    afterEach(() => {
      for (const it of opened.splice(0)) it.close();
    });
    const seen: { authorization: string | null; caller?: string }[] = [];

    const setUp = async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const ca = await createTestCa();
      const dir = createTlsDir(await ca.production('lobehub'), ca);
      const mine = openInternalTls(dir);
      const theirs = openInternalTls(createTlsDir(await ca.production('oidc'), ca));
      opened.push(mine, theirs);

      let socket: Socket;
      const answer = connectNodeAdapter({
        routes: (router) =>
          router.service(HostService, {
            resolveAccount: (_, { requestHeader }) => {
              seen.push({
                authorization: requestHeader.get('authorization'),
                caller: theirs.callerOf(socket),
              });
              return { active: true };
            },
          }),
      });
      server = theirs.createServer((request, response) => {
        socket = request.socket;
        answer(request, response);
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      seen.length = 0;
      const { port } = server.address() as AddressInfo;
      return { baseUrl: `https://localhost:${port}`, ca, dir, mine, port };
    };

    it('shows it instead of the token, and a renewed one from the next call on', async () => {
      const { baseUrl, ca, dir, mine } = await setUp();
      const client = createGoClient(HostService, { baseUrl, tls: mine, token: 'secret' });

      await client.resolveAccount({ accountId: 'a' });
      writeTls(dir, await ca.production('market'), ca);
      expect(mine.reload()).toBe(true);
      await client.resolveAccount({ accountId: 'a' });

      expect(seen).toEqual([
        { authorization: null, caller: 'lobehub' },
        { authorization: null, caller: 'market' },
      ]);
    });

    it('does not try the token when the certificate is refused', async () => {
      const { baseUrl } = await setUp();
      const stranger = await createTestCa();
      const tls = openInternalTls(createTlsDir(await stranger.production('lobehub'), stranger));
      opened.push(tls);

      await expect(
        createGoClient(HostService, { baseUrl, tls, token: 'secret' }).resolveAccount({}),
      ).rejects.toThrow();
      expect(seen).toEqual([]);
    });

    it('still sends the token to an address with http', async () => {
      const { mine } = await setUp();
      server!.close();
      const baseUrl = await listen(async (authorization) => String(authorization));

      await expect(
        createGoClient(HostService, { baseUrl, tls: mine, token: 'secret' }).resolveAccount({}),
      ).resolves.toMatchObject({ name: 'Bearer secret' });
    });
  });
});
