import { INBOUND_WEBHOOK_DIRECT_CHANNEL } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  branchesOfWebhookItem,
  defaultDraftBranches,
  type DeliveryTargetChannel,
  directChannelTargetId,
  firstAvailableThreadId,
  isChannelFullyTaken,
  isDirectChannelTaken,
  removeDraftBranch,
  reorderDraftBranches,
  routeTargetKey,
  setDraftBranchEnabled,
  takenBranchTargets,
  uniqueActiveWebhookTargets,
  upsertDraftBranch,
} from './routeTarget';

const channel = (patch: Partial<DeliveryTargetChannel> = {}): DeliveryTargetChannel => ({
  channelId: 'ch_1',
  threads: [],
  title: 'Alerts',
  ...patch,
});

describe('takenBranchTargets', () => {
  it('marks each target destination within a branch by channel and optional thread', () => {
    const taken = takenBranchTargets([
      { channelId: 'ch_1', id: 'tg_1', threadId: null },
      { channelId: 'ch_2', id: 'tg_2', threadId: 'cht_1' },
    ]);

    expect([...taken]).toEqual(['ch_1', 'ch_2:cht_1']);
  });

  it('lets the target row being edited keep its own destination', () => {
    const taken = takenBranchTargets(
      [
        { channelId: 'ch_1', id: 'tg_1', threadId: 'cht_1' },
        { channelId: 'ch_2', id: 'tg_2', threadId: null },
      ],
      'tg_1',
    );

    expect([...taken]).toEqual(['ch_2']);
  });

  it('marks direct Channel targets under both their channel id and the direct sentinel', () => {
    const taken = takenBranchTargets([{ channelId: 'ch_dm', id: 'tg_dm', isDirect: true }]);

    expect(isDirectChannelTaken({ channelId: 'ch_dm', title: 'Agent' }, taken)).toBe(true);
    expect(isDirectChannelTaken({ channelId: null, title: 'Agent' }, taken)).toBe(true);
    expect(directChannelTargetId({ channelId: 'ch_dm', title: 'Agent' })).toBe('ch_dm');
    expect(directChannelTargetId({ channelId: null, title: 'Agent' })).toBe(
      INBOUND_WEBHOOK_DIRECT_CHANNEL,
    );
  });
});

describe('isChannelFullyTaken', () => {
  it('treats a threadless Channel as taken once its timeline has a route', () => {
    const target = channel({ channelId: 'ch_1', threads: [] });

    expect(isChannelFullyTaken(target, new Set())).toBe(false);
    expect(isChannelFullyTaken(target, new Set([routeTargetKey('ch_1')]))).toBe(true);
  });

  it('keeps a Channel pickable while at least one Thread or its timeline is free', () => {
    const target = channel({
      channelId: 'ch_1',
      threads: [
        { threadId: 'cht_1', title: 'Deploys' },
        { threadId: 'cht_2', title: 'Incidents' },
      ],
    });

    expect(isChannelFullyTaken(target, new Set([routeTargetKey('ch_1')]))).toBe(false);
    expect(
      isChannelFullyTaken(
        target,
        new Set([routeTargetKey('ch_1'), routeTargetKey('ch_1', 'cht_1')]),
      ),
    ).toBe(false);
    expect(
      isChannelFullyTaken(
        target,
        new Set([
          routeTargetKey('ch_1'),
          routeTargetKey('ch_1', 'cht_1'),
          routeTargetKey('ch_1', 'cht_2'),
        ]),
      ),
    ).toBe(true);
  });
});

describe('firstAvailableThreadId', () => {
  it('prefers the Channel timeline when unclaimed and otherwise picks the first free Thread', () => {
    const target = channel({
      channelId: 'ch_1',
      threads: [
        { threadId: 'cht_1', title: 'Deploys' },
        { threadId: 'cht_2', title: 'Incidents' },
      ],
    });

    expect(firstAvailableThreadId(target, new Set())).toBeUndefined();
    expect(firstAvailableThreadId(target, new Set([routeTargetKey('ch_1')]))).toBe('cht_1');
    expect(
      firstAvailableThreadId(
        target,
        new Set([routeTargetKey('ch_1'), routeTargetKey('ch_1', 'cht_1')]),
      ),
    ).toBe('cht_2');
  });
});

describe('piecewise branch draft and target helpers', () => {
  it('scopes taken targets to a single branch so different branches can reuse the same Channel', () => {
    const taken = takenBranchTargets(
      [
        { channelId: 'ch_support', id: 'row_1', threadId: null },
        { channelId: 'ch_oncall', id: 'row_2', threadId: 'cht_p0' },
      ],
      'row_1',
    );
    expect([...taken]).toEqual(['ch_oncall:cht_p0']);
  });

  it('seeds default direct Channel on trailing else branch and inserts conditional branches above it', () => {
    const seeded = defaultDraftBranches(
      {
        available: true,
        channels: [],
        directChannel: { channelId: null, title: 'Support Bot' },
      },
      () => 'tg_dm',
    );
    expect(seeded).toEqual([
      {
        condition: '',
        enabled: true,
        fallback: true,
        id: 'br_else',
        targets: [
          {
            channelId: INBOUND_WEBHOOK_DIRECT_CHANNEL,
            channelTitle: 'Support Bot',
            id: 'tg_dm',
            instructions: '',
            isDirect: true,
            projectId: null,
            threadId: null,
            threadTitle: null,
          },
        ],
      },
    ]);

    let seq = 1;
    const withPaid = upsertDraftBranch(
      seeded,
      {
        condition: 'Paid user ticket',
        targets: [
          { channelId: 'ch_support', instructions: 'Ticket format' },
          { channelId: 'ch_oncall', threadId: 'cht_p0' },
        ],
      },
      [
        { channelTitle: 'Support', threadTitle: null },
        { channelTitle: 'Oncall', threadTitle: 'P0' },
      ],
      () => `id_${seq++}`,
    );
    expect(withPaid).toHaveLength(2);
    expect(withPaid[0]).toMatchObject({
      condition: 'Paid user ticket',
      id: 'id_3',
      targets: [
        { channelId: 'ch_support', instructions: 'Ticket format' },
        { channelId: 'ch_oncall', threadId: 'cht_p0', threadTitle: 'P0' },
      ],
    });
    expect(withPaid[1].fallback).toBe(true);

    const withGuest = upsertDraftBranch(
      withPaid,
      {
        condition: 'Guest post inquiry',
        targets: [{ channelId: 'ch_support', instructions: 'Blog summary' }],
      },
      [{ channelTitle: 'Support', threadTitle: null }],
      () => `id_${seq++}`,
    );
    expect(withGuest.map((b) => b.id)).toEqual(['id_3', 'id_5', 'br_else']);

    // Deduplicates ch_support across branches when counting unique active destinations
    expect(uniqueActiveWebhookTargets({ branches: withGuest })).toHaveLength(3);

    const reordered = reorderDraftBranches(withGuest, ['id_5', 'id_3']);
    expect(reordered.map((b) => b.id)).toEqual(['id_5', 'id_3', 'br_else']);

    const paused = setDraftBranchEnabled(reordered, 'id_5', false);
    expect(paused[0].enabled).toBe(false);

    const afterRemove = removeDraftBranch(paused, 'id_5');
    expect(afterRemove.map((b) => b.id)).toEqual(['id_3', 'br_else']);
    expect(branchesOfWebhookItem({ branches: afterRemove })).toHaveLength(2);
    expect(branchesOfWebhookItem({})).toEqual([]);
  });
});
