import { TRPCError } from '@trpc/server';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getServerDB } from '@/database/core/db-adaptor';
import { DeviceExecNeedsApproval } from '@/server/routers/lambda/device/guards';

import { deviceToolCompletion } from './agent/handlers/deviceToolCompletion';
import { resolveOperationOwner } from './agent/handlers/resolveOperationOwner';
import goAgentRuntimeApi, { deviceReceiptAuth } from './goAgentRuntimeApi';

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
vi.mock('@/server/services/aiAgent', () => ({ AiAgentService: class {} }));
vi.mock('@/libs/trpc/lambda/context', () => ({ createLambdaContext: vi.fn() }));
const goAgentRuntimeHttpApi = vi.hoisted(() => ({ createCaller: vi.fn() }));
vi.mock('@/server/services/goAgentRuntime/api', async () => {
  const { z } = await import('zod');
  return { goAgentRuntimeHttpApi, ticket: z.any() };
});
vi.mock('./agent/handlers/resolveOperationOwner', () => ({ resolveOperationOwner: vi.fn() }));

const go = 'g'.repeat(32);
const legacy = 'l'.repeat(32);
const receipt = {
  actionId: 'action',
  deviceId: 'device',
  dispatchId: 'dispatch',
  engine: 'go-v1',
  operationId: 'op_1798459200000_agt_a_tpc_local_go_0123456789abcdef',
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
      INTERNAL_RPC_PORT: '3313',
      INTERNAL_RPC_TOKENS: `agent-runtime=${'h'.repeat(32)}`,
      JWKS_KEY: 'configured',
      AGENT_RUNTIME_DEPLOYMENT_ID: 'local',
      AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: go,
      AGENT_RUNTIME_GATEWAY_URL: 'http://localhost:8001/',
      AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
      AGENT_RUNTIME_WORKER_URL: 'http://localhost:8002/',
    }))
      vi.stubEnv(key, value);
    stored.turns = [];
  });

  it.each([
    ['GET', '/views/op_1798459200000_agt_a_tpc_local_go_0123456789abcdef'],
    ['POST', '/turns/op_1798459200000_agt_a_tpc_local_go_0123456789abcdef/commands'],
    ['POST', '/turns/op_1798459200000_agt_a_tpc_local_go_0123456789abcdef/steer'],
    ['POST', '/tickets/agent'],
    ['POST', '/device/mcp'],
    ['POST', '/internal/device-mcp'],
  ])('does not expose ordinary tRPC operations over %s %s', async (method, path) => {
    const result = await goAgentRuntimeApi.request(path, {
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

  it('says that a terminal needs approval, and nothing else about a refusal', async () => {
    const refuse = async (error: Error) => {
      goAgentRuntimeHttpApi.createCaller.mockReturnValue({
        ticket: vi.fn().mockRejectedValue(error),
      });
      const response = await goAgentRuntimeApi.request('/tickets/terminal', {
        body: '{}',
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      return [response.status, await response.json()];
    };
    expect(await refuse(new DeviceExecNeedsApproval())).toEqual([
      403,
      { error: 'FORBIDDEN', message: expect.stringContaining('needs approval') },
    ]);
    expect(
      await refuse(new TRPCError({ code: 'FORBIDDEN', message: 'Owned by someone else' })),
    ).toEqual([403, { error: 'FORBIDDEN' }]);
  });

  it('checks the legacy secret even when Go is disabled', async () => {
    vi.stubEnv('AGENT_RUNTIME_WORKER_URL', undefined);
    expect((await post(go)).status).toBe(401);
    vi.stubEnv('DEVICE_GATEWAY_SERVICE_TOKEN', undefined);
    expect((await post(legacy)).status).toBe(503);
    expect(getServerDB).not.toHaveBeenCalled();
  });

  it.each([
    ['Go', go, 'go-v1'],
    ['the legacy path', legacy, undefined],
  ])('hands a late result dispatched by %s to the turn', async (_name, token, engine) => {
    stored.turns = [{ metadata: { turn: { ask: 'sealed' } } }];
    expect((await post(token, { engine })).status).toBe(404);
    expect(resolveOperationOwner).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      receipt.operationId,
    );
  });

  it.each([
    ['nothing knows', []],
    ['was not accepted for it', [{ metadata: {} }]],
  ])('takes no result with the credential of Go for a turn that %s', async (_, turns) => {
    stored.turns = turns;
    vi.stubEnv('DEVICE_GATEWAY_SERVICE_TOKEN', undefined);
    expect((await post(go)).status).toBe(404);
    expect(resolveOperationOwner).not.toHaveBeenCalled();
  });

  it('routes old callbacks without an engine only through legacy ownership checks', async () => {
    expect((await post(legacy, { engine: undefined, operationId: 'op_old' })).status).toBe(404);
    expect(resolveOperationOwner).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'op_old');
  });
});
