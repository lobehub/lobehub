// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { MAX_INBOUND_WEBHOOK_ROUTES, resolveWebhookDeliveryPlan } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InboundWebhookLimitError, InboundWebhookModel } from '@/database/models/inboundWebhook';
import { agents, users } from '@/database/schemas';
import { ChannelDeliveryError } from '@/server/services/inboundWebhook/reportRun';

import {
  createGenericWebhook,
  removeGenericWebhookBranch,
  removeGenericWebhookRoute,
  reorderGenericWebhookBranches,
  updateGenericWebhook,
  upsertGenericWebhookBranch,
  upsertGenericWebhookRoute,
} from './service';

const mocks = vi.hoisted(() => ({
  assertChannelDelivery: vi.fn(),
  limits: vi.fn(),
  resolveDefaultChannelDelivery: vi.fn(),
  visibleDeliveryChannels: vi.fn(),
  gateKeeper: {
    decrypt: async (value: string) => ({ plaintext: value.slice(7) }),
    encrypt: async (value: string) => `cipher:${value}`,
  },
}));

vi.mock('@/business/server/channel/deliveryChannels', () => ({
  visibleDeliveryChannels: mocks.visibleDeliveryChannels,
}));
vi.mock('@/business/server/channel/runDelivery', () => ({
  assertChannelDelivery: mocks.assertChannelDelivery,
}));
vi.mock('@/business/server/channel/webhookDeliveryTargets', () => ({
  resolveDefaultChannelDelivery: mocks.resolveDefaultChannelDelivery,
}));
vi.mock('@/business/server/inboundWebhookLimits', () => ({
  getInboundWebhookLimits: mocks.limits,
}));
vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { initWithEnvKey: async () => mocks.gateKeeper },
}));

const db = await getTestDB();
const userId = 'generic-routes-user';
const agentId = 'generic-routes-agent';
const model = new InboundWebhookModel(db, userId, undefined, mocks.gateKeeper);

const seedWebhook = async (autoApprove = true) => {
  const row = await model.create({
    agentId,
    config: { autoApprove, identifier: 'support', topicMode: 'new' },
    instructions: 'Triage support emails',
    kind: 'generic',
    name: 'Support mail',
    secret: 'token',
    status: 'active',
    verification: { scheme: 'bearer_token' },
  });
  if (row.kind !== 'generic') throw new Error('expected generic');
  return row;
};

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.limits.mockResolvedValue(null);
  mocks.resolveDefaultChannelDelivery.mockReset();
  mocks.visibleDeliveryChannels.mockReset().mockResolvedValue(new Map());
  mocks.assertChannelDelivery.mockImplementation(
    async (_db, _scope, _agentId, delivery) => delivery,
  );
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
});

describe('creating a generic webhook', () => {
  it('follows the limits the deployment sets, and has none by default', async () => {
    await createGenericWebhook(db, { userId }, { agentId });
    await createGenericWebhook(db, { userId }, { agentId });

    mocks.limits.mockResolvedValue({ topic: 2, user: 2, workspace: 2 });
    await expect(createGenericWebhook(db, { userId }, { agentId })).rejects.toBeInstanceOf(
      InboundWebhookLimitError,
    );
    expect(mocks.limits).toHaveBeenLastCalledWith({ userId });
    expect(await model.query({ agentId })).toHaveLength(2);
  });
});

describe('generic webhook delivery settings', () => {
  it('falls back to Topic only for an implicit default when the direct Channel is unavailable', async () => {
    const result = await createGenericWebhook(db, { userId }, { agentId });
    expect(result.row.config.delivery).toBeUndefined();

    await expect(
      createGenericWebhook(db, { userId }, { agentId, delivery: 'direct' }),
    ).rejects.toBeInstanceOf(ChannelDeliveryError);
  });

  it('preserves the entire saved configuration when the explicit direct target is unavailable', async () => {
    const original = await updateGenericWebhook(db, await seedWebhook(), {
      delivery: { channelId: 'chn_support', threadId: 'cht_incidents' },
    });

    await expect(
      updateGenericWebhook(db, original, { autoApprove: false, delivery: 'direct' }),
    ).rejects.toBeInstanceOf(ChannelDeliveryError);
    expect((await model.findById(original.id))?.config).toEqual(original.config);
  });
});

describe('Layer 2 generic webhook Channel routes', () => {
  it('supports multiple Channel routes on a single webhook and upserts same target in place', async () => {
    const initial = await seedWebhook(true);

    const r1 = await upsertGenericWebhookRoute(db, initial, {
      channelId: 'chn_refund',
      instructions: 'Only refund requests',
    });
    expect(r1.route.id).toMatch(/^rt_/);
    expect(r1.row.config.routes).toHaveLength(1);

    const r2 = await upsertGenericWebhookRoute(db, r1.row, {
      channelId: 'chn_bug',
      instructions: 'Only crash/500 bug reports',
      threadId: 'cht_bugs',
    });
    expect(r2.row.config.routes).toHaveLength(2);

    // Upserting the same Channel updates in place without changing route id or duplicating
    const r1Updated = await upsertGenericWebhookRoute(db, r2.row, {
      channelId: 'chn_refund',
      instructions: 'Refund requests with order id',
    });
    expect(r1Updated.route.id).toBe(r1.route.id);
    expect(r1Updated.row.config.routes).toHaveLength(2);
    expect(r1Updated.row.config.routes?.[0].instructions).toBe('Refund requests with order id');
  });

  it('allows active routes without auto-approval and applies explicit approval changes', async () => {
    const target = { channelId: 'chn_refund', instructions: 'Refunds' };
    const created = await upsertGenericWebhookRoute(db, await seedWebhook(false), target);
    expect(created.row.config).toMatchObject({ autoApprove: false, routes: [created.route] });
    const approved = await upsertGenericWebhookRoute(db, created.row, {
      ...target,
      autoApprove: true,
    });
    expect(approved.row.config.autoApprove).toBe(true);
    const updated = await updateGenericWebhook(db, approved.row, { autoApprove: false });
    expect(updated.config).toMatchObject({ autoApprove: false, routes: [approved.route] });
  });

  it('preserves Layer 2 routes during normal Layer 1 webhook updates', async () => {
    const initial = await seedWebhook(true);
    const { row: withRoute } = await upsertGenericWebhookRoute(db, initial, {
      channelId: 'chn_refund',
      instructions: 'Refunds',
    });

    const renamed = await updateGenericWebhook(db, withRoute, {
      name: 'Zoho Support',
      topicMode: 'reuse',
    });
    expect(renamed.config.routes).toHaveLength(1);
    expect(renamed.config.routes?.[0].channelId).toBe('chn_refund');
  });

  it('can turn off auto-approval and later clear the single unconditional target', async () => {
    const delivery = { channelId: 'chn_support' };
    const single = await updateGenericWebhook(db, await seedWebhook(), { delivery });
    const retained = await updateGenericWebhook(db, single, { autoApprove: false });
    expect(retained.config).toMatchObject({
      autoApprove: false,
      routes: [{ channelId: 'chn_support' }],
    });
    expect(retained.config.delivery).toBeUndefined();
    const cleared = await updateGenericWebhook(db, retained, { delivery: null });
    expect(cleared.config.delivery).toBeUndefined();
    expect(cleared.config.routes).toBeUndefined();
  });

  it('can turn off auto-approval when disabling the last active route', async () => {
    const { row, route } = await upsertGenericWebhookRoute(db, await seedWebhook(), {
      channelId: 'chn_last',
      instructions: 'Only on failure',
    });
    const paused = await upsertGenericWebhookRoute(db, row, {
      ...route,
      autoApprove: false,
      enabled: false,
      instructions: route.instructions ?? 'Only on failure',
    });
    expect(paused.row.config).toMatchObject({ autoApprove: false, routes: [{ enabled: false }] });
  });

  it('supports direct Channel targets, unconditional routes, and creating with routes', async () => {
    mocks.resolveDefaultChannelDelivery.mockResolvedValue({ channelId: 'chn_direct' });

    const created = await createGenericWebhook(
      db,
      { userId },
      {
        agentId,
        routes: [
          { channelId: 'direct' },
          { channelId: 'chn_group', instructions: 'Only paid users' },
        ],
      },
    );
    expect(created.row.config.delivery).toBeUndefined();
    expect(created.row.config.routes).toEqual([
      { channelId: 'chn_direct', id: expect.stringMatching(/^rt_/) },
      {
        channelId: 'chn_group',
        id: expect.stringMatching(/^rt_/),
        instructions: 'Only paid users',
      },
    ]);

    // Clearing instructions makes a route unconditional
    const route = created.row.config.routes![1];
    // Pausing an existing route without passing instructions preserves its screening rule
    const paused = await upsertGenericWebhookRoute(db, created.row, {
      channelId: route.channelId,
      enabled: false,
      id: route.id,
    });
    expect(paused.route.instructions).toBe('Only paid users');
    expect(paused.route.enabled).toBe(false);

    // Passing explicit blank instructions clears the rule to unconditional
    const unconditional = await upsertGenericWebhookRoute(db, paused.row, {
      channelId: route.channelId,
      enabled: true,
      id: route.id,
      instructions: '   ',
    });
    expect(unconditional.route.instructions).toBeUndefined();

    // Removing a direct route uses read-only lookup and never opens a Direct Channel
    mocks.resolveDefaultChannelDelivery.mockClear();
    mocks.visibleDeliveryChannels.mockResolvedValueOnce(
      new Map([['chn_direct', { isDirect: true, projectId: null, title: 'Agent' }]]),
    );
    const removedDirect = await removeGenericWebhookRoute(db, unconditional.row, {
      channelId: 'direct',
    });
    expect(removedDirect.config.routes?.map((r) => r.channelId)).toEqual(['chn_group']);
    expect(mocks.resolveDefaultChannelDelivery).not.toHaveBeenCalled();
    await expect(
      removeGenericWebhookRoute(db, removedDirect, { channelId: 'direct' }),
    ).rejects.toThrow(/Route not found/);
    expect(mocks.resolveDefaultChannelDelivery).not.toHaveBeenCalled();

    // Clearing delivery with null removes all routes (even screened or multi-route webhooks)
    const withScreened = await upsertGenericWebhookRoute(db, removedDirect, {
      channelId: 'chn_group',
      id: removedDirect.config.routes![0].id,
      instructions: 'Only paid users',
    });
    const clearedAll = await updateGenericWebhook(db, withScreened.row, { delivery: null });
    expect(clearedAll.config.routes).toBeUndefined();
    expect(clearedAll.config.delivery).toBeUndefined();

    // Creating with an empty routes array creates a Topic-only webhook without opening direct
    mocks.resolveDefaultChannelDelivery.mockClear();
    const topicOnly = await createGenericWebhook(db, { userId }, { agentId, routes: [] });
    expect(topicOnly.row.config.routes).toBeUndefined();
    expect(mocks.resolveDefaultChannelDelivery).not.toHaveBeenCalled();
  });

  it('materializes legacy delivery alongside routes when enabling or removing it', async () => {
    const seeded = await model.create({
      agentId,
      config: {
        autoApprove: true,
        delivery: { channelId: 'chn_direct' },
        routes: [{ channelId: 'chn_group', id: 'rt_group', instructions: 'Paid users' }],
        topicMode: 'new',
      },
      kind: 'generic',
      name: 'Support mail',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    });
    if (seeded.kind !== 'generic') throw new Error('expected generic');

    // Enabling the projected legacy direct route materializes routes and clears legacy delivery
    const enabled = await upsertGenericWebhookRoute(db, seeded, {
      channelId: 'chn_direct',
      enabled: true,
      id: 'rt_delivery',
    });
    expect(enabled.row.config.delivery).toBeUndefined();
    expect(enabled.row.config.routes).toEqual([
      { channelId: 'chn_group', id: 'rt_group', instructions: 'Paid users' },
      { channelId: 'chn_direct', id: expect.stringMatching(/^rt_/) },
    ]);
    expect(enabled.route.id).not.toBe('rt_delivery');

    // Removing it leaves only the group route
    const removed = await removeGenericWebhookRoute(db, enabled.row, {
      routeId: enabled.route.id,
    });
    expect(removed.config.routes).toEqual([
      { channelId: 'chn_group', id: 'rt_group', instructions: 'Paid users' },
    ]);
  });

  it('preserves omitted legacy delivery when editing a paused same-target route, and materializes it when a slot opens', async () => {
    const seeded = await model.create({
      agentId,
      config: {
        autoApprove: false,
        delivery: { channelId: 'chn_direct' },
        routes: [{ channelId: 'chn_direct', enabled: false, id: 'rt_1', instructions: 'Refunds' }],
        topicMode: 'new',
      },
      kind: 'generic',
      name: 'Same-target legacy fallback',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    });
    if (seeded.kind !== 'generic') throw new Error('expected generic');

    // Editing the paused same-target route with enabled: false must keep the active legacy delivery fallback
    const edited = await upsertGenericWebhookRoute(db, seeded, {
      channelId: 'chn_direct',
      enabled: false,
      id: 'rt_1',
      instructions: 'Updated refund rule',
    });
    expect(edited.row.config.delivery).toEqual({ channelId: 'chn_direct' });
    expect(resolveWebhookDeliveryPlan(edited.row)).toEqual({
      delivery: { channelId: 'chn_direct' },
      kind: 'direct',
    });

    // Retargeting that paused route elsewhere frees the target and materializes the legacy delivery as an active route
    const retargeted = await upsertGenericWebhookRoute(db, edited.row, {
      channelId: 'chn_other',
      enabled: false,
      id: 'rt_1',
      instructions: 'Updated refund rule',
    });
    expect(retargeted.row.config.delivery).toBeUndefined();
    expect(retargeted.row.config.routes).toEqual([
      { channelId: 'chn_other', enabled: false, id: 'rt_1', instructions: 'Updated refund rule' },
      { channelId: 'chn_direct', id: expect.stringMatching(/^rt_/) },
    ]);
    expect(resolveWebhookDeliveryPlan(retargeted.row)).toEqual({
      delivery: { channelId: 'chn_direct' },
      kind: 'direct',
    });

    // Enabling the same-target route on the original seeded row hands off control and strips legacy delivery
    const seeded2 = await model.create({
      agentId,
      config: {
        autoApprove: false,
        delivery: { channelId: 'chn_direct' },
        routes: [{ channelId: 'chn_direct', enabled: false, id: 'rt_1', instructions: 'Refunds' }],
        topicMode: 'new',
      },
      kind: 'generic',
      name: 'Same-target legacy enable',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    });
    if (seeded2.kind !== 'generic') throw new Error('expected generic');
    const activated = await upsertGenericWebhookRoute(db, seeded2, {
      channelId: 'chn_direct',
      enabled: true,
      id: 'rt_1',
      instructions: 'Refunds',
    });
    expect(activated.row.config.delivery).toBeUndefined();
    expect(resolveWebhookDeliveryPlan(activated.row)).toEqual({
      branches: [
        {
          condition: 'Refunds',
          id: 'rt_1',
          targets: [{ channelId: 'chn_direct', id: 'rt_1' }],
        },
        {
          fallback: true,
          id: 'br_else',
          targets: [],
        },
      ],
      kind: 'branches',
    });
  });

  it('preserves omitted legacy delivery across 20 paused routes and materializes it when one is removed', async () => {
    const fullPausedRoutes = Array.from({ length: MAX_INBOUND_WEBHOOK_ROUTES }, (_, i) => ({
      channelId: `chn_${i}`,
      enabled: false,
      id: `rt_${i}`,
      instructions: `Rule ${i}`,
    }));
    const seeded = await model.create({
      agentId,
      config: {
        autoApprove: false,
        delivery: { channelId: 'chn_direct' },
        routes: fullPausedRoutes,
        topicMode: 'new',
      },
      kind: 'generic',
      name: 'Full paused legacy fallback',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    });
    if (seeded.kind !== 'generic') throw new Error('expected generic');

    // Editing one of the 20 paused routes with enabled: false keeps legacy delivery intact
    const edited = await upsertGenericWebhookRoute(db, seeded, {
      channelId: 'chn_0',
      enabled: false,
      id: 'rt_0',
      instructions: 'Edited rule 0',
    });
    expect(edited.row.config.delivery).toEqual({ channelId: 'chn_direct' });
    expect(resolveWebhookDeliveryPlan(edited.row)).toEqual({
      delivery: { channelId: 'chn_direct' },
      kind: 'direct',
    });

    // Removing one paused route frees a slot and materializes the legacy delivery into routes
    const afterRemove = await removeGenericWebhookRoute(db, edited.row, { routeId: 'rt_0' });
    expect(afterRemove.config.delivery).toBeUndefined();
    expect(afterRemove.config.routes).toHaveLength(MAX_INBOUND_WEBHOOK_ROUTES);
    expect(afterRemove.config.routes?.at(-1)).toEqual({
      channelId: 'chn_direct',
      id: expect.stringMatching(/^rt_/),
    });
    expect(resolveWebhookDeliveryPlan(afterRemove)).toEqual({
      delivery: { channelId: 'chn_direct' },
      kind: 'direct',
    });
  });

  it('refuses to retarget a route by id onto another route, including a paused route', async () => {
    const target = { channelId: 'chn_support', instructions: 'Refunds' };
    const first = await upsertGenericWebhookRoute(db, await seedWebhook(), target);
    const second = await upsertGenericWebhookRoute(db, first.row, {
      ...target,
      threadId: 'thread-A',
      enabled: false,
    });
    await expect(
      upsertGenericWebhookRoute(db, second.row, {
        ...first.route,
        instructions: first.route.instructions ?? 'Refunds',
        threadId: 'thread-A',
      }),
    ).rejects.toThrow(/route/i);
    expect((await model.findById(second.row.id))?.config).toEqual(second.row.config);
  });

  it('surfaces a conflict for competing route upserts instead of losing the winner', async () => {
    const initial = await seedWebhook();
    const results = await Promise.allSettled(
      ['chn_a', 'chn_b'].map((channelId) =>
        upsertGenericWebhookRoute(db, initial, { channelId, instructions: 'Alerts' }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { message: expect.stringMatching(/reload/i) },
    });
    const winner = results.find((r) => r.status === 'fulfilled');
    expect((await model.findById(initial.id))?.config).toEqual(winner?.value.row.config);
  });

  it.each(['settings', 'route'])(
    'does not resurrect a removed route or silently discard a concurrent %s edit',
    async (edit) => {
      const { row, route } = await upsertGenericWebhookRoute(db, await seedWebhook(), {
        channelId: 'chn_old',
        instructions: 'Alerts',
      });
      const results = await Promise.allSettled([
        removeGenericWebhookRoute(db, row, { routeId: route.id }),
        edit === 'settings'
          ? updateGenericWebhook(db, row, { topicMode: 'reuse' })
          : upsertGenericWebhookRoute(db, row, { ...route, instructions: 'Edited' }).then(
              (result) => result.row,
            ),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((r) => r.status === 'rejected')).toMatchObject({
        reason: { message: expect.stringMatching(/reload/i) },
      });
      const winner = results.find((r) => r.status === 'fulfilled');
      expect((await model.findById(row.id))?.config).toEqual(winner?.value.config);
    },
  );

  it('rejects a delayed removal after another edit commits; retrying preserves that edit', async () => {
    const { row, route } = await upsertGenericWebhookRoute(db, await seedWebhook(), {
      channelId: 'chn_old',
      instructions: 'Alerts',
    });
    const latest = await updateGenericWebhook(db, row, { topicMode: 'reuse' });
    await expect(removeGenericWebhookRoute(db, row, { routeId: route.id })).rejects.toThrow(
      /reload/i,
    );
    const removed = await removeGenericWebhookRoute(db, latest, { routeId: route.id });
    expect(removed.config.topicMode).toBe('reuse');
    expect(removed.config.routes).toBeUndefined();
  });

  it('validates target Channel membership via assertChannelDelivery', async () => {
    mocks.assertChannelDelivery.mockRejectedValue(
      new ChannelDeliveryError('This Agent is not a member of that Channel.'),
    );
    const initial = await seedWebhook(true);
    await expect(
      upsertGenericWebhookRoute(db, initial, {
        channelId: 'chn_forbidden',
        instructions: 'Refunds',
      }),
    ).rejects.toThrow('not a member');
  });

  it('removes a single route by id or channelId without disturbing other routes', async () => {
    const initial = await seedWebhook(true);
    const r1 = await upsertGenericWebhookRoute(db, initial, {
      channelId: 'chn_refund',
      instructions: 'Refunds',
    });
    const r2 = await upsertGenericWebhookRoute(db, r1.row, {
      channelId: 'chn_bug',
      instructions: 'Bugs',
    });

    const afterFirstRemove = await removeGenericWebhookRoute(db, r2.row, { routeId: r1.route.id });
    expect(afterFirstRemove.config.routes?.map((r) => r.channelId)).toEqual(['chn_bug']);

    const afterSecondRemove = await removeGenericWebhookRoute(db, afterFirstRemove, {
      channelId: 'chn_bug',
    });
    expect(afterSecondRemove.config.routes).toBeUndefined();
  });

  it('manages piecewise if / else-if / else branches with parallel targets, channel reuse across branches, and reordering', async () => {
    mocks.resolveDefaultChannelDelivery.mockResolvedValue({ channelId: 'chn_direct' });

    const created = await createGenericWebhook(
      db,
      { userId },
      {
        agentId,
        branches: [
          {
            condition: 'Spam or auto-reply emails',
            targets: [],
          },
          {
            condition: 'Paid user urgent support issue',
            targets: [
              { channelId: 'chn_support', instructions: 'Full support ticket' },
              { channelId: 'chn_oncall', instructions: 'One-line P0 alert', threadId: 'cht_p0' },
            ],
          },
          {
            fallback: true,
            targets: [{ channelId: 'direct', instructions: 'Short 1-line digest' }],
          },
        ],
      },
    );
    expect(created.row.config.branches).toHaveLength(3);
    const [spamBranch, paidBranch, elseBranch] = created.row.config.branches!;
    expect(spamBranch.targets).toEqual([]);
    expect(paidBranch.targets).toHaveLength(2);
    expect(elseBranch).toMatchObject({
      fallback: true,
      targets: [{ channelId: 'chn_direct', instructions: 'Short 1-line digest' }],
    });

    // Reusing chn_support in another branch is allowed; duplicate target in the SAME branch is rejected
    const addedElseIf = await upsertGenericWebhookBranch(db, created.row, {
      condition: 'Free user feedback',
      targets: [{ channelId: 'chn_support', instructions: 'Standard feedback summary' }],
    });
    expect(addedElseIf.row.config.branches).toHaveLength(4);
    expect(addedElseIf.row.config.branches![2].id).toBe(addedElseIf.branch.id);
    expect(addedElseIf.row.config.branches![3].fallback).toBe(true);

    await expect(
      upsertGenericWebhookBranch(db, addedElseIf.row, {
        condition: 'Duplicate target in same branch',
        targets: [{ channelId: 'chn_support' }, { channelId: 'chn_support' }],
      }),
    ).rejects.toThrow(/Duplicate Channel/i);

    // Reorder conditional branches while keeping trailing else branch last
    const reordered = await reorderGenericWebhookBranches(db, addedElseIf.row, [
      paidBranch.id,
      addedElseIf.branch.id,
      spamBranch.id,
    ]);
    expect(reordered.config.branches!.map((b) => b.id)).toEqual([
      paidBranch.id,
      addedElseIf.branch.id,
      spamBranch.id,
      elseBranch.id,
    ]);

    // Removing a conditional branch drops it; removing the trailing else branch clears its targets
    const afterRemoveSpam = await removeGenericWebhookBranch(db, reordered, spamBranch.id);
    expect(afterRemoveSpam.config.branches!.map((b) => b.id)).toEqual([
      paidBranch.id,
      addedElseIf.branch.id,
      elseBranch.id,
    ]);
    const afterClearElse = await removeGenericWebhookBranch(db, afterRemoveSpam, elseBranch.id);
    expect(afterClearElse.config.branches!.at(-1)).toMatchObject({
      fallback: true,
      targets: [],
    });
  });

  it('preserves sibling targets and formatting when legacy upsertRoute updates one target of a multi-target branch', async () => {
    const created = await createGenericWebhook(
      db,
      { userId },
      {
        agentId,
        branches: [
          {
            condition: 'Paid user outage',
            targets: [
              { channelId: 'chn_support', instructions: 'Support ticket format' },
              {
                channelId: 'chn_oncall',
                instructions: 'Oncall incident format',
                threadId: 'cht_1',
              },
            ],
          },
          {
            fallback: true,
            targets: [
              { channelId: 'chn_general' },
              { channelId: 'chn_audit', instructions: 'Audit log format' },
            ],
          },
        ],
      },
    );
    const [condBranch, fallbackBranch] = created.row.config.branches!;
    const [supportTarget, oncallTarget] = condBranch.targets;
    const [generalTarget, auditTarget] = fallbackBranch.targets;

    // Retargeting the second target of the conditional branch preserves sibling target + both instructions
    const retargeted = await upsertGenericWebhookRoute(db, created.row, {
      channelId: 'chn_incidents',
      id: oncallTarget.id,
      threadId: 'cht_2',
    });
    expect(retargeted.route.id).toBe(oncallTarget.id);
    expect(retargeted.row.config.branches![0]).toMatchObject({
      condition: 'Paid user outage',
      id: condBranch.id,
      targets: [
        {
          channelId: 'chn_support',
          id: supportTarget.id,
          instructions: 'Support ticket format',
        },
        {
          channelId: 'chn_incidents',
          id: oncallTarget.id,
          instructions: 'Oncall incident format',
          threadId: 'cht_2',
        },
      ],
    });

    // Rejects legacy writes that would mutate shared branch condition or enabled state across siblings
    await expect(
      upsertGenericWebhookRoute(db, retargeted.row, {
        channelId: 'chn_incidents',
        id: oncallTarget.id,
        instructions: 'Different condition that would overwrite sibling',
        threadId: 'cht_2',
      }),
    ).rejects.toThrow(/multi-Channel branch/i);
    await expect(
      upsertGenericWebhookRoute(db, retargeted.row, {
        channelId: 'chn_incidents',
        enabled: false,
        id: oncallTarget.id,
        threadId: 'cht_2',
      }),
    ).rejects.toThrow(/multi-Channel branch/i);

    // Retargeting one target of a multi-target fallback branch by its target id also preserves its sibling
    const retargetedFallback = await upsertGenericWebhookRoute(db, retargeted.row, {
      channelId: 'chn_lobby',
      fallback: true,
      id: generalTarget.id,
    });
    expect(retargetedFallback.row.config.branches![1].targets).toMatchObject([
      { channelId: 'chn_lobby', id: generalTarget.id },
      { channelId: 'chn_audit', id: auditTarget.id, instructions: 'Audit log format' },
    ]);
  });

  it('preserves and edits all 20 legacy conditional routes without dropping the twentieth condition', async () => {
    const twentyRoutes = Array.from({ length: MAX_INBOUND_WEBHOOK_ROUTES }, (_, i) => ({
      channelId: `chn_${i + 1}`,
      id: `rt_${i + 1}`,
      instructions: `Rule ${i + 1}`,
    }));
    const seeded = await model.create({
      agentId,
      config: { autoApprove: true, routes: twentyRoutes, topicMode: 'new' },
      kind: 'generic',
      name: 'Twenty conditional routes',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    });
    if (seeded.kind !== 'generic') throw new Error('expected generic');

    const updated = await upsertGenericWebhookBranch(db, seeded, {
      condition: 'Updated rule 1',
      id: 'rt_1',
      targets: [{ channelId: 'chn_1', id: 'rt_1' }],
    });
    const conditionals = updated.row.config.branches!.filter((b) => !b.fallback);
    expect(conditionals).toHaveLength(20);
    expect(conditionals.at(-1)).toMatchObject({
      condition: 'Rule 20',
      id: 'rt_20',
      targets: [{ channelId: 'chn_20', id: 'rt_20' }],
    });
  });

  it('resolves target IDs before branch IDs when removing a route from a migrated multi-target branch', async () => {
    const seeded = await model.create({
      agentId,
      config: {
        autoApprove: true,
        branches: [
          {
            condition: 'Migrated rule',
            id: 'rt_legacy',
            targets: [
              { channelId: 'chn_first', id: 'rt_legacy' },
              { channelId: 'chn_second', id: 'tg_second', instructions: 'Keep sibling format' },
            ],
          },
          {
            fallback: true,
            id: 'br_else',
            targets: [
              { channelId: 'chn_fb_1', id: 'tg_fb_1' },
              { channelId: 'chn_fb_2', id: 'tg_fb_2' },
            ],
          },
        ],
        topicMode: 'new',
      },
      kind: 'generic',
      name: 'Migrated multi-target removal',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    });
    if (seeded.kind !== 'generic') throw new Error('expected generic');

    // Removing the projected route 'rt_legacy' removes ONLY target 'rt_legacy' and keeps sibling 'tg_second'
    const afterTargetRemoval = await removeGenericWebhookRoute(db, seeded, {
      routeId: 'rt_legacy',
    });
    expect(afterTargetRemoval.config.branches![0]).toMatchObject({
      condition: 'Migrated rule',
      id: 'rt_legacy',
      targets: [{ channelId: 'chn_second', id: 'tg_second', instructions: 'Keep sibling format' }],
    });

    // Ambiguous removal by multi-target branch ID (when not matching a single target) is rejected
    await expect(
      removeGenericWebhookRoute(db, afterTargetRemoval, { routeId: 'br_else' }),
    ).rejects.toThrow(/multi-Channel branch/i);
  });

  it('validates route-mode conversions before saving so failed conversions never delete existing routes', async () => {
    const twentyConditionals = Array.from({ length: 20 }, (_, i) => ({
      condition: `Cond ${i + 1}`,
      id: `br_${i + 1}`,
      targets: [{ channelId: `chn_${i + 1}`, id: `tg_${i + 1}` }],
    }));
    const fullCondRow = await model.create({
      agentId,
      config: {
        autoApprove: true,
        branches: [
          ...twentyConditionals,
          {
            fallback: true,
            id: 'br_else',
            targets: [{ channelId: 'chn_fb', id: 'tg_fb' }],
          },
        ],
        topicMode: 'new',
      },
      kind: 'generic',
      name: 'Full conditionals conversion guard',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    });
    if (fullCondRow.kind !== 'generic') throw new Error('expected generic');

    await expect(
      upsertGenericWebhookRoute(db, fullCondRow, {
        channelId: 'chn_fb',
        id: 'tg_fb',
        instructions: 'Would exceed 20 conditional branches',
      }),
    ).rejects.toThrow(/at most 20 conditional branches/i);

    const reloadedFullCond = await model.findById(fullCondRow.id);
    if (!reloadedFullCond || reloadedFullCond.kind !== 'generic')
      throw new Error('expected generic');
    expect(reloadedFullCond.config.branches!.at(-1)).toMatchObject({
      fallback: true,
      targets: [{ channelId: 'chn_fb', id: 'tg_fb' }],
    });

    // Reverse conversion: single-target conditional -> fallback when fallback already has 20 targets
    const twentyElseTargets = Array.from({ length: 20 }, (_, i) => ({
      channelId: `chn_else_${i + 1}`,
      id: `tg_else_${i + 1}`,
    }));
    const fullElseRow = await model.create({
      agentId,
      config: {
        autoApprove: true,
        branches: [
          {
            condition: 'Keep me on failure',
            id: 'br_cond',
            targets: [{ channelId: 'chn_cond', id: 'tg_cond' }],
          },
          {
            fallback: true,
            id: 'br_else',
            targets: twentyElseTargets,
          },
        ],
        topicMode: 'new',
      },
      kind: 'generic',
      name: 'Full fallback conversion guard',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    });
    if (fullElseRow.kind !== 'generic') throw new Error('expected generic');

    await expect(
      upsertGenericWebhookRoute(db, fullElseRow, {
        channelId: 'chn_cond',
        fallback: true,
        id: 'br_cond',
      }),
    ).rejects.toThrow(/at most 20 parallel Channel targets/i);

    const reloadedFullElse = await model.findById(fullElseRow.id);
    if (!reloadedFullElse || reloadedFullElse.kind !== 'generic')
      throw new Error('expected generic');
    expect(reloadedFullElse.config.branches![0]).toMatchObject({
      condition: 'Keep me on failure',
      id: 'br_cond',
      targets: [{ channelId: 'chn_cond', id: 'tg_cond' }],
    });
  });
});
