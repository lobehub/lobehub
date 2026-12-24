import { Code, ConnectError } from '@connectrpc/connect';
import { expect, it } from 'vitest';

import { createGoClient } from '../src/client';
import { HelloService } from '../src/gen/lobehub/hello/v1/hello_pb';

const { GO_SERVICE_TOKEN: token = '', GO_SERVICE_URL: baseUrl = '' } = process.env;

it('calls the Go service', async () => {
  const client = createGoClient(HelloService, { baseUrl, token });

  await expect(client.sayHello({ name: 'TypeScript' })).resolves.toMatchObject({
    caller: 'lobehub-server',
    enabledClientCount: 2n,
    message: 'Hello, TypeScript!',
  });
});

it('is refused with another credential', async () => {
  const client = createGoClient(HelloService, { baseUrl, token: 'x'.repeat(32) });

  const error = await client.sayHello({ name: 'TypeScript' }).catch(ConnectError.from);
  expect(error).toMatchObject({ code: Code.Unauthenticated });
});
