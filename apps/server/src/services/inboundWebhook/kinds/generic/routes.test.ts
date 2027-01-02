// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import {
  DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
  MAX_INBOUND_WEBHOOK_ROUTES,
  resolveWebhookDeliveryPlan,
} from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InboundWebhookLimitError, InboundWebhookModel } from '@/database/models/inboundWebhook';
import { agents, users } from '@/database/schemas';
import { ChannelDeliveryError } from '@/server/services/inboundWebhook/reportRun';

import {
  createGenericWebhook,
  removeGenericWebhookBranch,
  reorderGenericWebhookBranches,
  updateGenericWebhook,
  upsertGenericWebhookBranch,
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
    expect(result.row.config.branches).toBeUndefined();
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

  it('can turn off auto-approval and later clear the single unconditional target to Topic-only', async () => {
    const single = await updateGenericWebhook(db, await seedWebhook(), {
      delivery: { channelId: 'chn_support' },
    });
    const retained = await updateGenericWebhook(db, single, { autoApprove: false });
    expect(retained.config).toMatchObject({
      autoApprove: false,
      branches: [
        {
          fallback: true,
          targets: [{ channelId: 'chn_support' }],
        },
      ],
    });
    expect(retained.config.delivery).toBeUndefined();
    const cleared = await updateGenericWebhook(db, retained, { delivery: null });
    expect(cleared.config.branches).toBeUndefined();
    expect(cleared.config.delivery).toBeUndefined();
    expect(cleared.config.routes).toBeUndefined();
  });
});

describe('piecewise if / else-if / else generic webhook branches', () => {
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

    await expect(
      upsertGenericWebhookBranch(db, addedElseIf.row, {
        condition: 'Duplicate target ID in same branch',
        targets: [
          { channelId: 'chn_support', id: 'tg_dup', instructions: 'Custom format' },
          { channelId: 'chn_oncall', id: 'tg_dup' },
        ],
      }),
    ).rejects.toThrow(/Duplicate target ID/i);

    await expect(
      createGenericWebhook(
        db,
        { userId },
        {
          agentId,
          branches: [
            {
              condition: 'Duplicate target ID on create',
              targets: [
                { channelId: 'chn_support', id: 'tg_dup', instructions: 'Custom format' },
                { channelId: 'chn_oncall', id: 'tg_dup' },
              ],
            },
          ],
        },
      ),
    ).rejects.toThrow(/Duplicate target ID/i);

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

    // Normal webhook settings updates preserve branches
    const renamed = await updateGenericWebhook(db, reordered, {
      name: 'Zoho Support',
      topicMode: 'reuse',
    });
    expect(renamed.config.branches).toHaveLength(4);

    // Removing a conditional branch drops it; removing the trailing else branch clears its targets
    const afterRemoveSpam = await removeGenericWebhookBranch(db, renamed, spamBranch.id);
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

    // Creating with empty branches creates a Topic-only webhook without opening direct Channel
    mocks.resolveDefaultChannelDelivery.mockClear();
    const topicOnly = await createGenericWebhook(db, { userId }, { agentId, branches: [] });
    expect(topicOnly.row.config.branches).toBeUndefined();
    expect(mocks.resolveDefaultChannelDelivery).not.toHaveBeenCalled();
  });

  it('allows active branches without auto-approval and applies explicit approval changes', async () => {
    const created = await upsertGenericWebhookBranch(db, await seedWebhook(false), {
      condition: 'Refunds',
      targets: [{ channelId: 'chn_refund' }],
    });
    expect(created.row.config.autoApprove).toBe(false);

    const approved = await upsertGenericWebhookBranch(db, created.row, {
      autoApprove: true,
      condition: 'Refunds',
      id: created.branch.id,
      targets: [{ channelId: 'chn_refund' }],
    });
    expect(approved.row.config.autoApprove).toBe(true);

    const paused = await upsertGenericWebhookBranch(db, approved.row, {
      autoApprove: false,
      condition: 'Refunds',
      enabled: false,
      id: created.branch.id,
      targets: [{ channelId: 'chn_refund' }],
    });
    expect(paused.row.config.autoApprove).toBe(false);
    expect(paused.branch.enabled).toBe(false);
  });

  it('validates target Channel membership via assertChannelDelivery', async () => {
    mocks.assertChannelDelivery.mockRejectedValue(
      new ChannelDeliveryError('This Agent is not a member of that Channel.'),
    );
    const initial = await seedWebhook(true);
    await expect(
      upsertGenericWebhookBranch(db, initial, {
        condition: 'Refunds',
        targets: [{ channelId: 'chn_forbidden' }],
      }),
    ).rejects.toThrow('not a member');
  });

  it('surfaces optimistic concurrency conflicts for competing branch edits instead of losing winners', async () => {
    const initial = await seedWebhook();
    const results = await Promise.allSettled(
      ['chn_a', 'chn_b'].map((channelId) =>
        upsertGenericWebhookBranch(db, initial, {
          condition: `Alerts for ${channelId}`,
          targets: [{ channelId }],
        }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { message: expect.stringMatching(/reload/i) },
    });
    const winner = results.find((r) => r.status === 'fulfilled');
    expect((await model.findById(initial.id))?.config).toEqual(winner?.value.row.config);

    // Delayed removal after another edit commits is rejected; retrying against latest preserves both
    const { branch, row } = await upsertGenericWebhookBranch(db, await seedWebhook(), {
      condition: 'Alerts',
      targets: [{ channelId: 'chn_old' }],
    });
    const latest = await updateGenericWebhook(db, row, { topicMode: 'reuse' });
    await expect(removeGenericWebhookBranch(db, row, branch.id)).rejects.toThrow(/reload/i);
    const removed = await removeGenericWebhookBranch(db, latest, branch.id);
    expect(removed.config.topicMode).toBe('reuse');
    expect(removed.config.branches).toBeUndefined();
  });

  it('lazily migrates historical DB rows (including 20 conditional routes and paused targets) without losing paused destinations', async () => {
    // 1. Historical row with 20 conditional routes preserves all 20 when edited
    const twentyRoutes = Array.from({ length: MAX_INBOUND_WEBHOOK_ROUTES }, (_, i) => ({
      channelId: `chn_${i + 1}`,
      id: `rt_${i + 1}`,
      instructions: `Rule ${i + 1}`,
    }));
    const seededTwenty = await model.create({
      agentId,
      config: { autoApprove: true, routes: twentyRoutes, topicMode: 'new' },
      kind: 'generic',
      name: 'Twenty conditional routes',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    });
    if (seededTwenty.kind !== 'generic') throw new Error('expected generic');

    const updatedTwenty = await upsertGenericWebhookBranch(db, seededTwenty, {
      condition: 'Updated rule 1',
      id: 'rt_1',
      targets: [{ channelId: 'chn_1', id: 'rt_1' }],
    });
    expect(updatedTwenty.row.config.routes).toBeUndefined();
    const conditionals = updatedTwenty.row.config.branches!.filter((b) => !b.fallback);
    expect(conditionals).toHaveLength(20);
    expect(conditionals.at(-1)).toMatchObject({
      condition: 'Rule 20',
      id: 'rt_20',
      targets: [{ channelId: 'chn_20', id: 'rt_20' }],
    });

    // 2. Historical row with enabled unconditional destination A and paused destination B preserves B on branch edit and allows re-enabling B
    const seededPaused = await model.create({
      agentId,
      config: {
        autoApprove: true,
        routes: [
          { channelId: 'chn_active', id: 'rt_active' },
          { channelId: 'chn_paused', enabled: false, fallback: true, id: 'rt_paused' },
        ],
        topicMode: 'new',
      },
      kind: 'generic',
      name: 'Legacy paused destination',
      secret: 'token',
      status: 'active',
      verification: { scheme: 'bearer_token' },
    });
    if (seededPaused.kind !== 'generic') throw new Error('expected generic');

    const addedCond = await upsertGenericWebhookBranch(db, seededPaused, {
      condition: 'VIP issues',
      targets: [{ channelId: 'chn_vip' }],
    });
    expect(addedCond.row.config.routes).toBeUndefined();
    const migratedElse = addedCond.row.config.branches!.find((b) => b.fallback)!;
    expect(migratedElse.targets).toEqual([
      { channelId: 'chn_active', id: 'rt_active' },
      { channelId: 'chn_paused', enabled: false, id: 'rt_paused' },
    ]);
    // Runtime delivery plan skips paused rt_paused
    expect(resolveWebhookDeliveryPlan(addedCond.row)).toEqual({
      branches: [
        {
          condition: 'VIP issues',
          id: addedCond.branch.id,
          targets: addedCond.branch.targets,
        },
        {
          fallback: true,
          id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
          targets: [{ channelId: 'chn_active', id: 'rt_active' }],
        },
      ],
      kind: 'branches',
    });

    // Re-enabling rt_paused via upsertGenericWebhookBranch activates both targets
    const reEnabled = await upsertGenericWebhookBranch(db, addedCond.row, {
      fallback: true,
      id: migratedElse.id,
      targets: [
        { channelId: 'chn_active', id: 'rt_active' },
        { channelId: 'chn_paused', enabled: true, id: 'rt_paused' },
      ],
    });
    expect(reEnabled.branch.targets).toEqual([
      { channelId: 'chn_active', id: 'rt_active' },
      { channelId: 'chn_paused', id: 'rt_paused' },
    ]);
  });
});
