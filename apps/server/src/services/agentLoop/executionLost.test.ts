// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { bindRuntime, readHead } from './execution';

let server: Server;
const unhandled = vi.fn();

beforeEach(async () => {
  unhandled.mockReset();
  process.on('unhandledRejection', unhandled);
  // A worker that dies with both requests open. The first one fails earlier.
  server = createServer((request) => {
    setTimeout(() => request.socket.destroy(), request.url!.endsWith('/Read') ? 60 : 5);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  process.off('unhandledRejection', unhandled);
  await new Promise((resolve) => server.close(resolve));
});

it('reports a worker that dies during a read without an unhandled rejection', async () => {
  const db = {} as LobeChatDatabase;
  const { dispatch } = bindRuntime(db, {
    LOOP_DEPLOYMENT_ID: 'test',
    LOOP_SERVICE_TOKEN: 'token',
    LOOP_WORKER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  } as LoopDeployment);
  const bound = dispatch.inspect({ turnId: 'op_1' }).then(() => {});

  await expect(readHead(db, 'op_1', true, bound)).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(unhandled).not.toHaveBeenCalled();
});
