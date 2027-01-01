// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import type { ExecAgentResult, GenericWebhookConfig } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import {
  agentOperations,
  agents,
  messages,
  signalDecisions,
  signals,
  topics,
  userConnectors,
  users,
} from '@/database/schemas';
import { listFollowUps } from '@/server/services/aiAgent/steerQueue/followUps';
import { injectQueuedFollowUp } from '@/server/services/aiAgent/steerQueue/inject';
import { redisService } from '@/server/services/redis';

import { genericKind } from './kinds/generic';
import { wakeGroupOf } from './wakeGroup';
import { wakeInboundWebhook } from './waker';

/**
 * A webhook call that arrives while the run of its Topic is going, against a real Redis. Skipped
 * unless `STEER_QUEUE_REAL_REDIS_URL` points at a disposable instance:
 *
 *   docker run -d -p 127.0.0.1:6392:6379 redis:7-alpine
 *   STEER_QUEUE_REAL_REDIS_URL=redis://127.0.0.1:6392 vitest run apps/server/src/services/inboundWebhook/waker.steer.realRedis.test.ts
 */
const { go, policy, state } = vi.hoisted(() => {
  vi.stubEnv('REDIS_URL', process.env.STEER_QUEUE_REAL_REDIS_URL);
  vi.stubEnv('REDIS_PREFIX', 'webhook-steer-' + crypto.randomUUID());
  for (const name of ['REDIS_DATABASE', 'REDIS_PASSWORD', 'REDIS_TLS', 'REDIS_USERNAME'])
    vi.stubEnv(name, undefined);
  return {
    // A turn that took the message, and answers so for as long as it lives.
    go: {
      couldJoin: async () => true,
      given: async () => 'queued',
      held: async () => [],
      queue: async () => 'queued',
    },
    policy: { allowList: [], approvalMode: 'manual' as const },
    state: { value: {} as any },
  };
});
vi.mock('@/server/services/goAgentRuntime/turn/followUps', () => ({ turnFollowUps: () => go }));
vi.mock('./featureGate', () => ({ isWebhookEnabled: async () => true }));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: {
    initWithEnvKey: async () => ({
      decrypt: async (value: string) => ({ plaintext: value }),
      encrypt: async (value: string) => value,
    }),
  },
}));
vi.mock('@/business/server/channel/runDelivery', async (original) => ({
  ...(await original<object>()),
  createWebhookChannelReportHook: () => ({ id: 'report' }),
}));
vi.mock('@/server/modules/AgentRuntime/AgentRuntimeCoordinator', () => ({
  AgentRuntimeCoordinator: class {
    loadAgentState = async () => state.value;
  },
}));

const db = await getTestDB();
const userId = 'steer-wake-user';
const agentId = 'steer-wake-agent';
const scope = { topicId: 'steer-topic', userId };
const model = new InboundWebhookModel(db, userId, undefined, {
  decrypt: async (value: string) => ({ plaintext: value }),
  encrypt: async (value: string) => value,
} as never);
let id: string;
let runs = 0;
const execute = vi.fn(async (params: any) => {
  const operationId = `op-steer-${++runs}`;
  const topicId = params.appContext?.topicId ?? scope.topicId;
  if (!params.appContext?.topicId)
    await db.insert(topics).values({
      agentId,
      id: topicId,
      metadata: { webhook: params.webhookThread },
      userId,
    });
  await db
    .insert(agentOperations)
    .values({ agentId, id: operationId, status: 'running', topicId, userId });
  return { autoStarted: true, operationId, success: true, topicId } as ExecAgentResult;
});
const wake = (target = {}) =>
  wakeInboundWebhook(db, id, { execute, intervention: async () => policy }, target);
const call = async (n: number, address: Record<string, string> = { threadKey: 'ticket' }) => {
  const [row] = await db
    .insert(signals)
    .values({
      agentId,
      externalId: `${id}:${n}`,
      metadata: { address: { ...address, webhookId: id } },
      occurredAt: new Date(Date.UTC(2026, 11, 31, 8, 0, n)),
      payload: { body: { call: `call-${n}` }, headers: {} },
      scopeKey: `inbound-webhook:${id}`,
      source: 'webhook',
      type: 'webhook',
      userId,
    })
    .returning();
  return row;
};
const statuses = async () =>
  (
    await db.select().from(signals).where(eq(signals.userId, userId)).orderBy(signals.occurredAt)
  ).map(({ status }) => status);
const finish = (operationId: string, status: 'done' | 'interrupted' = 'done') =>
  db
    .update(agentOperations)
    .set({ completedAt: new Date(), status })
    .where(eq(agentOperations.id, operationId));
const nextModelCall = (operationId: string) =>
  injectQueuedFollowUp({ db, userId }, { operationId, scope, state: state.value });
const seed = async (config: Partial<GenericWebhookConfig> = {}) => {
  id = (
    await model.create({
      agentId,
      config: { autoApprove: false, topicMode: 'new', ...config },
      instructions: 'Answer the ticket',
      kind: 'generic',
      name: 'Tickets',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    })
  ).id;
};

describe.skipIf(!process.env.STEER_QUEUE_REAL_REDIS_URL)('webhook calls during a run', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    runs = 0;
    state.value = {
      origin: { agentId, topicId: scope.topicId },
      status: 'running',
      userInterventionConfig: policy,
    };
    await db.insert(users).values({ id: userId });
    await db.insert(agents).values({ id: agentId, userId });
    await seed();
  });
  afterEach(async () => {
    const { waiting } = await redisService.steerQueue.snapshot(scope);
    for (const entry of waiting) await redisService.steerQueue.remove(scope, entry.id);
    await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
  });
  afterAll(() => vi.unstubAllEnvs());

  it('go to the run before its next model call, as one message with their source', async () => {
    await call(1);
    await wake();
    await call(2);
    const last = await call(3);
    const group = wakeGroupOf(genericKind as never, (await model.findById(id))!, last)!;

    const result = await wake({ group });
    expect(result).toEqual({
      check: { delaySeconds: 10, group, token: expect.any(String) },
      outcome: 'steered',
    });
    expect(execute).toHaveBeenCalledOnce();
    // Not done before the run has it, and not the user's own follow-up.
    expect(await statuses()).toEqual(['processed', 'pending', 'pending']);
    expect(await listFollowUps({ db }, scope)).toEqual([]);
    const check = { check: result.check!.token, group };
    expect(await wake(check)).toMatchObject({ outcome: 'steered' });

    await nextModelCall('op-steer-1');
    const [message] = await db.select().from(messages).where(eq(messages.userId, userId));
    expect(message.content).toContain('call-2');
    expect(message.content).toContain('call-3');
    expect(message.metadata).toMatchObject({
      externalOrigin: { provider: 'webhook', resourceId: id },
      steer: true,
      trigger: RequestTrigger.Webhook,
    });

    expect(await wake(check)).toEqual({ outcome: 'processed' });
    expect(await statuses()).toEqual(['processed', 'processed', 'processed']);
    expect(execute).toHaveBeenCalledOnce();
    const decisions = await db
      .select()
      .from(signalDecisions)
      .where(eq(signalDecisions.signalId, last.id));
    expect(decisions).toMatchObject([
      {
        metadata: { extra: { deliveryPlan: 'topic' } },
        operationId: 'op-steer-1',
        outcome: 'wake',
      },
    ]);
  });

  it.each(['done', 'interrupted'] as const)(
    'start a run of their own when the run ended (%s) without them',
    async (status) => {
      await call(1);
      await wake();
      await call(2);
      const { check } = await wake();
      await finish('op-steer-1', status);

      expect(await wake({ check: check!.token, group: check!.group })).toEqual({
        outcome: 'processed',
      });
      expect(execute).toHaveBeenCalledTimes(2);
      expect(execute.mock.calls[1][0].prompt).toContain('call-2');
      expect(await statuses()).toEqual(['processed', 'processed']);
      expect((await redisService.steerQueue.snapshot(scope)).waiting).toEqual([]);
    },
  );

  it('is the same for the events of an MCP subscription, whose missed events stay known', async () => {
    const connectorId = '5b0c2a7e-6c1d-4f4e-9a55-0d6f7f1f2a11';
    await db.insert(topics).values({ agentId, id: scope.topicId, userId });
    await db.insert(userConnectors).values({
      id: connectorId,
      identifier: 'linear',
      isEnabled: true,
      mcpConnectionType: 'http',
      mcpServerUrl: 'https://mcp.example.com',
      name: 'Linear',
      sourceType: 'custom',
      status: 'connected',
      userId,
    });
    id = (
      await model.create({
        agentId,
        config: { arguments: {}, eventName: 'issue.created' },
        connectorId,
        kind: 'mcp_events',
        secret: 'whsec_test',
        status: 'active',
        topicId: scope.topicId,
        verification: { scheme: 'standard_webhooks' },
      })
    ).id;
    const event = (n: number) =>
      db.insert(signals).values({
        agentId,
        externalId: `${id}:${n}`,
        occurredAt: new Date(Date.UTC(2026, 11, 31, 8, 0, n)),
        payload: { issue: `issue-${n}` },
        scopeKey: `inbound-webhook:${id}`,
        source: 'mcp-events',
        type: 'issue.created',
        userId,
      });
    await event(1);
    await wake();
    await event(2);
    const joined = await wake();
    expect(joined).toMatchObject({ outcome: 'steered' });
    await nextModelCall('op-steer-1');
    const [message] = await db.select().from(messages).where(eq(messages.userId, userId));
    expect(message.content).toContain('issue-2');
    expect(message.metadata).toMatchObject({
      externalOrigin: { provider: 'mcp-events', resourceId: id },
      trigger: RequestTrigger.McpEvent,
    });

    // The run ends without reading the last batch, which said that events may be missing.
    await model.mergeState(id, { truncated: true });
    await event(3);
    const { check } = await wake();
    await finish('op-steer-1');
    expect(await wake({ check: check!.token, group: check!.group })).toEqual({
      outcome: 'processed',
    });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][0].prompt).toContain('truncated="true"');
    expect(execute.mock.calls[1][0].prompt).toContain('issue-3');
    expect(await statuses()).toEqual(['processed', 'processed', 'processed']);
  });

  it('wait for a run with other approval settings, and do not hand it anything', async () => {
    await call(1);
    await wake();
    state.value.userInterventionConfig = { allowList: [], approvalMode: 'auto-run' };
    await call(2);
    expect(await wake()).toEqual({ outcome: 'deferred' });
    expect((await redisService.steerQueue.snapshot(scope)).waiting).toEqual([]);
    expect(await statuses()).toEqual(['processed', 'pending']);
  });

  it('join only a run that reports to the same Channel', async () => {
    await db.delete(signals).where(eq(signals.userId, userId));
    await db.insert(topics).values({ agentId, id: scope.topicId, userId });
    await db.insert(agentOperations).values({
      agentId,
      id: 'op-user',
      status: 'running',
      topicId: scope.topicId,
      userId,
    });
    await seed({
      delivery: { channelId: 'chn' } as never,
      topicId: scope.topicId,
      topicMode: 'reuse',
    });
    await call(1, {});
    expect(await wake()).toEqual({ outcome: 'deferred' });
    expect((await redisService.steerQueue.snapshot(scope)).waiting).toEqual([]);

    // A run of its own takes the next call in, until the Channel is changed under it.
    await finish('op-user');
    expect(await wake()).toEqual({ outcome: 'processed' });
    state.value.userInterventionConfig = { ...policy, unattended: true };
    await call(2, {});
    expect(await wake()).toMatchObject({ outcome: 'steered' });
    const { config } = (await model.findById(id))!;
    await model.update(id, { config: { ...config, delivery: { channelId: 'other' } } } as never);
    await call(3, {});
    expect(await wake()).toEqual({ outcome: 'deferred' });

    // Nor may a webhook without a Channel speak in it, whatever its approval settings.
    state.value.userInterventionConfig = policy;
    await model.update(id, { config: { ...config, delivery: undefined } } as never);
    expect(await wake()).toEqual({ outcome: 'deferred' });
    const run = eq(agentOperations.id, `op-steer-${runs}`);
    await db.update(agentOperations).set({ metadata: {}, trigger: 'webhook' }).where(run);
    expect(await wake()).toEqual({ outcome: 'deferred' });
    // A person's run posts nowhere.
    await db.update(agentOperations).set({ trigger: 'chat' }).where(run);
    expect(await wake()).toMatchObject({ outcome: 'steered' });
  });

  it.each(['api', 'openapi', 'bot', 'channel', 'inbox', 'chat in the Topic of a Task'])(
    'wait for a run that can answer elsewhere or has tools of its caller (%s)',
    async (kind) => {
      const [trigger, ofTask] = kind.split(' in ');
      await db.delete(signals).where(eq(signals.userId, userId));
      await db.insert(topics).values({ agentId, id: scope.topicId, userId });
      await db.insert(agentOperations).values({
        agentId,
        id: 'op-caller',
        ...(ofTask && { metadata: { _hooks: [{ id: 'task-on-complete', type: 'onComplete' }] } }),
        status: 'running',
        topicId: scope.topicId,
        trigger,
        userId,
      });
      await seed({ topicId: scope.topicId, topicMode: 'reuse' });
      await call(1, {});
      expect(await wake()).toEqual({ outcome: 'deferred' });
      expect((await redisService.steerQueue.snapshot(scope)).waiting).toEqual([]);

      await finish('op-caller');
      expect(await wake()).toEqual({ outcome: 'processed' });
    },
  );

  it('count as delivered once a Go turn wrote them, while it still runs', async () => {
    const operationId = 'op_1798459200000_agt_a_tpc_b_go_0123456789abcdef0123456789abcdef';
    await seed({ topicId: scope.topicId, topicMode: 'reuse' });
    await db.insert(topics).values({ agentId, id: scope.topicId, userId });
    await db.insert(agentOperations).values({
      agentId,
      id: operationId,
      status: 'running',
      topicId: scope.topicId,
      userId,
    });
    await call(1, {});
    const { check } = await wake();
    const again = { check: check!.token, group: check!.group };
    expect(await wake(again)).toMatchObject({ outcome: 'steered' });

    await db.insert(messages).values({
      content: 'call-1',
      metadata: { turnLink: { queuedEntryIds: [`webhook-${check!.token}`] } } as never,
      role: 'user',
      topicId: scope.topicId,
      userId,
    });
    expect(await wake(again)).toEqual({ outcome: 'processed' });
    expect(await statuses()).toEqual(['processed']);
  });

  it('are held back once the run has five batches it did not read, and follow after it did', async () => {
    await call(1);
    await wake();
    for (let n = 2; n <= 6; n++) {
      await call(n);
      expect(await wake()).toMatchObject({ outcome: 'steered' });
    }
    const last = await call(7);
    const group = wakeGroupOf(genericKind as never, (await model.findById(id))!, last)!;
    expect(await wake({ group })).toEqual({ outcome: 'deferred' });
    await nextModelCall('op-steer-1');
    expect(await wake({ group })).toMatchObject({ outcome: 'steered' });
    expect((await statuses()).filter((status) => status === 'processed')).toHaveLength(6);
  });
});
