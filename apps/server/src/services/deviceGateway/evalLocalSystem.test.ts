// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DeviceGateway } from '.';
import { EVAL_DEVICE_ID } from './evalLocalSystem';
import { mockEnv, resetGatewayMocks } from './testUtils';

vi.mock('@/server/services/redis/client', () =>
  import('./testUtils').then((m) => ({ getRedisServiceClient: m.getRedisServiceClient })),
);
vi.mock('@/envs/gateway', () => import('./testUtils').then((m) => ({ gatewayEnv: m.mockEnv })));

const env = mockEnv as Record<string, string | undefined>;
const calls: { body: any; path?: string }[] = [];
let server: Server;

beforeEach(async () => {
  resetGatewayMocks();
  calls.length = 0;
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({ body: JSON.parse(Buffer.concat(chunks).toString()), path: request.url });
    const answers: Record<string, unknown> = {
      '/rpc': { data: { root: '/app' }, success: true },
      '/system-info': { systemInfo: { workingDirectory: '/app' } },
      '/tool-call': { content: 'done', success: true },
    };
    response.end(JSON.stringify(answers[request.url!]));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  env.EVAL_LOCAL_SYSTEM_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  env.EVAL_LOCAL_SYSTEM_URL = undefined;
  server.close();
});

describe('EVAL_LOCAL_SYSTEM_URL', () => {
  it('is off by default', () => {
    env.EVAL_LOCAL_SYSTEM_URL = undefined;
    expect(new DeviceGateway().isConfigured).toBe(false);
  });

  it('offers the one machine of the evaluation without a gateway', async () => {
    const gateway = new DeviceGateway();
    expect(gateway.isConfigured).toBe(true);
    expect(await gateway.queryDeviceList('user')).toMatchObject([
      { deviceId: EVAL_DEVICE_ID, online: true, platform: 'linux' },
    ]);
    expect(await gateway.queryDeviceList('user', 'workspace')).toEqual([]);
    expect(await gateway.queryDeviceSystemInfo('user', EVAL_DEVICE_ID)).toEqual({
      workingDirectory: '/app',
    });
  });

  it('calls the tool directly, with its timeout', async () => {
    const result = await new DeviceGateway().executeToolCall(
      { deviceId: EVAL_DEVICE_ID, userId: 'user' },
      { apiName: 'runCommand', arguments: '{"command":"ls"}', identifier: 'lobe-local-system' },
      120_000,
    );
    expect(result).toMatchObject({ content: 'done', success: true });
    expect(calls).toEqual([
      {
        body: { apiName: 'runCommand', arguments: '{"command":"ls"}', timeout: 120_000 },
        path: '/tool-call',
      },
    ]);
  });
});
