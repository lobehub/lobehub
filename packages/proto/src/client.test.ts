import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Code, ConnectError } from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { afterEach, describe, expect, it } from 'vitest';

import { createGoClient } from './client';
import { HelloService } from './gen/lobehub/hello/v1alpha1/hello_pb';

describe('createGoClient', () => {
  let server: Server | undefined;

  const listen = async (
    sayHello: (name: string, authorization: string | null) => Promise<string>,
  ) => {
    server = createServer(
      connectNodeAdapter({
        routes: (router) =>
          router.service(HelloService, {
            sayHello: async ({ name }, { requestHeader }) => ({
              message: await sayHello(name, requestHeader.get('authorization')),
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
    const baseUrl = await listen(async (name, authorization) => `${name} ${authorization}`);
    const client = createGoClient(HelloService, { baseUrl, token: 'secret' });

    await expect(client.sayHello({ name: 'a' })).resolves.toMatchObject({
      message: 'a Bearer secret',
    });
  });

  it('refuses a credential that no header can carry without repeating it', () => {
    const create = () =>
      createGoClient(HelloService, { baseUrl: 'http://127.0.0.1', token: 'first\nsecond' });

    expect(create).toThrow('visible ASCII');
    expect(create).not.toThrow(/first|second/);
  });

  it('gives up on a service that does not answer', async () => {
    const baseUrl = await listen(() => new Promise(() => {}));
    const client = createGoClient(HelloService, { baseUrl, timeoutMs: 50, token: 'secret' });

    const error = await client.sayHello({ name: 'a' }).catch(ConnectError.from);
    expect(error).toMatchObject({ code: Code.DeadlineExceeded });
  });
});
