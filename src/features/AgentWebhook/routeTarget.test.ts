import type { ChannelListItem, InboundWebhookItem, InboundWebhookRouteItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { activeRouteCount, routableChannels, takenRouteChannels } from './routeTarget';

const channel = (patch: Partial<ChannelListItem>) =>
  ({ agentId: null, id: 'ch_1', status: 'active', ...patch }) as ChannelListItem;

const route = (patch: Partial<InboundWebhookRouteItem>) =>
  ({
    channelId: 'ch_1',
    channelTitle: 'Alerts',
    enabled: true,
    id: 'rt_1',
    instructions: 'Post failures',
    projectId: null,
    threadId: null,
    threadTitle: null,
    ...patch,
  }) as InboundWebhookRouteItem;

const webhook = (patch: {
  delivery?: { channelId: string; threadId?: string };
  routes?: InboundWebhookRouteItem[];
}) =>
  ({
    routes: patch.routes,
    source: { autoApprove: true, delivery: patch.delivery, kind: 'generic', topicMode: 'new' },
  }) as Pick<InboundWebhookItem, 'routes' | 'source'>;

describe('routableChannels', () => {
  it('lists the active, joined Channels the agent is a member of', () => {
    const channels = [
      channel({ agentIds: ['agt_1', 'agt_2'], id: 'member' }),
      channel({ agentIds: ['agt_2'], id: 'other-agent' }),
      channel({ agentIds: ['agt_1'], id: 'archived', status: 'archived' }),
      channel({ agentIds: ['agt_1'], id: 'not-joined', joined: false }),
    ];

    expect(routableChannels(channels, 'agt_1').map((item) => item.id)).toEqual(['member']);
  });

  it("leaves out the agent's own direct conversation", () => {
    const channels = [
      channel({ agentId: 'agt_1', agentIds: ['agt_1'], id: 'direct' }),
      channel({ agentIds: ['agt_1'], id: 'group' }),
    ];

    expect(routableChannels(channels, 'agt_1').map((item) => item.id)).toEqual(['group']);
  });

  it('is empty before the list loads', () => {
    expect(routableChannels(undefined, 'agt_1')).toEqual([]);
  });
});

describe('takenRouteChannels', () => {
  it('marks Channels another route or the delivery already posts to', () => {
    const taken = takenRouteChannels(
      webhook({
        delivery: { channelId: 'ch_delivery' },
        routes: [route({ channelId: 'ch_route', id: 'rt_1' })],
      }),
    );

    expect([...taken]).toEqual([
      ['ch_delivery', 'delivery'],
      ['ch_route', 'route'],
    ]);
  });

  it('leaves a Channel free when only one of its Threads is a target', () => {
    const taken = takenRouteChannels(
      webhook({
        delivery: { channelId: 'ch_delivery', threadId: 'cht_1' },
        routes: [route({ channelId: 'ch_route', threadId: 'cht_2' })],
      }),
    );

    expect(taken.size).toBe(0);
  });

  it('lets the route being edited keep its own Channel', () => {
    const editing = route({ channelId: 'ch_route', id: 'rt_1' });
    const taken = takenRouteChannels(
      webhook({ routes: [editing, route({ channelId: 'ch_other', id: 'rt_2' })] }),
      editing,
    );

    expect([...taken.keys()]).toEqual(['ch_other']);
  });
});

describe('activeRouteCount', () => {
  it('counts the routes that are not paused', () => {
    expect(activeRouteCount({ routes: [route({}), route({ enabled: false, id: 'rt_2' })] })).toBe(
      1,
    );
    expect(activeRouteCount({})).toBe(0);
  });
});
