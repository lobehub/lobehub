import { randomBytes } from 'node:crypto';

import { create, toBinary } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentLoopAdmissions,
  agentLoopAttempts,
  agentOperations,
  agents,
  aiModels,
  aiProviders,
  users,
} from '@/database/schemas';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { ModelMessageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { RouteSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { resolveProviderResponseApiMode } from '@/server/modules/ModelRuntime';

import { payloadFor } from './modelInput';
import { resolveRoute } from './plan';
import { PlanChanged } from './sources';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'switch.v1',
      'context.v1',
      'trace.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-channel-user';
const agentId = 'loop-channel-agent';
const model = 'logical';
const provider = 'anthropic';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  'tpc_loop_channel',
  'msg_loop_channel_user',
  'msg_loop_channel_reply',
  { model, provider },
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });
const synthetic = () => randomBytes(28).toString('hex');
const credential = synthetic();
const endpoint = 'https://' + synthetic() + '.invalid';

async function seal(apiKey = credential, baseURL = endpoint) {
  const gate = await KeyVaultsGateKeeper.initWithEnvKey();
  return gate.encrypt(JSON.stringify({ apiKey, baseURL }));
}

beforeEach(async () => {
  vi.stubEnv('KEY_VAULTS_SECRET', randomBytes(32).toString('base64'));
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
  await db.insert(aiModels).values({
    id: model,
    providerId: provider,
    userId,
    enabled: true,
    abilities: { reasoning: true, functionCall: true },
  });
  await db
    .insert(aiProviders)
    .values({ id: provider, userId, enabled: true, keyVaults: await seal() });
});
afterEach(async () => {
  await db.delete(agentLoopAdmissions).where(eq(agentLoopAdmissions.userId, userId));
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
  vi.unstubAllEnvs();
});

describe('provider channel isolation', () => {
  it('keeps both revisions stable on reads and invalidates a same-name key or endpoint rotation, including A→B→A', async () => {
    const read = () => resolveRoute(db, { userId }, provider, model);
    const original = await read();
    expect(original.capabilities).toContain('signatures');
    expect((await read()).routeRef).toBe(original.routeRef);
    const [first] = await db
      .select({ value: aiProviders.keyVaults })
      .from(aiProviders)
      .where(eq(aiProviders.userId, userId));
    const routes = [original];
    for (const keyVaults of [
      await seal(synthetic()),
      await seal(credential, 'https://' + synthetic() + '.invalid'),
      first.value,
    ]) {
      await db.update(aiProviders).set({ keyVaults }).where(eq(aiProviders.userId, userId));
      routes.push(await read());
    }
    expect(new Set(routes.map((r) => r.routeRef)).size).toBe(routes.length);
    expect(new Set(routes.map((r) => r.authorizationRef)).size).toBe(routes.length);
    for (const route of routes) {
      const wire = Buffer.from(toBinary(RouteSchema, route));
      expect([credential, endpoint, first.value!].some((value) => wire.includes(value))).toBe(
        false,
      );
    }
  });

  it('cannot dispatch stale private input after changing the active channel between sync and send', async () => {
    const { acquired, request, turnId } = await fixture();
    const prior = acquired.plan!.route!;
    await db
      .update(aiProviders)
      .set({ keyVaults: await seal(synthetic()) })
      .where(eq(aiProviders.userId, userId));
    await expect(store.dispatch(request)).rejects.toBeInstanceOf(PlanChanged);
    const ledger = await db
      .select({ id: agentLoopAttempts.id })
      .from(agentLoopAttempts)
      .where(eq(agentLoopAttempts.turnId, turnId));
    expect(ledger).toHaveLength(0);
    const sync = await store.sync(
      create(SyncRequestSchema, {
        workerId: 'worker',
        turnId,
        epoch: acquired.epoch,
        historyRev: acquired.historyRev,
        versions: acquired.plan!.versions,
      }),
    );
    expect(sync.invalidateFrom).toBe('route');
    expect(sync.plan?.route?.routeRef).not.toBe(prior.routeRef);
    request.plan = sync.plan;
    request.messages.push(
      create(ModelMessageSchema, {
        role: 'assistant',
        provider,
        routeRef: prior.routeRef,
        content: 'visible answer',
        reasoning: 'private',
        signature: 'private-signature',
        toolCalls: [{ name: 'read', id: 'id', argumentsJson: '{}', signature: 'private-call' }],
      }),
    );
    const admitted = await store.dispatch(request);
    const rendered = await payloadFor(db, admitted, request);
    const item = rendered.messages.at(-1)!;
    expect(item.content).toBe('visible answer');
    expect(item.reasoning).toBeUndefined();
    expect(item.tool_calls?.[0].thoughtSignature).toBeUndefined();
  });

  it('never assumes a single upstream identity for a rotating key pool', async () => {
    await db
      .update(aiProviders)
      .set({ keyVaults: await seal(credential + ',' + synthetic()) })
      .where(eq(aiProviders.userId, userId));
    const route = await resolveRoute(db, { userId }, provider, model);
    expect(route.capabilities).toContain('tools');
    expect(route.capabilities).not.toContain('signatures');
    expect(route.capabilities).not.toContain('reasoning');
  });

  it('freezes one authorized reader across a concurrent provider edit', async () => {
    const { request } = await fixture();
    const admitted = await store.dispatch(request);
    await db
      .update(aiProviders)
      .set({ keyVaults: await seal(synthetic()), config: { enableResponseApi: true } })
      .where(eq(aiProviders.userId, userId));
    expect(await resolveProviderResponseApiMode(db, userId, provider)).toBe('responses');
    expect(
      await resolveProviderResponseApiMode(
        db,
        userId,
        provider,
        undefined,
        admitted.readProviderConfig,
      ),
    ).toBeUndefined();
    const fresh = await resolveRoute(db, { userId }, provider, model);
    expect(fresh.protocol).toBe('responses');
    expect(fresh.routeRef).not.toBe(admitted.plan?.route?.routeRef);
    expect(
      JSON.stringify(admitted, (_, v) => (typeof v === 'bigint' ? v.toString() : v)).includes(
        'keyVaults',
      ),
    ).toBe(false);
  });

  it('distinguishes account, server credential, proxy, protocol and model row revisions without exposing them', async () => {
    await db.delete(aiProviders).where(eq(aiProviders.userId, userId));
    const read = () => resolveRoute(db, { userId }, provider, model);
    vi.stubEnv('ANTHROPIC_API_KEY', credential);
    vi.stubEnv('ANTHROPIC_PROXY_URL', endpoint);
    const first = await read();
    expect(first.capabilities).toContain('signatures');
    const routes = [first];
    vi.stubEnv('ANTHROPIC_API_KEY', synthetic());
    routes.push(await read());
    vi.stubEnv('ANTHROPIC_PROXY_URL', 'https://' + synthetic() + '.invalid');
    routes.push(await read());
    await db
      .update(aiModels)
      .set({ contextWindowTokens: 65536 })
      .where(eq(aiModels.userId, userId));
    routes.push(await read());
    expect(routes.at(-1)?.contextWindow).toBe(65536n);
    expect(new Set(routes.map((r) => r.routeRef)).size).toBe(routes.length);
    const wire = Buffer.from(toBinary(RouteSchema, first));
    expect([credential, endpoint].some((value) => wire.includes(value))).toBe(false);
    const account = (id: string) =>
      resolveRoute(db, { userId: id, workspaceId: 'ws_loop' }, provider, model);
    expect((await account(userId)).routeRef).not.toBe(
      (await account('loop-channel-peer')).routeRef,
    );
  });
});
