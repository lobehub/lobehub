// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InboundWebhookLimitError, InboundWebhookModel } from '@/database/models/inboundWebhook';
import { agents, users } from '@/database/schemas';
import { ChannelDeliveryError } from '@/server/services/inboundWebhook/reportRun';

import {
  createGenericWebhook,
  removeGenericWebhookRoute,
  updateGenericWebhook,
  upsertGenericWebhookRoute,
} from './service';

const mocks = vi.hoisted(() => ({
  assertChannelDelivery: vi.fn(),
  limits: vi.fn(),
  resolveDefaultChannelDelivery: vi.fn(),
  gateKeeper: {
    decrypt: async (value: string) => ({ plaintext: value.slice(7) }),
    encrypt: async (value: string) => `cipher:${value}`,
  },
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

    mocks.limits.mockResolvedValue({ perMember: 2, topic: 2, user: 2 });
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

  it('can turn off auto-approval and later clear the single delivery target', async () => {
    const delivery = { channelId: 'chn_support' };
    const legacy = await updateGenericWebhook(db, await seedWebhook(), { delivery });
    const retained = await updateGenericWebhook(db, legacy, { autoApprove: false });
    expect(retained.config).toMatchObject({ autoApprove: false, delivery });
    const cleared = await updateGenericWebhook(db, retained, { delivery: null });
    expect(cleared.config.delivery).toBeUndefined();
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

  it.each([undefined, 'thread-A'])(
    'allows the delivery and a route to share a target (thread: %s)',
    async (threadId) => {
      const delivery = { channelId: 'chn_support', ...(threadId && { threadId }) };
      const initial = await updateGenericWebhook(db, await seedWebhook(false), { delivery });
      const { row, route } = await upsertGenericWebhookRoute(db, initial, {
        ...delivery,
        instructions: 'Refunds',
      });
      expect(row.config).toMatchObject({ autoApprove: false, delivery, routes: [route] });
      const removed = await removeGenericWebhookRoute(db, row, { routeId: route.id });
      expect(removed.config.delivery).toEqual(delivery);
      expect(removed.config.routes).toBeUndefined();
    },
  );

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
});
