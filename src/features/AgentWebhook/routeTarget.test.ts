import { INBOUND_WEBHOOK_DIRECT_CHANNEL, type InboundWebhookRouteItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  branchesOfWebhookItem,
  defaultDraftBranches,
  defaultDraftRoutes,
  type DeliveryTargetChannel,
  directChannelTargetId,
  firstAvailableThreadId,
  isChannelFullyTaken,
  isDirectChannelTaken,
  removeDraftBranch,
  removeDraftRoute,
  reorderDraftBranches,
  routeTargetKey,
  setDraftBranchEnabled,
  setDraftRouteEnabled,
  takenBranchTargets,
  takenRouteTargets,
  uniqueActiveWebhookTargets,
  upsertDraftBranch,
  upsertDraftRoute,
} from './routeTarget';

const channel = (patch: Partial<DeliveryTargetChannel> = {}): DeliveryTargetChannel => ({
  channelId: 'ch_1',
  threads: [],
  title: 'Alerts',
  ...patch,
});

const route = (patch: Partial<InboundWebhookRouteItem> = {}): InboundWebhookRouteItem => ({
  channelId: 'ch_1',
  channelTitle: 'Alerts',
  enabled: true,
  id: 'rt_1',
  instructions: 'Post failures',
  projectId: null,
  threadId: null,
  threadTitle: null,
  ...patch,
});

describe('takenRouteTargets', () => {
  it('marks each route destination by channel and optional thread', () => {
    const taken = takenRouteTargets({
      routes: [
        route({ channelId: 'ch_1', id: 'rt_1', threadId: null }),
        route({ channelId: 'ch_2', id: 'rt_2', threadId: 'cht_1' }),
      ],
    });

    expect([...taken]).toEqual(['ch_1', 'ch_2:cht_1']);
  });

  it('lets the route being edited keep its own destination', () => {
    const editing = route({ channelId: 'ch_1', id: 'rt_1', threadId: 'cht_1' });
    const taken = takenRouteTargets(
      { routes: [editing, route({ channelId: 'ch_2', id: 'rt_2' })] },
      editing,
    );

    expect([...taken]).toEqual(['ch_2']);
  });

  it('marks direct Channel routes under both their channel id and the direct sentinel', () => {
    const taken = takenRouteTargets({
      routes: [route({ channelId: 'ch_dm', id: 'rt_dm', isDirect: true })],
    });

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

describe('draft route helpers', () => {
  it('adds, edits, toggles and removes unsaved draft routes', () => {
    const first = upsertDraftRoute(
      [],
      { channelId: 'ch_1', instructions: 'Refund requests', threadId: 'cht_1' },
      { channelTitle: 'Support', threadTitle: 'Refunds' },
      () => 'draft_1',
    );
    expect(first).toEqual([
      {
        channelId: 'ch_1',
        channelTitle: 'Support',
        enabled: true,
        id: 'draft_1',
        instructions: 'Refund requests',
        projectId: null,
        threadId: 'cht_1',
        threadTitle: 'Refunds',
      },
    ]);

    const editedToTimeline = upsertDraftRoute(
      first,
      { channelId: 'ch_1', id: 'draft_1', instructions: 'All support mails' },
      { channelTitle: 'Support', threadTitle: 'Refunds' },
    );
    expect(editedToTimeline[0]).toMatchObject({
      id: 'draft_1',
      instructions: 'All support mails',
      threadId: null,
      threadTitle: null,
    });

    const fallback = upsertDraftRoute(
      editedToTimeline,
      { channelId: 'ch_1', fallback: true, id: 'draft_1' },
      { channelTitle: 'Support', threadTitle: null },
    );
    const paused = setDraftRouteEnabled(fallback, 'draft_1', false);
    expect(paused[0]).toMatchObject({ fallback: true, instructions: '' });
    expect(paused[0].enabled).toBe(false);

    expect(removeDraftRoute(paused, 'draft_1')).toEqual([]);
  });

  it('replaces an existing draft targeting the same Channel and Thread instead of duplicating it', () => {
    const initial = upsertDraftRoute(
      [],
      { channelId: 'ch_1', instructions: 'First rule' },
      { channelTitle: 'Support', threadTitle: null },
      () => 'draft_1',
    );
    const updated = upsertDraftRoute(
      initial,
      { channelId: 'ch_1', instructions: 'Updated rule' },
      { channelTitle: 'Support', threadTitle: null },
      () => 'draft_2',
    );

    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ id: 'draft_1', instructions: 'Updated rule' });
  });

  it('seeds a default direct Channel draft route when available and handles blank instructions', () => {
    expect(defaultDraftRoutes(undefined)).toEqual([]);
    expect(defaultDraftRoutes({ available: false, channels: [], directChannel: null })).toEqual([]);
    expect(
      defaultDraftRoutes(
        {
          available: true,
          channels: [],
          directChannel: { channelId: null, title: 'Mail Bot' },
        },
        () => 'draft_dm',
      ),
    ).toEqual([
      {
        channelId: INBOUND_WEBHOOK_DIRECT_CHANNEL,
        channelTitle: 'Mail Bot',
        enabled: true,
        id: 'draft_dm',
        instructions: '',
        isDirect: true,
        projectId: null,
        threadId: null,
        threadTitle: null,
      },
    ]);

    const updated = upsertDraftRoute(
      [
        {
          channelId: INBOUND_WEBHOOK_DIRECT_CHANNEL,
          channelTitle: 'Mail Bot',
          enabled: true,
          id: 'draft_dm',
          instructions: 'Only VIP',
          isDirect: true,
          projectId: null,
          threadId: null,
          threadTitle: null,
        },
      ],
      { channelId: 'ch_dm', instructions: '' },
      { channelTitle: 'Mail Bot', isDirect: true, threadTitle: null },
      () => 'draft_2',
    );
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({
      channelId: 'ch_dm',
      id: 'draft_dm',
      instructions: '',
      isDirect: true,
    });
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

    // Projecting legacy routes produces ordered conditional + trailing else branches
    expect(
      branchesOfWebhookItem({
        routes: [
          route({ channelId: 'ch_1', id: 'rt_1', instructions: 'Paid issues' }),
          route({
            channelId: 'ch_dm',
            fallback: true,
            id: 'rt_dm',
            instructions: '',
            isDirect: true,
          }),
        ],
      }),
    ).toMatchObject([
      { condition: 'Paid issues', id: 'rt_1', targets: [{ channelId: 'ch_1' }] },
      { fallback: true, id: 'rt_dm', targets: [{ channelId: 'ch_dm', isDirect: true }] },
    ]);
  });
});
