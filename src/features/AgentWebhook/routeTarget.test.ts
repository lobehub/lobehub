import type { InboundWebhookRouteItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  type DeliveryTargetChannel,
  firstAvailableThreadId,
  isChannelFullyTaken,
  routeTargetKey,
  takenRouteTargets,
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
