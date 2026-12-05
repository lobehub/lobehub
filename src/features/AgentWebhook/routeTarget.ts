import type {
  InboundWebhookDeliveryTargets,
  InboundWebhookItem,
  InboundWebhookRouteItem,
} from '@lobechat/types';

export type DeliveryTargetChannel = InboundWebhookDeliveryTargets['channels'][number];

/** Canonical key for one route destination: either the Channel timeline or a specific Thread. */
export const routeTargetKey = (channelId: string, threadId?: string | null): string =>
  threadId ? `${channelId}:${threadId}` : channelId;

/**
 * Targets (`channelId` or `channelId:threadId`) already claimed by another route of this webhook.
 * A fallback `delivery` target does not block creating a route on the same destination: active
 * routes take precedence and fall back to `delivery` only when paused or removed. `editing` is
 * the route being changed, which may keep its own target.
 */
export const takenRouteTargets = (
  item: Pick<InboundWebhookItem, 'routes'>,
  editing?: Pick<InboundWebhookRouteItem, 'id'>,
): Set<string> => {
  const taken = new Set<string>();
  for (const route of item.routes ?? []) {
    if (route.id === editing?.id) continue;
    taken.add(routeTargetKey(route.channelId, route.threadId));
  }
  return taken;
};

/** Whether the Channel timeline and every listed Thread of it are already claimed by routes. */
export const isChannelFullyTaken = (
  channel: DeliveryTargetChannel,
  taken: ReadonlySet<string>,
): boolean => {
  if (!taken.has(routeTargetKey(channel.channelId))) return false;
  return channel.threads.every((thread) =>
    taken.has(routeTargetKey(channel.channelId, thread.threadId)),
  );
};

/**
 * Default destination when picking a Channel: its timeline when free, otherwise the first
 * unclaimed Thread.
 */
export const firstAvailableThreadId = (
  channel: DeliveryTargetChannel,
  taken: ReadonlySet<string>,
): string | undefined => {
  if (!taken.has(routeTargetKey(channel.channelId))) return undefined;
  return channel.threads.find(
    (thread) => !taken.has(routeTargetKey(channel.channelId, thread.threadId)),
  )?.threadId;
};
