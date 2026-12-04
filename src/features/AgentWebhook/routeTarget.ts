import type { ChannelListItem, InboundWebhookItem, InboundWebhookRouteItem } from '@lobechat/types';

/** Why a Channel cannot take a new route of this webhook. */
export type RouteTargetTaken = 'delivery' | 'route';

/**
 * The Channels a route of this agent's webhook can post to: active group Channels the caller has
 * joined and the agent is an active member of. The server checks membership again on every save;
 * listing only these keeps a wrong pick from reaching it. The agent's own direct conversation is
 * left out: it is named after the agent, so a route to it would read as "post to the agent".
 */
export const routableChannels = (
  channels: ChannelListItem[] | undefined,
  agentId: string,
): ChannelListItem[] =>
  (channels ?? []).filter(
    (channel) =>
      channel.status === 'active' &&
      channel.joined !== false &&
      !channel.agentId &&
      !!channel.agentIds?.includes(agentId),
  );

/**
 * Channels whose own conversation this webhook already posts to, through another route or its
 * delivery target. A Channel takes one route; a Thread of it is a different target and does not
 * count. `editing` is the route being changed, which may keep its own Channel.
 */
export const takenRouteChannels = (
  item: Pick<InboundWebhookItem, 'routes' | 'source'>,
  editing?: Pick<InboundWebhookRouteItem, 'id'>,
): Map<string, RouteTargetTaken> => {
  const taken = new Map<string, RouteTargetTaken>();
  const delivery = item.source.kind === 'generic' ? item.source.delivery : undefined;
  if (delivery && !delivery.threadId) taken.set(delivery.channelId, 'delivery');
  for (const route of item.routes ?? []) {
    if (route.id === editing?.id || route.threadId) continue;
    taken.set(route.channelId, 'route');
  }
  return taken;
};

/** Routes that post when a call arrives. */
export const activeRouteCount = (item: Pick<InboundWebhookItem, 'routes'>): number =>
  (item.routes ?? []).filter((route) => route.enabled).length;
