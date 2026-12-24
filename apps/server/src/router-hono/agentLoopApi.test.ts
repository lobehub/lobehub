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
const stored = vi.hoisted(() => ({ turns: [] as { metadata: unknown }[] }));
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(async () => ({
    select: () => ({ from: () => ({ where: async () => stored.turns }) }),
  })),
}));
const redeemForGateway = vi.fn();
vi.mock('@/server/services/agentLoop/toolSessions/device', async (original) => ({
  ...(await original<object>()),
  redeemForGateway: (...args: unknown[]) => redeemForGateway(...args),
}));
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

const post = (token?: string, overrides: { engine?: string; operationId?: string } = {}) =>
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
    stored.turns = [];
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

  it.each([
    ['Go', go, 'go-v1'],
    ['the legacy path', legacy, undefined],
  ])('hands a late result dispatched by %s to the turn', async (_name, token, engine) => {
    stored.turns = [{ metadata: { loop: { ask: 'sealed' } } }];
    expect((await post(token, { engine })).status).toBe(404);
    expect(resolveOperationOwner).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      receipt.operationId,
    );
    expect(withLockedTurn).not.toHaveBeenCalled();
  });

  it('redeems an MCP call only for the device gateway', async () => {
    const ticket = {
      actionId: 'action',
      deviceId: 'device',
      dispatchId: 'dispatch',
      expiresAtMs: 2,
      proof: 'a'.repeat(64),
      toolCallId: 'call',
      turnId: 'op_go_local',
      userId: 'owner',
    };
    const redeem = (token: string, body: object = ticket) =>
      agentLoopApi.request('/internal/device-mcp', {
        body: JSON.stringify(body),
        headers: { 'authorization': 'Bearer ' + token, 'content-type': 'application/json' },
        method: 'POST',
      });
    expect((await redeem(legacy)).status).toBe(403);
    expect((await redeem(go, { ...ticket, userId: undefined })).status).toBe(400);
    expect(redeemForGateway).not.toHaveBeenCalled();
    const call = { apiName: 'ask', arguments: '{}', identifier: 'mcp', params: { type: 'http' } };
    redeemForGateway.mockResolvedValueOnce(call);
    const response = await redeem(go);
    expect([response.status, await response.json()]).toEqual([200, call]);
    expect(redeemForGateway).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ LOOP_DEPLOYMENT_ID: 'local' }),
      ticket,
    );
    redeemForGateway.mockRejectedValueOnce(new TRPCError({ code: 'FORBIDDEN' }));
    expect((await redeem(go)).status).toBe(403);
  });

  it('accepts only a Go receipt when legacy callbacks are disabled', async () => {
    stored.turns = [{ metadata: {} }];
    vi.stubEnv('DEVICE_GATEWAY_SERVICE_TOKEN', undefined);
    expect((await post(go)).status).toBe(404);
    expect(withLockedTurn).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ LOOP_DEPLOYMENT_ID: 'local' }),
      receipt.operationId,
      expect.any(Function),
    );
    expect(resolveOperationOwner).not.toHaveBeenCalled();
  });

  it.each([receipt.engine, undefined])(
    'looks up a turn of this engine that the device gateway reports on (engine %s)',
    async (engine) => {
      expect((await post(legacy, { engine })).status).toBe(404);
      expect(resolveOperationOwner).toHaveBeenCalledExactlyOnceWith(expect.anything(), receipt.operationId);
      expect(withLockedTurn).not.toHaveBeenCalled();
    },
  );

  it('routes old callbacks without an engine only through legacy ownership checks', async () => {
    expect((await post(legacy, { engine: undefined, operationId: 'op_old' })).status).toBe(404);
    expect(resolveOperationOwner).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'op_old');
    expect(withLockedTurn).not.toHaveBeenCalled();
  });
});
