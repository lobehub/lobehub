// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import { agents, users } from '@/database/schemas';
import { ChannelDeliveryError } from '@/server/services/inboundWebhook/reportRun';

import {
  removeGenericWebhookRoute,
  updateGenericWebhook,
  upsertGenericWebhookRoute,
} from './service';

const mocks = vi.hoisted(() => ({
  assertChannelDelivery: vi.fn(),
  gateKeeper: {
    decrypt: async (value: string) => ({ plaintext: value.slice(7) }),
    encrypt: async (value: string) => `cipher:${value}`,
  },
}));

vi.mock('@/business/server/channel/runDelivery', () => ({
  assertChannelDelivery: mocks.assertChannelDelivery,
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
  mocks.assertChannelDelivery.mockImplementation(
    async (_db, _scope, _agentId, delivery) => delivery,
  );
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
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

  it('requires autoApprove for active routes and blocks turning autoApprove off while routes are active', async () => {
    const off = await seedWebhook(false);
    await expect(
      upsertGenericWebhookRoute(db, off, {
        channelId: 'chn_refund',
        instructions: 'Refunds',
      }),
    ).rejects.toThrow('auto-approval');

    // Explicit autoApprove: true turns it on atomically with the route
    const enabled = await upsertGenericWebhookRoute(db, off, {
      autoApprove: true,
      channelId: 'chn_refund',
      instructions: 'Refunds',
    });
    expect(enabled.row.config.autoApprove).toBe(true);

    // Turning autoApprove off while route is active is rejected
    await expect(updateGenericWebhook(db, enabled.row, { autoApprove: false })).rejects.toThrow(
      'auto-approval',
    );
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

  it.each(['another active route', 'a legacy delivery'])(
    'cannot disable auto-approval via a disabled route while %s remains',
    async (other) => {
      const initial = await seedWebhook();
      const target = { channelId: 'chn_other' };
      const row =
        other === 'another active route'
          ? (await upsertGenericWebhookRoute(db, initial, { ...target, instructions: 'Bugs' })).row
          : await updateGenericWebhook(db, initial, { delivery: target });
      await expect(
        upsertGenericWebhookRoute(db, row, {
          autoApprove: false,
          channelId: 'chn_paused',
          enabled: false,
          instructions: 'Paused',
        }),
      ).rejects.toThrow('auto-approval');
      expect((await model.findById(row.id))?.config).toEqual(row.config);
    },
  );

  it('can turn off auto-approval when the same settings update clears the last delivery', async () => {
    const legacy = await updateGenericWebhook(db, await seedWebhook(), {
      delivery: { channelId: 'chn_support' },
    });
    await expect(updateGenericWebhook(db, legacy, { autoApprove: false })).rejects.toThrow(
      'auto-approval',
    );
    const cleared = await updateGenericWebhook(db, legacy, { autoApprove: false, delivery: null });
    expect(cleared.config.autoApprove).toBe(false);
    expect(cleared.config.delivery).toBeUndefined();
  });

  it('can turn off auto-approval when disabling the last active route', async () => {
    const { row, route } = await upsertGenericWebhookRoute(db, await seedWebhook(), {
      channelId: 'chn_last',
      instructions: 'Only on failure',
    });
    const paused = await upsertGenericWebhookRoute(db, row, {
      ...route,
      enabled: false,
      autoApprove: false,
    });
    expect(paused.row.config).toMatchObject({ autoApprove: false, routes: [{ enabled: false }] });
  });

  it.each([undefined, 'thread-A'])(
    'rejects overlapping delivery and route in either order (thread: %s)',
    async (threadId) => {
      const target = { channelId: 'chn_support', threadId };
      const legacy = await updateGenericWebhook(db, await seedWebhook(), { delivery: target });
      await expect(
        upsertGenericWebhookRoute(db, legacy, { ...target, instructions: 'Refunds' }),
      ).rejects.toThrow(/clear.*delivery/i);
      expect((await model.findById(legacy.id))?.config).toEqual(legacy.config);

      const { row } = await upsertGenericWebhookRoute(db, await seedWebhook(), {
        ...target,
        instructions: 'Refunds',
      });
      await expect(updateGenericWebhook(db, row, { delivery: target })).rejects.toThrow(
        /remove.*route/i,
      );
      const mixed = await updateGenericWebhook(db, row, {
        delivery: { ...target, threadId: 'thread-B' },
      });
      expect(mixed.config.routes).toEqual(row.config.routes);
      expect(mixed.config.delivery).toEqual({ channelId: target.channelId, threadId: 'thread-B' });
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
      upsertGenericWebhookRoute(db, second.row, { ...first.route, threadId: 'thread-A' }),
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
