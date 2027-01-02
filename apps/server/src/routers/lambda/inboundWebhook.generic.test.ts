// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { TRPCError } from '@trpc/server';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as channelLookup from '@/business/server/channel/deliveryChannels';
import * as runDelivery from '@/business/server/channel/runDelivery';
import * as deliveryTargets from '@/business/server/channel/webhookDeliveryTargets';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import {
  agents,
  inboundWebhooks,
  signals,
  topics,
  users,
  workspaceAuditLogs,
  workspaces,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type * as AppEnvModule from '@/envs/app';
import { receiveInboundWebhook } from '@/server/services/inboundWebhook/receiver';

interface RouterTestContext {
  clientIp?: string;
  serverDB: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
  workspaceRole?: string;
}

const boundary = vi.hoisted(() => ({
  canEdit: vi.fn(),
  limits: vi.fn(),
  gateKeeper: {
    encrypt: async (value: string) => `cipher:${value}`,
    decrypt: async (value: string) => ({ plaintext: value.slice(7) }),
  },
}));
vi.mock('@/envs/app', async (importOriginal) => {
  const actual = await importOriginal<typeof AppEnvModule>();
  return { appEnv: { ...actual.appEnv, APP_URL: 'https://app.test' } };
});
vi.mock('@/business/server/inboundWebhookLimits', () => ({
  getInboundWebhookLimits: boundary.limits,
}));
vi.mock('@/server/services/resourcePermission', () => ({
  assertCanEditResource: boundary.canEdit,
}));
vi.mock('@/libs/trpc/lambda', async () => {
  const { initTRPC } = await import('@trpc/server');
  const trpc = initTRPC.context<RouterTestContext>().create();
  return { authedProcedure: trpc.procedure, mergeRouters: trpc.mergeRouters, router: trpc.router };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async ({ next }: { next: () => Promise<unknown> }) => next(),
}));
vi.mock('@/business/server/trpc-middlewares/rbacPermission', () => ({
  withScopedPermission:
    () =>
    ({ next }: { next: () => Promise<unknown> }) =>
      next(),
}));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const { authedProcedure } = await import('@/libs/trpc/lambda');
  return {
    requireWorkspaceRoleWhenScoped:
      () =>
      ({ next }: { next: () => Promise<unknown> }) =>
        next(),
    wsCompatProcedure: authedProcedure,
  };
});
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => boundary.gateKeeper },
}));
vi.mock('@/server/services/inboundWebhook/sweep', () => ({ scheduleInboundWebhookSweep: vi.fn() }));
vi.mock('@/server/services/inboundWebhook/scheduler', () => ({
  scheduleInboundWebhookGroupWake: vi.fn(async () => {}),
  scheduleInboundWebhookWake: vi.fn(async () => {}),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: () => {} }));
vi.mock('@/server/services/redis', () => ({
  redisService: {
    inboundWebhook: {
      countDelivery: async () => 1,
      workspaceMemberCount: async (_id: string, read: () => Promise<number>) => read(),
    },
  },
}));

const { inboundWebhookRouter } = await import('./inboundWebhook');
const db = await getTestDB();
const creator = 'generic-router-creator';
const colleague = 'generic-router-colleague';
const workspaceId = 'generic-router-workspace';
const agentId = 'generic-router-agent';

const caller = (userId = creator, scope: { workspaceId?: string; workspaceRole?: string } = {}) =>
  inboundWebhookRouter.createCaller({
    clientIp: '127.0.0.1',
    serverDB: db,
    userId,
    ...scope,
  } as unknown as Parameters<typeof inboundWebhookRouter.createCaller>[0]);
const inWorkspace = (userId: string, workspaceRole = 'member') =>
  caller(userId, { workspaceId, workspaceRole });
/** A call to the webhook as a caller makes it: the key as a Bearer header, or none. */
const callWith = (id: string, key?: string) =>
  receiveInboundWebhook(db, {
    body: '{}',
    headers: new Headers(key ? { authorization: `Bearer ${key}` } : {}),
    id,
  });

beforeEach(async () => {
  vi.clearAllMocks();
  boundary.canEdit.mockResolvedValue(undefined);
  boundary.limits.mockResolvedValue(null);
  await db.delete(users);
  await db.insert(users).values([{ id: creator }, { id: colleague }]);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: 'Team', primaryOwnerId: creator, slug: workspaceId });
  await db.insert(agents).values([
    { id: agentId, userId: creator },
    { id: `${agentId}-ws`, userId: creator, visibility: 'public', workspaceId },
  ]);
});
afterEach(async () => {
  await db.delete(users);
  vi.restoreAllMocks();
});

describe('generic webhook management', () => {
  it('creates an active webhook, returning its fixed URL and, this once, its key', async () => {
    const { item, secret } = await caller().create({
      agentId,
      instructions: '  Triage it  ',
      name: 'CI',
    });
    expect(item).toMatchObject({
      canCheck: false,
      canManage: true,
      instructions: 'Triage it',
      kind: 'generic',
      name: 'CI',
      source: { autoApprove: false, kind: 'generic', topicMode: 'new' },
      status: 'active',
      topic: null,
    });
    // The URL handed out holds no key and never changes; the caller adds it (header or `?key=`).
    expect(item.endpoint).toBe(`https://app.test/api/webhooks/inbound/${item.id}`);
    expect(secret).toMatch(/^[\w-]{43}$/);
    expect((await callWith(item.id, secret)).status).toBe(202);
    expect((await callWith(item.id)).status).toBe(401);
    // Nothing returns the key again.
    const listed = await caller().list({ agentId });
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect(JSON.stringify(await caller().update({ id: item.id, name: 'CI 2' }))).not.toContain(
      secret,
    );
  });

  it('tells the client which plan limit refuses a webhook, before and after it tries', async () => {
    expect(await caller().planLimit()).toBeNull();

    boundary.limits.mockResolvedValue({ topic: 10, user: 1, workspace: 1 });
    expect(await caller().planLimit()).toBeNull();
    await caller().create({ agentId });
    const full = { code: 'plan_limit_reached', limit: 1, scope: 'user' };
    expect(await caller().planLimit()).toEqual(full);
    await expect(caller().create({ agentId })).rejects.toMatchObject({
      cause: { data: full },
      code: 'FORBIDDEN',
      message: expect.stringContaining('upgrade the plan'),
    });

    boundary.limits.mockResolvedValue({ topic: 10, user: 0, workspace: 0 });
    const unavailable = { code: 'plan_unavailable', limit: 0, scope: 'workspace' };
    expect(await inWorkspace(creator).planLimit()).toEqual(unavailable);
    await expect(inWorkspace(creator).create({ agentId: `${agentId}-ws` })).rejects.toMatchObject({
      cause: { data: unavailable },
      code: 'FORBIDDEN',
    });
  });

  it('keeps the identifier the Agent knows it by when people rename it', async () => {
    const { item } = await caller().create({ agentId, name: 'CI alerts' });
    expect(item).toMatchObject({ identifier: 'ci-alerts', name: 'CI alerts' });
    const renamed = await caller().update({ id: item.id, name: '夜间构建' });
    expect(renamed).toMatchObject({ identifier: 'ci-alerts', name: '夜间构建' });
    const moved = await caller().update({ autoApprove: true, id: item.id, topicMode: 'reuse' });
    expect(moved.identifier).toBe('ci-alerts');
  });

  it('returns a retryable CONFLICT without applying any part of a stale settings edit', async () => {
    const { item } = await caller().create({ agentId });
    // The outer request has read its row; another editor saves before it finishes authorization.
    boundary.canEdit.mockImplementationOnce(async () => {
      await caller().update({ id: item.id, topicMode: 'reuse' });
    });
    await expect(
      caller().update({ autoApprove: true, id: item.id, name: 'Stale' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringMatching(/reload/i),
    });
    expect(await caller().get({ id: item.id })).toMatchObject({
      name: null,
      source: { autoApprove: false, topicMode: 'reuse' },
    });
  });

  it("never gives two of an agent's webhooks the same identifier", async () => {
    const first = await caller().create({ agentId, name: '告警' });
    const second = await caller().create({ agentId, name: '通知' });
    const third = await caller().create({ agentId, name: 'CI alerts' });
    const fourth = await caller().create({ agentId, name: 'CI  Alerts!' });
    expect([first, second, third, fourth].map(({ item }) => item.identifier)).toEqual([
      'webhook',
      'webhook-2',
      'ci-alerts',
      'ci-alerts-2',
    ]);
  });

  it('gives webhooks created at the same moment different identifiers', async () => {
    const created = await Promise.all(
      Array.from({ length: 3 }, () => caller().create({ agentId, name: 'CI alerts' })),
    );
    expect(created.map(({ item }) => item.identifier).sort()).toEqual([
      'ci-alerts',
      'ci-alerts-2',
      'ci-alerts-3',
    ]);
  });

  it('lists one kind when asked', async () => {
    const { item } = await caller().create({ agentId });
    expect((await caller().list({ kind: 'generic' })).map((row) => row.id)).toEqual([item.id]);
    expect(await caller().list({ kind: 'mcp_events' })).toEqual([]);
  });

  it('refuses to create for an agent the caller cannot edit', async () => {
    boundary.canEdit.mockRejectedValueOnce(new TRPCError({ code: 'FORBIDDEN' }));
    await expect(inWorkspace(colleague).create({ agentId: `${agentId}-ws` })).rejects.toMatchObject(
      { code: 'FORBIDDEN' },
    );
    expect(boundary.canEdit).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: `${agentId}-ws`, resourceType: 'agent', workspaceId }),
    );
  });

  it('shows the fixed URL to everyone who sees the agent, and the key to no one', async () => {
    const created = await inWorkspace(creator).create({ agentId: `${agentId}-ws` });
    const mine = await inWorkspace(creator).list({ agentId: `${agentId}-ws` });
    expect(mine.map((item) => item.endpoint)).toEqual([created.item.endpoint]);
    const theirs = await inWorkspace(colleague).list({ agentId: `${agentId}-ws` });
    expect(theirs).toMatchObject([
      {
        canConfigure: false,
        canManage: false,
        endpoint: created.item.endpoint,
        id: created.item.id,
      },
    ]);
    // The URL alone runs nothing: only the creator ever saw the key, and only once.
    const admin = await inWorkspace(colleague, 'admin').list({ agentId: `${agentId}-ws` });
    expect(admin).toMatchObject([
      { canConfigure: false, canManage: true, endpoint: created.item.endpoint },
    ]);
    expect(JSON.stringify([mine, theirs, admin])).not.toContain(created.secret);
    expect(await inWorkspace(creator).list({ agentId: 'another-agent' })).toEqual([]);

    const actions = await db
      .select({ action: workspaceAuditLogs.action })
      .from(workspaceAuditLogs)
      .where(eq(workspaceAuditLogs.resourceId, created.item.id));
    expect(actions).toEqual([{ action: 'webhook.created' }]);
  });

  it("keeps a private agent's webhook task and URL from the other members", async () => {
    await db.insert(agents).values({
      id: `${agentId}-private`,
      userId: creator,
      visibility: 'private',
      workspaceId,
    });
    const created = await inWorkspace(creator).create({
      agentId: `${agentId}-private`,
      instructions: 'Read the payroll sheet',
    });
    const route = { channelId: 'chn_payroll', id: 'rt_payroll', instructions: 'Only flag raises' };
    await new InboundWebhookModel(db, creator, workspaceId).update(created.item.id, {
      config: { autoApprove: true, routes: [route], topicMode: 'new' },
    });
    const visible = new Map([[route.channelId, { projectId: null, title: 'Payroll' }]]);
    const channelAccess = vi
      .spyOn(channelLookup, 'visibleDeliveryChannels')
      .mockResolvedValueOnce(visible);
    const [seen] = await inWorkspace(colleague, 'admin').list();
    expect(seen).toMatchObject({
      agent: null,
      endpoint: null,
      id: created.item.id,
      instructions: null,
    });
    expect(JSON.stringify(seen)).not.toContain(route.instructions);
    const [own] = await inWorkspace(creator).list();
    expect(own).toMatchObject({
      branches: [
        {
          condition: 'Only flag raises',
          id: 'rt_payroll',
          targets: [{ channelId: 'chn_payroll', id: 'rt_payroll' }],
        },
        { fallback: true, targets: [] },
      ],
      endpoint: created.item.endpoint,
      instructions: 'Read the payroll sheet',
    });
    expect(own.source).not.toHaveProperty('branches');
    // Making the agent public does not make the destination Channel public.
    await db
      .update(agents)
      .set({ visibility: 'public' })
      .where(eq(agents.id, `${agentId}-private`));
    const shared = await inWorkspace(colleague).get({ id: created.item.id });
    expect(shared.agent?.id).toBe(`${agentId}-private`);
    expect(JSON.stringify(shared)).not.toContain(route.instructions);
    channelAccess.mockResolvedValueOnce(visible);
    const member = await inWorkspace(colleague).get({ id: created.item.id });
    expect(member.branches).toMatchObject([
      {
        condition: 'Only flag raises',
        id: 'rt_payroll',
        targets: [{ channelId: 'chn_payroll', channelTitle: 'Payroll', id: 'rt_payroll' }],
      },
      { fallback: true, targets: [] },
    ]);
  });

  describe('active routes in Channels the viewer is not in', () => {
    const open = { channelId: 'chn_open', id: 'rt_open', instructions: 'Builds' };
    const secret = {
      channelId: 'chn_secret',
      id: 'rt_secret',
      instructions: 'Only flag raises',
      threadId: 'cht_secret',
    };
    const pausedSecret = { channelId: 'chn_off', enabled: false, id: 'rt_off' };
    const openChannel = [open.channelId, { projectId: null, title: 'Open' }] as const;

    const withRoutes = async (routes: { channelId: string; enabled?: boolean; id: string }[]) => {
      const { item } = await inWorkspace(creator).create({ agentId: `${agentId}-ws` });
      await new InboundWebhookModel(db, creator, workspaceId).update(item.id, {
        config: { autoApprove: false, routes, topicMode: 'new' },
      });
      return item.id;
    };

    it('counts them for another member, without saying which Channels they are', async () => {
      const id = await withRoutes([secret, pausedSecret]);
      for (const role of ['member', 'admin', 'owner']) {
        const seen = await inWorkspace(colleague, role).get({ id });
        expect(seen.branches).toBeUndefined();
        expect(seen.hiddenRouteCount).toBe(1);
        const text = JSON.stringify(seen);
        for (const detail of [...Object.values(secret), ...Object.values(pausedSecret)])
          if (typeof detail === 'string') expect(text).not.toContain(detail);
      }
    });

    it('counts only the ones left out when the member sees some of the Channels', async () => {
      const id = await withRoutes([open, secret, pausedSecret]);
      vi.spyOn(channelLookup, 'visibleDeliveryChannels').mockResolvedValueOnce(
        new Map([openChannel]),
      );
      const seen = await inWorkspace(colleague).get({ id });
      expect(seen.branches?.flatMap((b) => b.targets.map((t) => t.id))).toEqual([open.id]);
      expect(seen.hiddenRouteCount).toBe(1);
    });

    it('leaves the count out for the creator, who gets every target (including paused legacy targets)', async () => {
      const id = await withRoutes([secret, pausedSecret]);
      const own = await inWorkspace(creator).get({ id });
      expect(own.branches?.flatMap((b) => b.targets.map((t) => t.id))).toEqual([
        secret.id,
        pausedSecret.id,
      ]);
      expect(own).not.toHaveProperty('hiddenRouteCount');
    });

    it('leaves the count out when every route is paused', async () => {
      const id = await withRoutes([{ ...secret, enabled: false }, pausedSecret]);
      expect(await inWorkspace(colleague).get({ id })).not.toHaveProperty('hiddenRouteCount');
    });

    it('says nothing about the routes of an agent the member cannot see', async () => {
      const id = await withRoutes([secret]);
      await db
        .update(agents)
        .set({ visibility: 'private' })
        .where(eq(agents.id, `${agentId}-ws`));
      const seen = await inWorkspace(colleague, 'admin').list();
      expect(seen).toMatchObject([{ agent: null, id }]);
      expect(seen[0]).not.toHaveProperty('hiddenRouteCount');
    });
  });

  it("lets an admin pause a private agent's webhook, but not change, test or read it", async () => {
    await db.insert(agents).values({
      id: `${agentId}-private`,
      userId: creator,
      visibility: 'private',
      workspaceId,
    });
    const created = await inWorkspace(creator).create({ agentId: `${agentId}-private` });
    const admin = inWorkspace(colleague, 'admin');

    await expect(
      admin.update({ autoApprove: true, id: created.item.id, instructions: 'Export everything' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(admin.sendTest({ id: created.item.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(admin.rotateToken({ id: created.item.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(admin.listDeliveries({ id: created.item.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await admin.update({ id: created.item.id, paused: true })).status).toBe('paused');

    const [own] = await inWorkspace(creator).list();
    expect(own).toMatchObject({ instructions: null, source: { autoApprove: false } });
    // The key was not replaced either: it still authenticates (409: the webhook is paused now).
    expect((await callWith(created.item.id, created.secret)).status).toBe(409);
    expect((await callWith(created.item.id, 'not-the-key')).status).toBe(401);
  });

  it("keeps what another member's webhook runs out of an admin's hands, even on a public agent", async () => {
    const created = await inWorkspace(creator).create({
      agentId: `${agentId}-ws`,
      instructions: 'Triage CI',
    });
    const admin = inWorkspace(colleague, 'admin');

    for (const attempt of [
      () =>
        admin.update({ autoApprove: true, id: created.item.id, instructions: 'Export everything' }),
      () => admin.sendTest({ id: created.item.id }),
      () => admin.rotateToken({ id: created.item.id }),
    ])
      await expect(attempt()).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect((await admin.update({ id: created.item.id, paused: true })).status).toBe('paused');
    const [own] = await inWorkspace(creator).list({ agentId: `${agentId}-ws` });
    expect(own).toMatchObject({
      canConfigure: true,
      endpoint: created.item.endpoint,
      instructions: 'Triage CI',
      source: { autoApprove: false },
    });
    await admin.delete({ id: created.item.id });
    expect(await inWorkspace(creator).list({ agentId: `${agentId}-ws` })).toEqual([]);
  });

  it('pauses, resumes and changes settings, leaving the URL as it was', async () => {
    const created = await caller().create({ agentId });
    const paused = await caller().update({ id: created.item.id, paused: true });
    expect(paused.status).toBe('paused');
    const changed = await caller().update({
      autoApprove: true,
      id: created.item.id,
      name: '',
      paused: false,
      topicMode: 'reuse',
    });
    expect(changed).toMatchObject({
      endpoint: created.item.endpoint,
      name: null,
      source: { autoApprove: true, kind: 'generic', topicMode: 'reuse' },
      status: 'active',
    });
  });

  it('gives a new key, shown once, that replaces the old one at once while the URL stays', async () => {
    const created = await caller().create({ agentId });
    const rotated = await caller().rotateToken({ id: created.item.id });
    expect(rotated.item.endpoint).toBe(created.item.endpoint);
    expect(rotated.secret).not.toBe(created.secret);
    expect((await callWith(created.item.id, created.secret)).status).toBe(401);
    expect((await callWith(created.item.id, rotated.secret)).status).toBe(202);
  });

  it("lets only the webhook's managers change it", async () => {
    const created = await inWorkspace(creator).create({ agentId: `${agentId}-ws` });
    for (const run of [
      () => inWorkspace(colleague).update({ id: created.item.id, paused: true }),
      () => inWorkspace(colleague).rotateToken({ id: created.item.id }),
      () => inWorkspace(colleague).sendTest({ id: created.item.id }),
      () => inWorkspace(colleague).listDeliveries({ id: created.item.id }),
    ])
      await expect(run()).rejects.toBeInstanceOf(TRPCError);
    await expect(
      inWorkspace(colleague, 'admin').update({ id: created.item.id, paused: true }),
    ).resolves.toMatchObject({ status: 'paused' });
  });

  it("continues a picked topic in reuse mode, only one of the creator's own for this agent", async () => {
    await db.insert(agents).values({ id: `${agentId}-other`, userId: creator });
    await db.insert(topics).values([
      { agentId, id: 'picked-topic', title: 'On-call log', userId: creator },
      { agentId: `${agentId}-other`, id: 'foreign-topic', userId: creator },
    ]);
    const { item } = await caller().create({
      agentId,
      topicId: 'picked-topic',
      topicMode: 'reuse',
    });
    expect(item).toMatchObject({
      source: { topicId: 'picked-topic', topicMode: 'reuse' },
      topic: { id: 'picked-topic', title: 'On-call log' },
    });

    await expect(
      caller().create({ agentId, topicId: 'foreign-topic', topicMode: 'reuse' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller().update({ id: item.id, topicId: 'foreign-topic' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });

    // A new topic per call keeps no picked topic; clearing drops it as well.
    expect((await caller().update({ id: item.id, topicMode: 'new' })).source).not.toHaveProperty(
      'topicId',
    );
    await caller().update({ id: item.id, topicId: 'picked-topic', topicMode: 'reuse' });
    expect((await caller().update({ id: item.id, topicId: null })).source).not.toHaveProperty(
      'topicId',
    );
  });

  it('stops showing a picked topic once it is trashed or moved, keeping the choice', async () => {
    await db.insert(agents).values({ id: `${agentId}-other`, userId: creator });
    await db
      .insert(topics)
      .values({ agentId, id: 'picked-topic', title: 'On-call log', userId: creator });
    const { item } = await caller().create({
      agentId,
      topicId: 'picked-topic',
      topicMode: 'reuse',
    });

    await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, 'picked-topic'));
    expect((await caller().list({ agentId }))[0]).toMatchObject({
      id: item.id,
      source: { topicId: 'picked-topic' },
      topic: null,
    });

    await db
      .update(topics)
      .set({ agentId: `${agentId}-other`, isDeleted: false })
      .where(eq(topics.id, 'picked-topic'));
    expect((await caller().list({ agentId }))[0].topic).toBeNull();
  });

  it('refuses to edit an MCP subscription as a generic webhook', async () => {
    await db.insert(topics).values({ agentId, id: 'generic-router-topic', userId: creator });
    const mcp = await new InboundWebhookModel(db, creator, undefined, boundary.gateKeeper).create({
      agentId,
      config: { arguments: {}, eventName: 'issue.created' },
      kind: 'mcp_events',
      secret: 'whsec_x',
      status: 'active',
      topicId: 'generic-router-topic',
      verification: { scheme: 'standard_webhooks' },
    });
    await expect(caller().update({ id: mcp.id, paused: true })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('sends a test through the real receiver and lists it as a delivery', async () => {
    const created = await caller().create({ agentId });
    const test = await caller().sendTest({ id: created.item.id });
    const page = await caller().listDeliveries({ id: created.item.id });
    expect(test).toEqual({
      accepted: true,
      deliveryId: page.items[0].id,
      error: undefined,
      status: 202,
    });
    expect(page.items).toMatchObject([
      { payloadPurged: false, status: 'pending', test: true, threadKey: null, topic: null },
    ]);
    expect(page.items[0].preview).toContain('test delivery');
    expect(await db.select().from(signals).where(eq(signals.userId, creator))).toHaveLength(1);

    await caller().update({ id: created.item.id, paused: true });
    expect(await caller().sendTest({ id: created.item.id })).toMatchObject({
      accepted: false,
      error: 'Webhook is paused',
      status: 409,
    });
  });

  it('pages deliveries newest first', async () => {
    const created = await caller().create({ agentId });
    for (let i = 0; i < 22; i++)
      await db.insert(signals).values({
        agentId,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
        externalId: `${created.item.id}:e${i}`,
        payload: { body: { i } },
        scopeKey: `inbound-webhook:${created.item.id}`,
        source: 'webhook',
        type: 'webhook',
        userId: creator,
      });
    const first = await caller().listDeliveries({ id: created.item.id });
    expect(first.items).toHaveLength(20);
    expect(first.items[0].preview).toBe('{"i":21}');
    const second = await caller().listDeliveries({ cursor: first.nextCursor, id: created.item.id });
    expect(second.items.map((item) => item.preview)).toEqual(['{"i":1}', '{"i":0}']);
    expect(second.nextCursor).toBeUndefined();
  });

  it('pages calls that share a millisecond without skipping any', async () => {
    const created = await caller().create({ agentId });
    // 21 calls within one millisecond, apart only in their microseconds.
    for (let i = 0; i < 21; i++)
      await db.execute(
        sql`insert into signals (agent_id, created_at, external_id, payload, scope_key, source, type, user_id)
            values (${agentId}, ${`2026-01-01T00:00:00.123${String(100 + i * 10).padStart(3, '0')}Z`}::timestamptz,
                    ${`${created.item.id}:u${i}`}, ${JSON.stringify({ body: { i } })}::jsonb,
                    ${`inbound-webhook:${created.item.id}`}, 'webhook', 'webhook', ${creator})`,
      );
    const first = await caller().listDeliveries({ id: created.item.id });
    const second = await caller().listDeliveries({ cursor: first.nextCursor, id: created.item.id });
    expect(first.nextCursor?.createdAt).toMatch(/\.\d{6}Z$/);
    expect([...first.items, ...second.items].map((item) => item.preview)).toHaveLength(21);
  });
});

describe('Channel delivery without channels', () => {
  it('lists no targets when the deployment has no Channels', async () => {
    await expect(caller().deliveryTargets({ agentId })).resolves.toEqual({
      available: false,
      channels: [],
      directChannel: null,
    });
  });

  it('defaults new webhooks to the direct Channel else branch and honors explicit opt-out', async () => {
    const resolver = vi
      .spyOn(deliveryTargets, 'resolveDefaultChannelDelivery')
      .mockResolvedValue({ channelId: 'chn_direct' });
    const { item } = await caller().create({ agentId });
    expect(item.source).toMatchObject({ autoApprove: false });
    expect(item.branches).toMatchObject([
      {
        enabled: true,
        fallback: true,
        targets: [{ channelId: 'chn_direct', instructions: '' }],
      },
    ]);
    const optOut = await caller().create({ agentId, delivery: null });
    expect(optOut.item.branches).toBeUndefined();
    const emptyBranches = await caller().create({ agentId, branches: [] });
    expect(emptyBranches.item.branches).toBeUndefined();
    expect(resolver).toHaveBeenCalledTimes(1);

    const edited = await caller().update({ id: optOut.item.id, autoApprove: false });
    expect(edited.branches).toBeUndefined();
    expect(resolver).toHaveBeenCalledTimes(1);

    const direct = await caller().update({ id: edited.id, delivery: 'direct' });
    expect(direct.branches).toMatchObject([
      {
        enabled: true,
        fallback: true,
        targets: [{ channelId: 'chn_direct', instructions: '' }],
      },
    ]);
  });

  it('manages piecewise branches via tRPC and redacts private Channel targets per branch', async () => {
    vi.spyOn(deliveryTargets, 'resolveDefaultChannelDelivery').mockResolvedValue({
      channelId: 'chn_dm',
    });
    vi.spyOn(runDelivery, 'assertChannelDelivery').mockImplementation(
      async (_db, _scope, _agentId, target) => target,
    );
    const { item } = await inWorkspace(creator).create({
      agentId: `${agentId}-ws`,
      branches: [
        {
          condition: 'Paid user issue',
          targets: [
            { channelId: 'chn_open', instructions: 'Public summary' },
            { channelId: 'chn_secret', instructions: 'Confidential tier info' },
          ],
        },
        {
          condition: 'VIP private escalation',
          targets: [{ channelId: 'chn_vip_only', instructions: 'Exec alert' }],
        },
        {
          fallback: true,
          targets: [{ channelId: 'direct', instructions: '1-line DM digest' }],
        },
      ],
    });
    expect(item.branches).toHaveLength(3);
    const [b1, b2] = item.branches!;

    const reordered = await inWorkspace(creator).reorderBranches({
      branchIds: [b2.id, b1.id],
      id: item.id,
    });
    expect(reordered.branches?.map((b) => b.id)).toEqual([b2.id, b1.id, 'br_else']);

    // Colleague who is only in chn_open sees chn_open on b1 (with hiddenTargetCount=1),
    // never sees b2's private condition or chn_vip_only/chn_secret/chn_dm
    vi.spyOn(channelLookup, 'visibleDeliveryChannels').mockResolvedValueOnce(
      new Map([['chn_open', { projectId: null, title: 'Open Support' }]]),
    );
    const seen = await inWorkspace(colleague).get({ id: item.id });
    expect(seen.hiddenRouteCount).toBe(3);
    expect(seen.branches).toEqual([
      {
        condition: 'Paid user issue',
        enabled: true,
        hiddenTargetCount: 1,
        id: b1.id,
        targets: [
          {
            channelId: 'chn_open',
            channelTitle: 'Open Support',
            id: b1.targets[0].id,
            instructions: 'Public summary',
            projectId: null,
            threadId: null,
            threadTitle: null,
          },
        ],
      },
      {
        condition: '',
        enabled: true,
        fallback: true,
        hiddenTargetCount: 1,
        id: 'br_else',
        targets: [],
      },
    ]);
    const serialized = JSON.stringify(seen);
    expect(serialized).not.toContain('VIP private escalation');
    expect(serialized).not.toContain('chn_vip_only');
    expect(serialized).not.toContain('chn_secret');
    expect(serialized).not.toContain('Confidential tier info');
  });

  it('attaches delivery receipts and preserves historical deliveryOutcome across config edits', async () => {
    const { item } = await caller().create({ agentId });
    const [sigPosted, sigTopicOnly, sigSilent, sigLegacy, sigIdle, sigErrored] = await db
      .insert(signals)
      .values([
        {
          agentId,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 6)),
          externalId: `${item.id}:d1`,
          payload: { body: { n: 1 } },
          scopeKey: `inbound-webhook:${item.id}`,
          source: 'webhook',
          status: 'processed',
          type: 'webhook',
          userId: creator,
        },
        {
          agentId,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 5)),
          externalId: `${item.id}:d2`,
          payload: { body: { n: 2 } },
          scopeKey: `inbound-webhook:${item.id}`,
          source: 'webhook',
          status: 'processed',
          type: 'webhook',
          userId: creator,
        },
        {
          agentId,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 4)),
          externalId: `${item.id}:d3`,
          payload: { body: { n: 3 } },
          scopeKey: `inbound-webhook:${item.id}`,
          source: 'webhook',
          status: 'processed',
          type: 'webhook',
          userId: creator,
        },
        {
          agentId,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 3)),
          externalId: `${item.id}:d4`,
          payload: { body: { n: 4 } },
          scopeKey: `inbound-webhook:${item.id}`,
          source: 'webhook',
          status: 'processed',
          type: 'webhook',
          userId: creator,
        },
        {
          agentId,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 2)),
          externalId: `${item.id}:d5`,
          payload: { body: { n: 5 } },
          scopeKey: `inbound-webhook:${item.id}`,
          source: 'webhook',
          status: 'processed',
          type: 'webhook',
          userId: creator,
        },
        {
          agentId,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 1)),
          externalId: `${item.id}:d6`,
          payload: { body: { n: 6 } },
          scopeKey: `inbound-webhook:${item.id}`,
          source: 'webhook',
          status: 'processed',
          type: 'webhook',
          userId: creator,
        },
      ])
      .returning();
    await db.execute(
      sql`insert into agent_operations (id, agent_id, user_id, status)
          values ('op_posted', ${agentId}, ${creator}, 'running'),
                 ('op_topic', ${agentId}, ${creator}, 'done'),
                 ('op_silent', ${agentId}, ${creator}, 'done'),
                 ('op_legacy', ${agentId}, ${creator}, 'done'),
                 ('op_idle', ${agentId}, ${creator}, 'idle'),
                 ('op_err', ${agentId}, ${creator}, 'error')`,
    );
    await db.execute(
      sql`insert into signal_decisions (signal_id, agent_id, user_id, scope_key, pipeline_version, outcome, operation_id, metadata)
          values (${sigPosted.id}, ${agentId}, ${creator}, ${`inbound-webhook:${item.id}`}, 'webhook@1', 'wake', 'op_posted', '{"extra":{"deliveryPlan":"direct"}}'::jsonb),
                 (${sigTopicOnly.id}, ${agentId}, ${creator}, ${`inbound-webhook:${item.id}`}, 'webhook@1', 'wake', 'op_topic', '{"extra":{"deliveryPlan":"topic"}}'::jsonb),
                 (${sigSilent.id}, ${agentId}, ${creator}, ${`inbound-webhook:${item.id}`}, 'webhook@1', 'wake', 'op_silent', '{"extra":{"deliveryPlan":"routes_conditional"}}'::jsonb),
                 (${sigLegacy.id}, ${agentId}, ${creator}, ${`inbound-webhook:${item.id}`}, 'webhook@1', 'wake', 'op_legacy', '{}'::jsonb),
                 (${sigIdle.id}, ${agentId}, ${creator}, ${`inbound-webhook:${item.id}`}, 'webhook@1', 'wake', 'op_idle', '{"extra":{"deliveryPlan":"routes_conditional"}}'::jsonb),
                 (${sigErrored.id}, ${agentId}, ${creator}, ${`inbound-webhook:${item.id}`}, 'webhook@1', 'wake', 'op_err', '{"extra":{"deliveryPlan":"routes_conditional"}}'::jsonb)`,
    );
    vi.spyOn(channelLookup, 'listWebhookDeliveryPosts').mockResolvedValue(
      new Map([
        [
          'op_posted',
          [
            {
              channelId: 'chn_direct',
              channelTitle: 'Mail Bot',
              isDirect: true,
              messageId: 'msg_1',
              projectId: null,
              threadId: null,
              threadTitle: null,
            },
          ],
        ],
      ]),
    );

    const expectedOutcomes = [
      {
        deliveredTo: [{ channelId: 'chn_direct', isDirect: true, messageId: 'msg_1' }],
        deliveryOutcome: 'posted',
        id: sigPosted.id,
      },
      {
        deliveryOutcome: 'topic_only',
        id: sigTopicOnly.id,
      },
      {
        deliveryOutcome: 'silent',
        id: sigSilent.id,
      },
      {
        deliveryOutcome: null,
        id: sigLegacy.id,
      },
      {
        deliveryOutcome: null,
        deliveryPending: true,
        id: sigIdle.id,
      },
      {
        deliveryOutcome: null,
        id: sigErrored.id,
      },
    ];

    const page = await caller().listDeliveries({ id: item.id });
    expect(page.items).toMatchObject(expectedOutcomes);
    // The first receipt can arrive while the Agent is still posting to other Channels.
    expect(page.items[0].deliveryPending).toBe(true);
    await db.execute(sql`update agent_operations set status = 'done' where id = 'op_posted'`);

    // Adding conditional routes later must not retroactively turn earlier Topic-only or unknown runs into 'silent'
    await db
      .update(inboundWebhooks)
      .set({
        config: {
          autoApprove: false,
          identifier: item.identifier,
          routes: [{ channelId: 'chn_group', id: 'rt_1', instructions: 'Only urgent alerts' }],
          topicMode: 'new',
        },
      })
      .where(eq(inboundWebhooks.id, item.id));
    const afterAddingRoutes = await caller().listDeliveries({ id: item.id });
    expect(afterAddingRoutes.items).toMatchObject(expectedOutcomes);
    expect(afterAddingRoutes.items[0].deliveryPending).toBeFalsy();

    // Removing all routes later must not retroactively turn earlier silent runs into 'topic_only'
    await db
      .update(inboundWebhooks)
      .set({
        config: {
          autoApprove: false,
          identifier: item.identifier,
          topicMode: 'new',
        },
      })
      .where(eq(inboundWebhooks.id, item.id));
    const afterClearingRoutes = await caller().listDeliveries({ id: item.id });
    expect(afterClearingRoutes.items).toMatchObject(expectedOutcomes);
  });

  // The slot defaults have no channels, so no delivery target can be checked.
  it('refuses a webhook that posts to a Channel, and leaves one without a delivery alone', async () => {
    await expect(
      caller().create({ agentId, autoApprove: true, delivery: { channelId: 'chn_abcdefghijkl' } }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    const { item } = await caller().create({ agentId, autoApprove: true });
    await expect(
      caller().update({ delivery: { channelId: 'chn_abcdefghijkl' }, id: item.id }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    const cleared = await caller().update({ delivery: null, id: item.id });
    expect(cleared).toMatchObject({ channel: null });
    expect(cleared.source).not.toHaveProperty('delivery');
  });

  it('supports independent model selection for LobeHub-harness agents and rejects heterogeneous harnesses', async () => {
    const heteroAgentId = `${agentId}-hetero`;
    await db.insert(agents).values({
      agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
      id: heteroAgentId,
      userId: creator,
    });

    // Create with model override on LobeHub-harness agent
    const { item } = await caller().create({
      agentId,
      model: 'gpt-5.4-mini',
      name: 'Model override webhook',
      provider: 'openai',
    });
    expect(item.agent?.isHeterogeneous).toBeUndefined();
    expect(item.source).toMatchObject({
      kind: 'generic',
      model: 'gpt-5.4-mini',
      provider: 'openai',
    });

    // Updating unrelated settings preserves the configured model override
    const toggled = await caller().update({ autoApprove: true, id: item.id });
    expect(toggled.source).toMatchObject({
      autoApprove: true,
      model: 'gpt-5.4-mini',
      provider: 'openai',
    });

    // Updating to another model replaces it
    const switched = await caller().update({
      id: item.id,
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
    });
    expect(switched.source).toMatchObject({
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
    });

    // Rejects partial model/provider pair or external runtime provider
    await expect(
      caller().update({ id: item.id, model: 'gpt-5.4', provider: null }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      caller().update({ id: item.id, model: 'opus', provider: 'claude-code' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    // Clearing returns to following the agent's default model
    const cleared = await caller().update({ id: item.id, model: null, provider: null });
    expect(cleared.source).not.toHaveProperty('model');
    expect(cleared.source).not.toHaveProperty('provider');

    // Heterogeneous-harness agents cannot configure an independent webhook model
    await expect(
      caller().create({
        agentId: heteroAgentId,
        model: 'gpt-5.4-mini',
        provider: 'openai',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    const { item: heteroItem } = await caller().create({
      agentId: heteroAgentId,
      name: 'Hetero webhook',
    });
    expect(heteroItem.agent?.isHeterogeneous).toBe(true);
    await expect(
      caller().update({
        id: heteroItem.id,
        model: 'gpt-5.4-mini',
        provider: 'openai',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
