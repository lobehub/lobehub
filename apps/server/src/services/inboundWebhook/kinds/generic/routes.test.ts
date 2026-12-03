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
