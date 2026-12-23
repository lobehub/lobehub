import { TRPCError } from '@trpc/server';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getServerDB } from '@/database/core/db-adaptor';
import { withLockedTurn } from '@/server/services/agentLoop/transaction';

import { deviceToolCompletion } from './agent/handlers/deviceToolCompletion';
import { resolveOperationOwner } from './agent/handlers/resolveOperationOwner';
import agentLoopApi, { deviceReceiptAuth } from './agentLoopApi';

vi.mock('@/envs/gateway', () => ({
  gatewayEnv: {
    get DEVICE_GATEWAY_SERVICE_TOKEN() {
      return process.env.DEVICE_GATEWAY_SERVICE_TOKEN;
    },
  },
}));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(async () => ({})) }));
vi.mock('@/server/services/aiAgent', () => ({ AiAgentService: class {} }));
vi.mock('@/libs/trpc/lambda/context', () => ({ createLambdaContext: vi.fn() }));
vi.mock('@/server/services/agentLoop/api', () => ({ loopHttpApi: {}, ticket: {} }));
vi.mock('@/server/services/agentLoop/transaction', () => ({ withLockedTurn: vi.fn() }));
vi.mock('./agent/handlers/resolveOperationOwner', () => ({ resolveOperationOwner: vi.fn() }));

const go = 'g'.repeat(32);
const legacy = 'l'.repeat(32);
const receipt = {
  actionId: 'action',
  deviceId: 'device',
  dispatchId: 'dispatch',
  engine: 'go-v1',
  operationId: 'op_go_local',
  result: { success: true },
  toolCallId: 'call',
  userId: 'owner',
};
const app = new Hono();
app.post('/device-tool-completion', deviceReceiptAuth(), deviceToolCompletion);

const post = (token?: string, overrides: Partial<typeof receipt> = {}) =>
  app.request('/device-tool-completion', {
    body: JSON.stringify({ ...receipt, ...overrides }),
    headers: {
      ...(token && { authorization: 'Bearer ' + token }),
      'content-type': 'application/json',
    },
    method: 'POST',
  });

describe('device completion credentials on the shared callback', () => {
  beforeEach(() => {
    for (const [key, value] of Object.entries({
      APP_URL: 'http://localhost:3010',
      DEVICE_GATEWAY_SERVICE_TOKEN: legacy,
      LOOP_DEPLOYMENT_ID: 'local',
      LOOP_DEVICE_RECEIPT_TOKEN: go,
      LOOP_ENABLED_AGENTS: 'test',
      LOOP_ENABLED_USERS: 'owner',
      LOOP_GATEWAY_JWT_SECRET: 'j'.repeat(32),
      LOOP_GATEWAY_URL: 'http://localhost:8001/',
      LOOP_SERVICE_TOKEN: 's'.repeat(32),
      LOOP_WORKER_URL: 'http://localhost:8002/',
    }))
      vi.stubEnv(key, value);
    vi.mocked(withLockedTurn).mockRejectedValue(new TRPCError({ code: 'NOT_FOUND' }));
  });

  it.each([
    ['GET', '/views/op_go_local'],
    ['POST', '/turns/op_go_local/commands'],
    ['POST', '/turns/op_go_local/steer'],
    ['POST', '/tickets/agent'],
  ])('does not expose ordinary tRPC operations over %s %s', async (method, path) => {
    const result = await agentLoopApi.request(path, {
      method,
      ...(method === 'POST' && { headers: { 'content-type': 'application/json' }, body: '{}' }),
    });
    expect(result.status).toBe(404);
    expect(getServerDB).not.toHaveBeenCalled();
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    [undefined, {}, 401],
    ['s'.repeat(32), {}, 401],
    [legacy, {}, 400],
    [legacy, { engine: undefined }, 400],
    [go, { engine: 'legacy', operationId: 'op_old' }, 400],
    [go, { operationId: 'op_old' }, 400],
  ] as const)(
    'rejects invalid credentials or a mismatched operation before database access (#%#)',
    async (token, changes, status) => {
      expect((await post(token, changes)).status).toBe(status);
      expect(getServerDB).not.toHaveBeenCalled();
    },
  );

  it('checks the legacy secret even when Go is disabled', async () => {
    vi.stubEnv('LOOP_DEPLOYMENT_ID', undefined);
    expect((await post(go)).status).toBe(401);
    vi.stubEnv('DEVICE_GATEWAY_SERVICE_TOKEN', undefined);
    expect((await post(legacy)).status).toBe(503);
    expect(getServerDB).not.toHaveBeenCalled();
  });

  it('accepts only a Go receipt when legacy callbacks are disabled', async () => {
    vi.stubEnv('DEVICE_GATEWAY_SERVICE_TOKEN', undefined);
    expect((await post(go)).status).toBe(404);
    expect(withLockedTurn).toHaveBeenCalledExactlyOnceWith(
      {},
      expect.objectContaining({ LOOP_DEPLOYMENT_ID: 'local' }),
      receipt.operationId,
      expect.any(Function),
    );
    expect(resolveOperationOwner).not.toHaveBeenCalled();
  });

  it('routes old callbacks without an engine only through legacy ownership checks', async () => {
    expect((await post(legacy, { engine: undefined, operationId: 'op_old' })).status).toBe(404);
    expect(resolveOperationOwner).toHaveBeenCalledExactlyOnceWith({}, 'op_old');
    expect(withLockedTurn).not.toHaveBeenCalled();
  });
});
