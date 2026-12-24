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

const lookup = vi.fn();
const authorize = vi.fn();
vi.mock('@/server/services/agentLoop/traceArchive/publications', () => ({
  lookupTracePublications: (value: unknown) => lookup(value),
}));
vi.mock('@/server/services/agentLoop/traceArchive/authority', async (original) => ({
  ...(await original<object>()),
  authorizeTraceReads: (_db: unknown, value: unknown) => authorize(value),
}));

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

  it('routes old callbacks without an engine only through legacy ownership checks', async () => {
    expect((await post(legacy, { engine: undefined, operationId: 'op_old' })).status).toBe(404);
    expect(resolveOperationOwner).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'op_old');
    expect(withLockedTurn).not.toHaveBeenCalled();
  });
});

describe('isolated DC trace reads', () => {
  const token = 't'.repeat(32);
  const id = 'op_go_opaque';
  const preset = {
    actorId: 'operator',
    deploymentId: 'local',
    items: [{ id }],
    lookup: true,
    purpose: 'status',
  };
  const feed = {
    actorId: 'context-lint',
    deploymentId: 'local',
    feed: { limit: 128 },
    purpose: 'context-lint',
  };
  const postTrace = (body: object, credential = token) =>
    agentLoopApi.request('/internal/trace-access', {
      method: 'POST',
      headers: { 'authorization': 'Bearer ' + credential, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const publication = {
    operationId: id,
    version: 'a'.repeat(64),
    ref: 'a'.repeat(64),
    revision: 2n,
    state: 'ready',
    coveredSeq: 3n,
    acceptedSeq: 3n,
    expectedSeq: 3n,
    expiresAtMs: 9999999999999n,
    root: 'private/',
    exportKey: 'private/snapshot-2.json.zst',
    reason: 'private cause',
    publishedAtUs: 30n,
    cursor: '30-0',
  };
  beforeEach(() => {
    vi.stubEnv('LOOP_DEPLOYMENT_ID', 'local');
    vi.stubEnv('LOOP_TRACE_READ_TOKEN', token);
    vi.stubEnv('LOOP_ADMIN_TOKEN', legacy);
    authorize.mockReset().mockImplementation(async ({ items }: { items: { id: string }[] }) => ({
      allowed: items.map((i) => i.id),
    }));
    lookup.mockReset().mockResolvedValue({ items: [publication] });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('leaves authorization-only calls independent of the runtime', async () => {
    const result = await postTrace({ ...preset, lookup: undefined });
    expect(await result.json()).toEqual({ allowed: [id] });
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    { exportKey: 'private/snapshot.json.zst', summary: { exported: true, exportRevision: 0 } },
    { exportKey: 'private/snapshot-2.json.zst', summary: { exported: true, exportRevision: 2 } },
    { exportKey: 'private/snapshot-1.json.zst', summary: { exported: false } },
  ])(
    'projects only authorized counters and the current export revision for $exportKey',
    async ({ exportKey, summary }) => {
      lookup.mockResolvedValueOnce({ items: [{ ...publication, exportKey }] });
      authorize.mockResolvedValueOnce({ allowed: [id] });
      const res = await postTrace({ ...preset, items: [{ id }, { id: 'op_go_denied' }] });
      expect(res.status).toBe(200);
      expect(lookup).toHaveBeenCalledExactlyOnceWith({
        deploymentId: 'local',
        operationIds: [id],
        cursor: '',
        limit: 1,
        feed: false,
      });
      expect(await res.json()).toEqual({
        allowed: [id],
        publications: [
          {
            id,
            ...summary,
            archive: {
              format: 2,
              state: 'ready',
              expiresAt: 9999999999999,
              received: 3,
              expected: 3,
              covered: 3,
              ref: publication.version,
              revision: 2,
            },
          },
        ],
      });
      authorize.mockResolvedValueOnce({ allowed: [] });
      expect(await (await postTrace(preset)).json()).toEqual({ allowed: [], publications: [] });
      expect(lookup).toHaveBeenCalledTimes(1);
    },
  );

  it('preserves publication order and ties, redacting revoked ids across bounded primary authorization batches', async () => {
    const items = Array.from({ length: 34 }, (_, i) => ({
      ...publication,
      operationId: id + i,
      cursor: '30-' + i,
    }));
    items[33].operationId = items[0].operationId;
    items[33].revision = 3n;
    items[33].exportKey = '';
    lookup.mockResolvedValueOnce({ items });
    authorize.mockResolvedValueOnce({ allowed: [id + '0'] });
    const res = await postTrace(feed);
    expect(res.status).toBe(200);
    expect(lookup).toHaveBeenCalledExactlyOnceWith({
      deploymentId: 'local',
      operationIds: [],
      cursor: '',
      limit: 128,
      feed: true,
    });
    expect(authorize.mock.calls.map(([request]) => request.items.length)).toEqual([32, 1]);
    const body = (await res.json()) as { items: unknown[] };
    expect(body.items[0]).toEqual({ cursor: '30-0', event: 'export', id: id + '0', revision: 2 });
    expect(body.items[1]).toEqual({ cursor: '30-1', event: 'revoked' });
    expect(body.items[33]).toEqual({
      cursor: '30-33',
      event: 'revision',
      id: id + '0',
      revision: 3,
    });
  });

  it('rejects a page which repeats or rewinds a cursor', async () => {
    for (const previous of ['30-0', '30-1', '31-0']) {
      const result = await postTrace({ ...feed, feed: { cursor: previous, limit: 1 } });
      expect(result.status).toBe(503);
    }
    lookup.mockResolvedValueOnce({ items: [publication, publication] });
    expect((await postTrace(feed)).status).toBe(503);
  });

  it('keeps open recording counts distinct from a purged snapshot', async () => {
    lookup.mockResolvedValueOnce({
      items: [{ ...publication, state: 'recording', expectedSeq: 0n }],
    });
    expect(await (await postTrace(preset)).json()).toMatchObject({
      publications: [{ archive: { state: 'recording', expected: null } }],
    });
    lookup.mockResolvedValueOnce({ items: [{ ...publication, state: 'revoked' }] });
    expect(await (await postTrace(preset)).json()).toMatchObject({
      publications: [{ archive: { state: 'expired', ref: '' }, exported: false }],
    });
  });

  it('fails closed on a runtime answer for another operation or an unsafe count', async () => {
    for (const bad of [
      { operationId: 'op_go_foreign' },
      { version: 'b'.repeat(64) },
      { revision: 2n ** 54n },
    ]) {
      lookup.mockResolvedValueOnce({ items: [{ ...publication, ...bad }] });
      expect((await postTrace(preset)).status).toBe(503);
    }
  });

  it('denies the admin token, wrong deployment, invalid actors and mixed input before consulting the host', async () => {
    expect((await postTrace(feed, legacy)).status).toBe(403);
    expect((await postTrace({ ...preset, deploymentId: 'other' })).status).toBe(403);
    for (const bad of [
      { ...feed, actorId: 'operator' },
      { ...feed, actorId: 'cache-break' },
      { ...feed, feed: { limit: 257 } },
      { ...feed, feed: { cursor: '3-2147483648', limit: 1 } },
      { ...feed, items: [{ id }] },
      { ...preset, items: [{ id, key: 'evil' }] },
      { ...preset, purpose: 'snapshot' },
    ])
      expect((await postTrace(bad)).status).toBe(400);
    expect(lookup).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
  });
});
