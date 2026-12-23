import './runtime.testHelper';

import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import {
  agentOperations,
  agents,
  inboundWebhooks,
  messages,
  signalDecisions,
  signals,
  topics,
  userConnectors,
  users,
} from '@/database/schemas';
import {
  receiverTestSecret,
  signedWebhookHeaders,
} from '@/server/services/inboundWebhook/receiverTestUtils';
import { WebhookDeliveryServerRuntime } from '@/server/services/toolExecution/serverRuntimes/webhookDelivery';

import { receiveInboundWebhook } from '../inboundWebhook/receiver';
import { wakeInboundWebhook } from '../inboundWebhook/waker';
import { singleConnectionTestDB } from './singleConnection.testHelper';
import { acquireRequest, createAdmissionFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

const userId = 'loop-event-account';
const topicId = 'tpc_loop_event';
const agentId = 'agt_loop_event';
const connectorId = '747d64de-7b2f-411c-97cd-3b6cbfa3d0c2';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const vault = vi.hoisted(() => ({
  encrypt: async (v: string) => 'sealed:' + v,
  decrypt: async (v: string) => ({ plaintext: v.slice(7), wasAuthentic: true }),
}));
const delivery = vi.hoisted(() => ({ available: false, toRoute: vi.fn() }));
vi.mock('@/business/server/channel/runDelivery', async (original) => ({
  ...(await original<object>()),
  deliverWebhookRouteToChannel: delivery.toRoute,
  isChannelDeliveryAvailable: () => delivery.available,
}));
vi.mock('@/server/services/inboundWebhook/featureGate', () => ({
  isWebhookEnabled: async () => true,
}));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => vault },
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
vi.mock('@/server/modules/AgentLoop/configuration', async (original) => ({
  ...(await original<object>()),
  readLoopDeployment: () => deployment,
}));
vi.mock('@/server/services/redis', async (orig) => ({
  ...(await orig<object>()),
  redisService: {
    contextReplay: {
      commit: async (_userId: string, snapshot: unknown) => snapshot,
      getMany: async () => ({ snapshots: {}, storeFailed: false }),
      discard: async () => {},
    },
    inboundWebhook: {
      countDelivery: async () => 1,
      claimDelivery: async () => true,
      releaseDelivery: async () => {},
    },
  },
}));
vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: async () =>
    workerProfile([
      'turn.v1',
      'execution.redis.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'context.v1',
      'trace.v1',
      'switch.v1',
      'actions.v1',
      'tools.v1',
    ]),
}));
const db = await singleConnectionTestDB();
const store = new TurnStore(db, deployment);
const webhook = new InboundWebhookModel(db, userId, undefined, vault);
let id: string;
beforeEach(async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('External requests forbidden in webhook fixture');
    }),
  );
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({
    id: agentId,
    userId,
    model: 'model',
    provider: 'provider',
    chatConfig: { newTopicHarness: 'go-v1', toolMode: 'chat' },
  });
  await db.insert(topics).values({ id: topicId, agentId, userId, metadata: { harness: 'go-v1' } });
  await db.insert(userConnectors).values({
    id: connectorId,
    userId,
    identifier: 'fixture',
    name: 'Fixture',
    sourceType: 'custom',
    status: 'connected',
    mcpConnectionType: 'http',
    mcpServerUrl: 'http://localhost:10095',
    isEnabled: true,
  });
  id = (
    await webhook.create({
      agentId,
      topicId,
      connectorId,
      kind: 'mcp_events',
      config: { eventName: 'issue.created', arguments: {} },
      verification: { scheme: 'standard_webhooks' },
      secret: receiverTestSecret,
      status: 'active',
      instructions: 'Summarize new issues.',
    })
  ).id;
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

const receive = (eventId = 'event-1', valid = true) => {
  const body = JSON.stringify({
    eventId,
    name: 'issue.created',
    data: { title: 'synthetic issue' },
    timestamp: '2026-11-13T08:00:00Z',
  });
  return receiveInboundWebhook(db, {
    id,
    body,
    headers: signedWebhookHeaders(valid ? body : body + '!', { id: 'delivery-' + eventId }),
  });
};
const fixture = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  'msg_event_usr',
  'msg_event_reply',
);
const operations = () =>
  db
    .select({
      operationId: agentOperations.id,
      trigger: agentOperations.trigger,
      topic: agentOperations.topicId,
    })
    .from(agentOperations)
    .where(eq(agentOperations.userId, userId));
const pending = () =>
  db
    .select({ status: signals.status, attempts: signals.attempts })
    .from(signals)
    .where(eq(signals.scopeKey, 'inbound-webhook:' + id));

describe('MCP event admission', () => {
  it('rejects an unverified delivery and starts exactly one real Go operation for a repeated signed event', async () => {
    expect((await receive('fake', false)).status).toBe(401);
    expect(await pending()).toHaveLength(0);
    expect((await receive()).status).toBe(200);
    expect((await receive()).status).toBe(200);
    expect(await pending()).toHaveLength(1);
    expect(await wakeInboundWebhook(db, id)).toEqual({ outcome: 'processed' });
    expect(await wakeInboundWebhook(db, id)).toEqual({ outcome: 'empty' });
    const ops = await operations();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      trigger: RequestTrigger.McpEvent,
      topic: topicId,
      operationId: expect.stringMatching(/^op_go_/),
    });
    const decisions = await db
      .select({ op: signalDecisions.operationId, outcome: signalDecisions.outcome })
      .from(signalDecisions)
      .where(eq(signalDecisions.scopeKey, 'inbound-webhook:' + id));
    expect(decisions).toEqual([{ op: ops[0].operationId, outcome: 'wake' }]);
    expect(await pending()).toEqual([{ attempts: 1, status: 'processed' }]);
    const turn = await store.acquire(acquireRequest(ops[0].operationId));
    const event = turn.messages.findLast((m) => !m.id.startsWith('context:'));
    expect(event?.content).toContain('synthetic issue');
    expect(event?.content).toContain('Summarize new issues.');
    expect(
      JSON.stringify(turn, (_key, value) => (typeof value === 'bigint' ? String(value) : value)),
    ).not.toContain(receiverTestSecret);
  });
  it('keeps the first delivery committed if the agent response is lost after admission', async () => {
    await receive();
    const outcome = await wakeInboundWebhook(db, id, {
      execute: async (params) => {
        await fixture({ ...params, interactiveStart: false, clientCapabilities: undefined });
        throw new Error('Lost acknowledgment.');
      },
    });
    expect(outcome).toEqual({ outcome: 'processed' });
    expect(await pending()).toEqual([{ attempts: 1, status: 'processed' }]);
    expect(await wakeInboundWebhook(db, id)).toEqual({ outcome: 'empty' });
    expect(await operations()).toHaveLength(1);
  });
  it('defers a busy topic without charging an attempt, then links the next decision to the accepted operation', async () => {
    await receive();
    await db
      .update(topics)
      .set({
        metadata: {
          harness: 'go-v1',
          runningOperation: {
            operationId: 'op_busy',
            assistantMessageId: 'msg_busy',
            startedAt: new Date().toISOString(),
          },
        },
      })
      .where(eq(topics.id, topicId));
    expect(await wakeInboundWebhook(db, id)).toEqual({ outcome: 'deferred' });
    expect(await pending()).toEqual([{ attempts: 0, status: 'pending' }]);
    expect(await operations()).toHaveLength(0);
    await db
      .update(topics)
      .set({ metadata: { harness: 'go-v1' } })
      .where(eq(topics.id, topicId));
    expect(await wakeInboundWebhook(db, id)).toEqual({ outcome: 'processed' });
    const ops = await operations();
    expect(ops).toHaveLength(1);
    const decisions = await db
      .select({ op: signalDecisions.operationId, outcome: signalDecisions.outcome })
      .from(signalDecisions)
      .where(eq(signalDecisions.scopeKey, 'inbound-webhook:' + id));
    expect(decisions).toEqual(
      expect.arrayContaining([
        { op: ops[0].operationId, outcome: 'wake' },
        { op: null, outcome: 'defer' },
      ]),
    );
  });
  it('blocks acquisition after connector access is revoked', async () => {
    await receive();
    expect(await wakeInboundWebhook(db, id)).toEqual({ outcome: 'processed' });
    const [op] = await operations();
    await db
      .update(userConnectors)
      .set({ isEnabled: false })
      .where(eq(userConnectors.id, connectorId));
    await expect(store.acquire(acquireRequest(op.operationId))).rejects.toThrow(/REVOKED/);
  });
  it('uses the existing agent default for an authenticated generic webhook without route grants', async () => {
    id = (
      await webhook.create({
        agentId,
        kind: 'generic',
        name: 'Alerts',
        verification: { scheme: 'bearer_token' },
        secret: 'token',
        status: 'active',
        config: { topicMode: 'new', autoApprove: false },
      })
    ).id;
    await db.insert(signals).values({
      agentId,
      userId,
      source: 'webhook',
      type: 'webhook',
      externalId: id + ':synthetic',
      scopeKey: 'inbound-webhook:' + id,
      metadata: { address: { webhookId: id } },
      occurredAt: new Date(),
      payload: { body: { issue: 'fixture' }, headers: {} },
    });
    expect(await wakeInboundWebhook(db, id)).toEqual({ outcome: 'processed' });
    const [op] = await operations();
    expect(op.operationId).toMatch(/^op_go_/);
    expect(op.topic).not.toBe(topicId);
    expect(op.trigger).toBe(RequestTrigger.Webhook);
    expect(await pending()).toEqual([{ status: 'processed', attempts: 1 }]);
  });
  describe('routed deliveries', () => {
    beforeEach(async () => {
      delivery.available = true;
      delivery.toRoute.mockReset().mockResolvedValue({ messageId: 'cms_1', result: 'posted' });
      id = (
        await webhook.create({
          agentId,
          kind: 'generic',
          name: 'Alerts',
          verification: { scheme: 'bearer_token' },
          secret: 'token',
          status: 'active',
          config: {
            topicMode: 'new',
            autoApprove: false,
            delivery: { channelId: 'chn_single' },
            routes: [route],
          },
        })
      ).id;
      await db.insert(signals).values({
        agentId,
        userId,
        source: 'webhook',
        type: 'webhook',
        externalId: id + ':synthetic',
        scopeKey: 'inbound-webhook:' + id,
        metadata: { address: { webhookId: id } },
        occurredAt: new Date(),
        payload: { body: { issue: 'fixture' }, headers: {} },
      });
    });
    afterEach(() => {
      delivery.available = false;
    });
    const route = { channelId: 'chn_refund', id: 'rt_refund', instructions: 'Only refunds' };

    it('lets the accepted turn deliver to exactly the routes its wake was granted', async () => {
      await db
        .update(agents)
        .set({ chatConfig: { newTopicHarness: 'go-v1' } })
        .where(eq(agents.id, agentId));
      expect(await wakeInboundWebhook(db, id)).toEqual({ outcome: 'processed' });
      const [op] = await operations();
      expect(op.operationId).toMatch(/^op_go_/);
      const { plan } = await store.acquire(acquireRequest(op.operationId));
      expect(plan?.tools).toContainEqual(
        expect.objectContaining({ namespace: 'lobe-webhook-delivery', apiName: 'deliverToRoute' }),
      );
      const runtime = new WebhookDeliveryServerRuntime({
        agentId,
        db,
        operationId: op.operationId,
        toolCallId: 'call_1',
        userId,
      });
      expect(await runtime.deliverToRoute({ content: 'done', routeId: route.id })).toMatchObject({
        state: { channelId: route.channelId, result: 'posted' },
        success: true,
      });
      expect(await runtime.deliverToRoute({ content: 'x', routeId: 'rt_other' })).toMatchObject({
        error: { type: 'route_not_allowed' },
      });
    });

    it('refuses a wake whose agent cannot call the delivery tool', async () => {
      const outcome = await wakeInboundWebhook(db, id, {
        execute: (params) =>
          fixture({
            ...params,
            clientCapabilities: undefined,
            clientIds: undefined,
            disableTools: true,
            interactiveStart: false,
          }),
      });
      expect(outcome).toEqual({ outcome: 'failed' });
      expect(await operations()).toHaveLength(0);
      const [row] = await db
        .select({ lastError: inboundWebhooks.lastError })
        .from(inboundWebhooks)
        .where(eq(inboundWebhooks.id, id));
      expect(row.lastError).toBe('channel_unavailable');
    });
  });
  it.each(['subscription', 'connector', 'lease', 'untrusted', 'routed'] as const)(
    'rolls back the entire admission if %s changes during the claim',
    async (kind) => {
      await receive();
      const outcome = await wakeInboundWebhook(db, id, {
        execute: async (params) => {
          if (kind === 'untrusted') {
            const wire = JSON.stringify(params.loopSource);
            params.loopSource = JSON.parse(wire);
          }
          if (kind === 'routed' && params.loopSource?.kind === 'webhook')
            params.loopSource = { ...params.loopSource, routed: true };
          if (kind === 'lease')
            await db
              .update(signals)
              .set({ metadata: {} })
              .where(eq(signals.scopeKey, 'inbound-webhook:' + id));
          if (kind === 'connector')
            await db
              .update(userConnectors)
              .set({ isEnabled: false })
              .where(eq(userConnectors.id, connectorId));
          if (kind === 'subscription')
            await db
              .update(inboundWebhooks)
              .set({ status: 'paused' })
              .where(eq(inboundWebhooks.id, id));
          return fixture({ ...params, interactiveStart: false, clientCapabilities: undefined });
        },
      });
      expect(outcome.outcome).toBe('failed');
      expect(await operations()).toHaveLength(0);
      expect(await pending()).not.toContainEqual(expect.objectContaining({ status: 'processed' }));
      const rows = await db
        .select({ id: messages.id })
        .from(messages)
        .where(eq(messages.topicId, topicId));
      expect(rows).toHaveLength(0);
    },
  );
});
