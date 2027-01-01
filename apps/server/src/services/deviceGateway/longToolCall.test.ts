// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DeviceGateway } from '.';
import { mockEnv, resetGatewayMocks } from './testUtils';

vi.mock('@/server/services/redis/client', () =>
  import('./testUtils').then((m) => ({ getRedisServiceClient: m.getRedisServiceClient })),
);
vi.mock('@/envs/gateway', () => import('./testUtils').then((m) => ({ gatewayEnv: m.mockEnv })));

const env = mockEnv as Record<string, string | undefined>;
/** Longer than the limits below, whose clock in undici is about a second off. */
const SILENCE_MS = 2500;

describe('a command that is silent for longer than a connection may be', () => {
  const original = getGlobalDispatcher();
  const impatient = new Agent({ bodyTimeout: 200, headersTimeout: 200 });
  let server: Server;
  let url: string;

  beforeAll(async () => {
    setGlobalDispatcher(impatient);
    server = createServer((_, response) => {
      setTimeout(
        () => response.end(JSON.stringify({ content: 'done', success: true })),
        SILENCE_MS,
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    resetGatewayMocks();
    env.EVAL_LOCAL_SYSTEM_URL = undefined;
  });

  afterAll(async () => {
    setGlobalDispatcher(original);
    await impatient.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const runCommand = () =>
    new DeviceGateway().executeToolCall(
      { deviceId: 'device', userId: 'user' },
      { apiName: 'runCommand', arguments: '{"command":"make"}', identifier: 'lobe-local-system' },
      600_000,
    );

  it('is waited for through the device gateway', async () => {
    env.DEVICE_GATEWAY_URL = url;
    env.DEVICE_GATEWAY_SERVICE_TOKEN = 'token';
    expect(await runCommand()).toMatchObject({ content: 'done', success: true });
  });

  it('is waited for in an evaluation', async () => {
    env.EVAL_LOCAL_SYSTEM_URL = url;
    expect(await runCommand()).toMatchObject({ content: 'done', success: true });
  });
});
