// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import type { ExecAgentResult, GenericWebhookConfig } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RunDelivery from '@/business/server/channel/runDelivery';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import type { NewSignal } from '@/database/schemas';
import {
  agentOperations,
  agents,
  signalDecisions,
  signals,
  topics,
  users,
  workspaces,
} from '@/database/schemas';
import { WebhookDeliveryServerRuntime } from '@/server/services/toolExecution/serverRuntimes/webhookDelivery';

import { listInboundWebhookDeliveries } from './deliveries';
import {
  WEBHOOK_ROUTE_TOOL_UNAVAILABLE,
  webhookBranchDigest,
  webhookRouteGrantKey,
} from './routeGrant';
import type { WebhookWakeDeps } from './waker';
import { buildWebhookBranchesInstruction, MAX_RUNS_PER_WAKE, wakeInboundWebhook } from './waker';

const boundary = vi.hoisted(() => ({
  canUse: vi.fn(),
  channelDeliveryAvailable: vi.fn(() => false),
  deliver: vi.fn<typeof RunDelivery.deliverWebhookRouteToChannel>(),
  posts: vi.fn(async () => new Map()),
  reportHook: vi.fn<typeof RunDelivery.createWebhookChannelReportHook>(),
  gateKeeper: {
    encrypt: async (value: string) => `cipher:${value}`,
    decrypt: async (value: string) => ({ plaintext: value.slice(7) }),
  },
  visibleChannels: vi.fn(async () => new Map()),
}));
vi.mock('@/business/server/channel/runDelivery', async (importOriginal) => {
  const original = await importOriginal<typeof RunDelivery>();
  return {
    ...original,
    CHANNEL_DELIVERY_INSTRUCTION: 'Post final answer to the Channel',
    createWebhookChannelReportHook: boundary.reportHook,
    deliverWebhookRouteToChannel: boundary.deliver,
    isChannelDeliveryAvailable: () => boundary.channelDeliveryAvailable(),
  };
});
vi.mock('@/business/server/channel/deliveryChannels', () => ({
  listWebhookDeliveryPosts: boundary.posts,
  visibleDeliveryChannels: boundary.visibleChannels,
}));
vi.mock('@/server/services/resourcePermission', () => ({
  canPerformResourceAction: boundary.canUse,
  getResourceMeta: async () => ({
    userId: 'generic-wake-user',
    visibility: 'public',
    workspaceId: 'generic-wake-ws',
  }),
}));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => boundary.gateKeeper },
}));

const db = await getTestDB();
const userId = 'generic-wake-user';
const agentId = 'generic-wake-agent';
const model = new InboundWebhookModel(db, userId, undefined, boundary.gateKeeper);
const execute = vi.fn<NonNullable<WebhookWakeDeps['execute']>>();
const intervention = vi.fn<NonNullable<WebhookWakeDeps['intervention']>>();
const deps = { execute, intervention };
let runs = 0;
const started = (topicId: string): ExecAgentResult => ({
  agentId,
  assistantMessageId: `assistant-${runs}`,
  autoStarted: true,
  createdAt: '2026-11-13T08:00:00Z',
  message: 'started',
  operationId: `op-${runs}`,
  status: 'running',
  success: true,
  timestamp: '2026-11-13T08:00:00Z',
  topicId,
  userMessageId: `user-${runs}`,
});

let id: string;
const seedWebhook = async (config: Partial<GenericWebhookConfig> = {}, name = 'CI alerts') => {
  id = (
    await model.create({
      agentId,
      config: { autoApprove: false, topicMode: 'new', ...config },
      instructions: 'Triage the failure',
      kind: 'generic',
      name,
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    })
  ).id;
};
let order = 0;
const seedSignal = async (threadKey?: string, patch: Partial<NewSignal> = {}) => {
  order++;
  const [row] = await db
    .insert(signals)
    .values({
      agentId,
      externalId: `${id}:call-${crypto.randomUUID()}`,
      metadata: { address: { webhookId: id, ...(threadKey ? { threadKey } : {}) } },
      occurredAt: new Date(Date.UTC(2026, 10, 13, 8, 0, order)),
      payload: { body: { n: order }, headers: {} },
      scopeKey: `inbound-webhook:${id}`,
      source: 'webhook',
      type: 'webhook',
      userId,
      ...patch,
    })
    .returning();
  return row;
};
const signalRows = () =>
  db
    .select()
    .from(signals)
    .where(eq(signals.scopeKey, `inbound-webhook:${id}`));

beforeEach(async () => {
  vi.clearAllMocks();
  runs = 0;
  order = 0;
  boundary.canUse.mockResolvedValue(true);
  boundary.channelDeliveryAvailable.mockReturnValue(false);
  boundary.reportHook.mockReset();
  boundary.visibleChannels.mockResolvedValue(new Map());
  vi.spyOn(console, 'error').mockImplementation(() => {});
  intervention.mockResolvedValue({ allowList: ['safe-read'], approvalMode: 'manual' });
  execute.mockImplementation(async (params) => {
    runs++;
    const topicId = params.appContext?.topicId ?? `topic-${runs}`;
    if (!params.appContext?.topicId)
      await db.insert(topics).values({
        agentId,
        id: topicId,
        metadata: params.webhookThread ? { webhook: params.webhookThread } : undefined,
        userId,
      });
    return started(topicId);
  });
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
});
afterEach(async () => {
  await db.delete(workspaces).where(eq(workspaces.id, 'generic-wake-ws'));
  await db.delete(users).where(eq(users.id, userId));
  vi.restoreAllMocks();
});

describe('generic webhook wakes', () => {
  it('runs the calls waiting without a thread together, once, in one new Topic', async () => {
    await seedWebhook();
    await seedSignal();
    await seedSignal();

    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0].prompt.match(/<event /g)).toHaveLength(2);
    for (const [params] of execute.mock.calls) {
      expect(params).toMatchObject({
        agentId,
        autoStart: true,
        externalOrigin: {
          kind: 'generic',
          label: 'CI alerts',
          provider: 'webhook',
          resourceId: id,
        },
        markTopicRunning: true,
        title: 'CI alerts',
        trigger: RequestTrigger.Webhook,
      });
      expect(params.appContext).toBeUndefined();
      expect(params.webhookThread).toBeUndefined();
      expect(params.prompt).toContain('<webhookEvent');
      expect(params.prompt).toContain('<instruction>Triage the failure</instruction>');
    }
    expect((await signalRows()).map((s) => s.status)).toEqual(['processed', 'processed']);
    const decisions = await db.select().from(signalDecisions);
    expect(decisions.map((d) => d.topicId)).toEqual(['topic-1', 'topic-1']);
    expect(decisions.map((d) => d.operationId)).toEqual(['op-1', 'op-1']);

    // A later call starts a Topic of its own again.
    await seedSignal();
    await wakeInboundWebhook(db, id, deps);
    expect(execute.mock.calls[1][0].appContext).toBeUndefined();
  });

  it('runs a thread in one Topic: a new one first, the same one afterwards', async () => {
    await seedWebhook();
    await seedSignal('ticket-42');
    await seedSignal('ticket-42');
    await wakeInboundWebhook(db, id, deps);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toMatchObject({
      title: 'CI alerts · ticket-42',
      webhookThread: { threadKey: 'ticket-42', webhookId: id },
    });
    expect(execute.mock.calls[0][0].prompt.match(/<event /g)).toHaveLength(2);

    await seedSignal('ticket-42');
    await wakeInboundWebhook(db, id, deps);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][0].appContext).toEqual({ topicId: 'topic-1' });
    expect(execute.mock.calls[1][0].webhookThread).toBeUndefined();
  });

  it('runs other threads while one thread waits for its busy Topic', async () => {
    await seedWebhook();
    await seedSignal('ticket-a');
    await wakeInboundWebhook(db, id, deps);
    // Thread A's Topic is now busy (e.g. waiting for an approval); a call for B arrives after A's.
    execute.mockClear();
    execute.mockImplementation(async (params) => {
      if (params.appContext?.topicId === 'topic-1')
        return { error: new Error('TopicStartReservationError: occupied') } as never;
      runs++;
      await db.insert(topics).values({
        agentId,
        id: `topic-${runs}`,
        metadata: params.webhookThread ? { webhook: params.webhookThread } : undefined,
        userId,
      });
      return started(`topic-${runs}`);
    });
    const waitingA = await seedSignal('ticket-a');
    const callB = await seedSignal('ticket-b');

    // B ran; A still waits, so the next wake is asked for (it backs off if A is still busy).
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'more' });

    expect(
      execute.mock.calls.map(([params]) => params.webhookThread?.threadKey ?? 'continued'),
    ).toEqual(['continued', 'ticket-b']);
    const rows = await signalRows();
    expect(rows.find((s) => s.id === waitingA.id)).toMatchObject({
      error: 'topic_busy',
      status: 'pending',
    });
    expect(rows.find((s) => s.id === callB.id)?.status).toBe('processed');
  });

  it('carries at most 20 calls of a thread per run and runs the rest next', async () => {
    await seedWebhook();
    for (let i = 0; i < 21; i++) await seedSignal('ticket-42');
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'more' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0][0].prompt.match(/<event /g)).toHaveLength(20);
    expect(execute.mock.calls[0][0].prompt).not.toContain('<omitted');
    expect(execute.mock.calls[1][0].prompt.match(/<event /g)).toHaveLength(1);
    expect(execute.mock.calls[1][0].appContext).toEqual({ topicId: 'topic-1' });
    expect((await signalRows()).every((s) => s.status === 'processed')).toBe(true);
  });

  it('keeps the backoff when every group it tried was busy', async () => {
    await seedWebhook();
    for (let i = 0; i < 3; i++) await seedSignal(`ticket-${i}`);
    execute.mockResolvedValue({
      error: new Error('TopicStartReservationError: occupied'),
    } as never);
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'deferred' });
    // Each busy thread was tried once; none started a run.
    expect(execute).toHaveBeenCalledTimes(3);
    expect((await signalRows()).every((s) => s.status === 'pending')).toBe(true);
  });

  it('leaves a thread alone while another wake holds one of its calls', async () => {
    await seedWebhook();
    // Another wake has claimed ticket-1's first call and may still be creating its Topic.
    const held = { inboundWebhookWake: { leaseUntil: Date.now() + 60_000, token: 'other' } };
    await seedSignal('ticket-1', {
      metadata: { address: { threadKey: 'ticket-1', webhookId: id }, extra: held },
    });
    const later = await seedSignal('ticket-1');
    const other = await seedSignal('ticket-2');

    await wakeInboundWebhook(db, id, deps);

    expect(execute.mock.calls.map(([params]) => params.webhookThread?.threadKey)).toEqual([
      'ticket-2',
    ]);
    const rows = await signalRows();
    expect(rows.find((s) => s.id === later.id)?.status).toBe('pending');
    expect(rows.find((s) => s.id === other.id)?.status).toBe('processed');
  });

  it('continues the topic its creator picked, and its own once that one is gone', async () => {
    await db.insert(topics).values({ agentId, id: 'picked', userId });
    await seedWebhook({ topicId: 'picked', topicMode: 'reuse' });
    await seedSignal();
    await wakeInboundWebhook(db, id, deps);
    expect(execute.mock.calls[0][0].appContext).toEqual({ topicId: 'picked' });
    expect(execute.mock.calls[0][0].webhookThread).toBeUndefined();

    await db.delete(topics).where(eq(topics.id, 'picked'));
    await seedSignal();
    await wakeInboundWebhook(db, id, deps);
    expect(execute.mock.calls[1][0].webhookThread).toEqual({ threadKey: '', webhookId: id });
  });

  it('puts every call of a reuse webhook in one shared Topic', async () => {
    await seedWebhook({ topicMode: 'reuse' });
    await seedSignal();
    await wakeInboundWebhook(db, id, deps);
    expect(execute.mock.calls[0][0].webhookThread).toEqual({ threadKey: '', webhookId: id });

    await seedSignal();
    await wakeInboundWebhook(db, id, deps);
    expect(execute.mock.calls[1][0].appContext).toEqual({ topicId: 'topic-1' });
  });

  it("keeps the user's approval settings, and auto-approve never becomes headless", async () => {
    await seedWebhook();
    await seedSignal();
    await wakeInboundWebhook(db, id, deps);
    expect(execute.mock.calls[0][0].userInterventionConfig).toEqual({
      allowList: ['safe-read'],
      approvalMode: 'manual',
    });

    await model.update(id, { config: { autoApprove: true, topicMode: 'new' } });
    await seedSignal();
    await wakeInboundWebhook(db, id, deps);
    expect(execute.mock.calls[1][0].userInterventionConfig).toEqual({
      allowList: ['safe-read'],
      approvalMode: 'auto-run',
    });
    for (const [params] of execute.mock.calls)
      expect(params.userInterventionConfig?.approvalMode).not.toBe('headless');
  });

  it('settles what was waiting when the webhook is paused, instead of running it', async () => {
    await seedWebhook();
    await seedSignal();
    await model.update(id, { status: 'paused' });
    await wakeInboundWebhook(db, id, deps);
    expect(execute).not.toHaveBeenCalled();
    expect(await signalRows()).toMatchObject([{ error: 'webhook_paused', status: 'ignored' }]);
  });

  it('starts one run per wake and asks to be woken again for the next thread', async () => {
    expect(MAX_RUNS_PER_WAKE).toBe(1);
    await seedWebhook();
    await seedSignal('ticket-a');
    await seedSignal('ticket-b');
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'more' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect((await signalRows()).filter((s) => s.status === 'pending')).toHaveLength(1);
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('stops at 30 runs in 10 minutes and records why', async () => {
    await seedWebhook();
    await seedSignal();
    await db.update(signals).set({ status: 'pending' });
    for (let i = 0; i < 30; i++) expect(await model.reserveWake(id)).toBeDefined();
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'capped' });
    expect(execute).not.toHaveBeenCalled();
    expect((await model.findById(id))?.lastError).toBe('wake_cap');
  });

  it('runs nothing as an owner who may no longer use the workspace agent', async () => {
    await db.insert(workspaces).values({
      id: 'generic-wake-ws',
      name: 'Team',
      primaryOwnerId: userId,
      slug: 'generic-wake-ws',
    });
    await db.insert(agents).values({ id: `${agentId}-ws`, userId, workspaceId: 'generic-wake-ws' });
    const teamModel = new InboundWebhookModel(db, userId, 'generic-wake-ws', boundary.gateKeeper);
    id = (
      await teamModel.create({
        agentId: `${agentId}-ws`,
        config: { autoApprove: true, topicMode: 'new' },
        kind: 'generic',
        name: 'Team hook',
        secret: 'token',
        status: 'active',
        verification: { scheme: 'bearer_token' },
      })
    ).id;
    await seedSignal(undefined, { agentId: `${agentId}-ws` });
    // e.g. removed from the workspace, or the agent's access level lowered.
    boundary.canUse.mockResolvedValue(false);

    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'ignored' });
    expect(execute).not.toHaveBeenCalled();
    expect(boundary.canUse).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'use', resourceId: `${agentId}-ws`, userId }),
    );
    expect(await signalRows()).toMatchObject([
      { error: 'owner_access_revoked', status: 'ignored' },
    ]);
    expect(await teamModel.findById(id)).toBeDefined();
  });

  it('removes the webhook once its agent is gone', async () => {
    await seedWebhook();
    await seedSignal();
    await db.delete(agents).where(eq(agents.id, agentId));
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'gone' });
    expect(await model.findById(id)).toBeUndefined();
  });

  it('reports a stored Channel delivery as unavailable instead of running it when channels are off', async () => {
    await seedWebhook({ autoApprove: true, delivery: { channelId: 'chn_1', threadId: 'cht_1' } });
    await seedSignal();

    // The slot defaults have no channels: a run would answer into nowhere while the event read as
    // delivered, so nothing runs and the webhook shows why.
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'failed' });
    expect(execute).not.toHaveBeenCalled();
    expect(await signalRows()).toMatchObject([{ error: 'channel_unavailable', status: 'failed' }]);
    expect((await model.findById(id))?.lastError).toBe('channel_unavailable');
  });

  it('runs a webhook without a Channel delivery with no report hook', async () => {
    await seedWebhook({ autoApprove: true });
    await seedSignal();

    await wakeInboundWebhook(db, id, deps);

    const [params] = execute.mock.calls[0];
    expect(params.hooks).toBeUndefined();
    expect(params.instructions).toBeUndefined();
    expect(params.additionalPluginIds).toBeUndefined();
    expect(params[webhookRouteGrantKey]).toBeUndefined();
    expect(params.userInterventionConfig).toEqual({
      allowList: ['safe-read'],
      approvalMode: 'auto-run',
    });
  });

  it('fails fast with channel_unavailable when Layer 2 routes are configured but channels are unavailable', async () => {
    await seedWebhook({
      autoApprove: true,
      routes: [{ channelId: 'chn_refund', id: 'rt_1', instructions: 'Refunds only' }],
    });
    await seedSignal();

    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'failed' });
    expect(execute).not.toHaveBeenCalled();
    expect(await signalRows()).toMatchObject([{ error: 'channel_unavailable', status: 'failed' }]);
    expect((await model.findById(id))?.lastError).toBe('channel_unavailable');
  });

  it('does not settle a batch as processed when the chosen run cannot deliver', async () => {
    boundary.channelDeliveryAvailable.mockReturnValue(true);
    await seedWebhook({ routes: [{ channelId: 'chn_1', id: 'rt_1', instructions: 'Refunds' }] });
    await seedSignal();
    execute.mockResolvedValueOnce({
      ...started('topic-1'),
      autoStarted: false,
      error: WEBHOOK_ROUTE_TOOL_UNAVAILABLE,
      success: false,
    });

    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'failed' });
    expect(await signalRows()).toMatchObject([{ error: 'channel_unavailable', status: 'failed' }]);
    expect((await model.findById(id))?.lastError).toBe('channel_unavailable');
  });

  it('wakes once for Layer 2 routes, injecting builtin-webhook-delivery and only active routes', async () => {
    boundary.channelDeliveryAvailable.mockReturnValue(true);
    boundary.visibleChannels.mockResolvedValue(
      new Map([
        ['chn_refund', { projectId: null, title: '用户申请退款' }],
        ['chn_bug', { projectId: null, title: '产品 Bug 反馈' }],
      ]),
    );
    await seedWebhook({
      delivery: { channelId: 'chn_refund' },
      routes: [
        { channelId: 'chn_refund', id: 'rt_refund', instructions: 'Only refund emails' },
        { channelId: 'chn_bug', id: 'rt_bug', instructions: 'Bug reports', threadId: 'cht_bug' },
        {
          channelId: 'chn_paused',
          enabled: false,
          id: 'rt_paused',
          instructions: 'Should not be injected',
        },
      ],
    });
    await seedSignal();

    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    expect(execute).toHaveBeenCalledTimes(1);

    const [params] = execute.mock.calls[0];
    expect(params.hooks).toBeUndefined();
    expect(boundary.reportHook).not.toHaveBeenCalled();
    expect(params.instructions).not.toContain('Post final answer');
    expect(params.additionalPluginIds).toEqual(['lobe-a2ui', 'builtin-webhook-delivery']);
    expect(params.userInterventionConfig).toEqual({
      allowList: ['safe-read'],
      approvalMode: 'manual',
      unattended: true,
    });
    expect(params[webhookRouteGrantKey]).toEqual({
      agentId,
      orderedBranches: true,
      requiresEventId: true,
      routeDigests: [
        webhookBranchDigest({
          condition: 'Only refund emails',
          id: 'rt_refund',
          targets: [{ channelId: 'chn_refund', id: 'rt_refund' }],
        }),
        webhookBranchDigest({
          condition: 'Bug reports',
          id: 'rt_bug',
          targets: [{ channelId: 'chn_bug', id: 'rt_bug', threadId: 'cht_bug' }],
        }),
        webhookBranchDigest({
          fallback: true,
          id: 'br_else',
          targets: [],
        }),
      ],
      userId,
      webhookId: id,
      workspaceId: null,
    });
    expect(params.instructions).toContain('<webhookBranches>');
    expect(params.instructions).toContain('id="rt_refund"');
    expect(params.instructions).toContain('channel="用户申请退款"');
    expect(params.instructions).toContain('id="rt_bug"');
    expect(params.instructions).toContain('threadId="cht_bug"');
    expect(params.instructions).not.toContain('rt_paused');
  });

  it.each([false, true])(
    'uses the fast completion hook for a single unconditional route (autoApprove=%s)',
    async (autoApprove) => {
      const hook = { handler: vi.fn(async () => {}), id: 'report', type: 'onComplete' as const };
      boundary.reportHook.mockReturnValue(hook);
      await seedWebhook({
        autoApprove,
        routes: [
          { channelId: 'chn_direct', id: 'rt_direct' },
          { channelId: 'chn_group', enabled: false, id: 'rt_1', instructions: 'Refunds' },
        ],
      });
      await seedSignal();

      expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
      const [params] = execute.mock.calls[0];
      expect(params.hooks).toEqual([hook]);
      expect(params.additionalPluginIds).toEqual(['lobe-a2ui']);
      expect(params.instructions).toBe('Post final answer to the Channel');
      expect(params[webhookRouteGrantKey]).toBeUndefined();
      expect(params.userInterventionConfig).toEqual({
        allowList: ['safe-read'],
        approvalMode: autoApprove ? 'auto-run' : 'manual',
        unattended: true,
      });
      const decisions = await db
        .select({ metadata: signalDecisions.metadata, outcome: signalDecisions.outcome })
        .from(signalDecisions)
        .where(eq(signalDecisions.scopeKey, `inbound-webhook:${id}`));
      expect(decisions).toMatchObject([
        { metadata: { extra: { deliveryPlan: 'direct' } }, outcome: 'wake' },
      ]);
    },
  );

  it('falls back to legacy delivery when a paused route targets the same Channel', async () => {
    const hook = { handler: vi.fn(async () => {}), id: 'report', type: 'onComplete' as const };
    boundary.reportHook.mockReturnValue(hook);
    await seedWebhook({
      delivery: { channelId: 'chn_direct' },
      routes: [{ channelId: 'chn_direct', enabled: false, id: 'rt_1', instructions: 'Refunds' }],
    });
    await seedSignal();

    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    const [params] = execute.mock.calls[0];
    expect(params.hooks).toEqual([hook]);
    expect(params.additionalPluginIds).toEqual(['lobe-a2ui']);
    expect(params.instructions).toBe('Post final answer to the Channel');
    expect(params[webhookRouteGrantKey]).toBeUndefined();
  });

  it('records the run-time deliveryPlan snapshot on wake decisions for topic and routed wakes', async () => {
    await seedWebhook({ autoApprove: true });
    await seedSignal();
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    expect(
      await db
        .select({ metadata: signalDecisions.metadata })
        .from(signalDecisions)
        .where(eq(signalDecisions.scopeKey, `inbound-webhook:${id}`)),
    ).toMatchObject([{ metadata: { extra: { deliveryPlan: 'topic' } } }]);

    boundary.channelDeliveryAvailable.mockReturnValue(true);
    await seedWebhook({
      routes: [{ channelId: 'chn_paid', id: 'rt_paid', instructions: 'Paid users only' }],
    });
    await seedSignal();
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    expect(
      await db
        .select({ metadata: signalDecisions.metadata })
        .from(signalDecisions)
        .where(eq(signalDecisions.scopeKey, `inbound-webhook:${id}`)),
    ).toMatchObject([{ metadata: { extra: { deliveryPlan: 'routes_conditional' } } }]);

    await seedWebhook({
      routes: [
        { channelId: 'chn_direct', id: 'rt_direct' },
        { channelId: 'chn_paid', id: 'rt_paid', instructions: 'Paid users only' },
      ],
    });
    await seedSignal();
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    expect(
      await db
        .select({ metadata: signalDecisions.metadata })
        .from(signalDecisions)
        .where(eq(signalDecisions.scopeKey, `inbound-webhook:${id}`)),
    ).toMatchObject([{ metadata: { extra: { deliveryPlan: 'routes_fallback' } } }]);

    await seedWebhook({
      routes: [
        { channelId: 'chn_direct', id: 'rt_direct' },
        { channelId: 'chn_group', id: 'rt_group' },
      ],
    });
    await seedSignal();
    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    expect(
      await db
        .select({ metadata: signalDecisions.metadata })
        .from(signalDecisions)
        .where(eq(signalDecisions.scopeKey, `inbound-webhook:${id}`)),
    ).toMatchObject([{ metadata: { extra: { deliveryPlan: 'routes_always' } } }]);
  });

  it('enforces exclusive single-branch selection per event with parallel multi-channel fan-out inside each branch', async () => {
    boundary.channelDeliveryAvailable.mockReturnValue(true);
    await seedWebhook({
      branches: [
        {
          condition: 'Paid users',
          id: 'br_paid',
          targets: [
            { channelId: 'chn_paid', id: 'tg_paid' },
            { channelId: 'chn_oncall', id: 'tg_oncall' },
          ],
        },
        {
          condition: 'Guest posts',
          id: 'br_blog',
          targets: [{ channelId: 'chn_blog', id: 'tg_blog' }],
        },
        {
          fallback: true,
          id: 'br_else',
          targets: [
            { channelId: 'chn_all', id: 'tg_all' },
            { channelId: 'chn_dm', id: 'tg_dm' },
          ],
        },
      ],
    });
    const match = await seedSignal();
    const miss = await seedSignal();
    const race = await seedSignal();
    await wakeInboundWebhook(db, id, deps);
    const [params] = execute.mock.calls[0];
    expect(params.instructions).toContain('mode="else"');
    const operationId = 'op-1';
    await db.insert(agentOperations).values({
      agentId,
      id: operationId,
      metadata: { webhookRouteGrant: { ...params[webhookRouteGrantKey], operationId } },
      status: 'running',
      trigger: RequestTrigger.Webhook,
      userId,
    });
    const runtime = new WebhookDeliveryServerRuntime({ agentId, db, operationId, userId });
    const post = (eventId: string, branchId: string) =>
      runtime.deliverToRoute({ branchId, content: 'Summary', eventId });
    const posted: { messageId: string }[] = [];
    boundary.deliver.mockImplementation(async (_, { route }) => {
      if (route.id === 'tg_paid') return { result: 'unavailable' };
      const messageId = `message-${route.id}`;
      posted.push({ messageId });
      return { messageId, result: 'posted' };
    });
    // Partial availability inside br_paid still delivers tg_oncall and locks match to br_paid
    expect((await post(match.id, 'br_paid')).success).toBe(true);
    expect((await post(match.id, 'br_else')).error?.type).toBe('route_not_allowed');
    expect((await post(match.id, 'br_blog')).error?.type).toBe('route_not_allowed');
    // miss takes br_else (fanning out to tg_all + tg_dm) and cannot subsequently take br_blog
    expect((await post(miss.id, 'br_else')).success).toBe(true);
    expect((await post(miss.id, 'br_blog')).success).toBe(false);
    expect((await post((await seedSignal()).id, 'br_else')).success).toBe(false);
    boundary.posts.mockResolvedValueOnce(new Map([[operationId, posted]]));
    const log = await listInboundWebhookDeliveries(db, (await model.findById(id))!);
    expect(log.items.find((entry) => entry.id === match.id)?.deliveredTo).toEqual([
      { messageId: 'message-tg_oncall' },
    ]);
    expect(log.items.find((entry) => entry.id === miss.id)?.deliveredTo).toEqual([
      { messageId: 'message-tg_all' },
      { messageId: 'message-tg_dm' },
    ]);
    // A viewer outside the direct Channel sees an opaque key instead of the stored message id.
    const redacted = posted.map((entry) =>
      entry.messageId === 'message-tg_dm' ? { channelId: null, messageId: 'opaque' } : entry,
    );
    boundary.posts.mockResolvedValueOnce(new Map([[operationId, redacted]]));
    const viewerLog = await listInboundWebhookDeliveries(
      db,
      (await model.findById(id))!,
      undefined,
      {
        userId: 'viewer',
      },
    );
    expect(viewerLog.items.find((entry) => entry.id === match.id)?.deliveredTo).toEqual([
      { messageId: 'message-tg_oncall' },
    ]);
    expect(viewerLog.items.find((entry) => entry.id === miss.id)?.deliveredTo).toMatchObject([
      { messageId: 'message-tg_all' },
      { channelId: null, messageId: expect.not.stringContaining('message-tg_dm') },
    ]);
    expect(viewerLog.items.find((entry) => entry.id === race.id)?.deliveredTo).toBeUndefined();
    const outcomes = await Promise.all([post(race.id, 'br_else'), post(race.id, 'br_blog')]);
    expect(outcomes.filter((outcome) => outcome.success)).toHaveLength(1);
    await db.delete(agentOperations).where(eq(agentOperations.id, operationId));
  });

  it('normalizes legacy always + conditional routes into ordered piecewise branches', async () => {
    boundary.channelDeliveryAvailable.mockReturnValue(true);
    boundary.visibleChannels.mockResolvedValue(
      new Map([
        ['chn_direct', { isDirect: true, projectId: null, title: 'Mail Bot' }],
        ['chn_paid', { projectId: null, title: 'Paid Issues' }],
      ]),
    );
    await seedWebhook({
      routes: [
        { channelId: 'chn_direct', id: 'rt_direct' },
        { channelId: 'chn_paid', id: 'rt_paid', instructions: 'Paid users only' },
      ],
    });
    await seedSignal();

    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    const [params] = execute.mock.calls[0];
    expect(params.hooks).toBeUndefined();
    expect(params.additionalPluginIds).toEqual(['lobe-a2ui', 'builtin-webhook-delivery']);
    expect(params.instructions).toContain('id="rt_paid"');
    expect(params.instructions).toContain('mode="if"');
    expect(params.instructions).toContain('id="rt_direct"');
    expect(params.instructions).toContain('mode="else"');
  });

  it.each([false, true])(
    'whitelists only the injected delivery tools (routes=%s)',
    async (route) => {
      boundary.channelDeliveryAvailable.mockReturnValue(true);
      boundary.reportHook.mockReturnValue({
        handler: vi.fn(async () => {}),
        id: 'report',
        type: 'onComplete',
      });
      intervention.mockResolvedValue({ allowList: ['safe-read'], approvalMode: 'allow-list' });
      await seedWebhook({
        delivery: { channelId: 'chn_direct' },
        ...(route && {
          routes: [{ channelId: 'chn_direct', id: 'rt_1', instructions: 'Refunds' }],
        }),
      });
      await seedSignal();

      expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
      expect(execute.mock.calls[0][0].userInterventionConfig).toEqual({
        allowList: [
          'safe-read',
          'lobe-a2ui/renderUI',
          'lobe-a2ui/readCardDocs',
          ...(route ? ['builtin-webhook-delivery/deliverToRoute'] : []),
        ],
        approvalMode: 'allow-list',
        unattended: true,
      });
    },
  );

  it('escapes XML special characters in buildWebhookBranchesInstruction', () => {
    const branchXml = buildWebhookBranchesInstruction([
      {
        condition: 'Tier == "Pro" & <urgent>',
        id: 'br_1',
        targets: [
          {
            channelId: 'chn_1',
            channelTitle: 'Support & <VIP>',
            id: 'tg_1',
            instructions: 'Format as <ticket> & tag',
          },
        ],
      },
    ]);
    expect(branchXml).toContain('condition="Tier == &quot;Pro&quot; &amp; &lt;urgent&gt;"');
    expect(branchXml).toContain('channel="Support &amp; &lt;VIP&gt;"');
    expect(branchXml).toContain('>Format as &lt;ticket&gt; &amp; tag</target>');
  });

  it('passes per-webhook model and provider to execAgent for LobeHub-harness agents', async () => {
    await seedWebhook({ model: 'gpt-5.4-mini', provider: 'openai' });
    await seedSignal();

    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toMatchObject({
      agentId,
      model: 'gpt-5.4-mini',
      provider: 'openai',
    });
  });

  it('ignores saved webhook model override if the agent was switched to a heterogeneous harness', async () => {
    await db
      .update(agents)
      .set({ agencyConfig: { heterogeneousProvider: { type: 'claude-code' } } })
      .where(eq(agents.id, agentId));
    await seedWebhook({ model: 'gpt-5.4-mini', provider: 'openai' });
    await seedSignal();

    expect(await wakeInboundWebhook(db, id, deps)).toEqual({ outcome: 'processed' });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0].model).toBeUndefined();
    expect(execute.mock.calls[0][0].provider).toBeUndefined();
  });
});
