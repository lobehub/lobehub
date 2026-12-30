import type {
  InboundWebhookChannelRouteInput,
  InboundWebhookDeliveryTargets,
  InboundWebhookItem,
  InboundWebhookRouteItem,
} from '@lobechat/types';
import { uuid } from '@lobechat/utils';

export type DeliveryTargetChannel = InboundWebhookDeliveryTargets['channels'][number];

export interface DraftRouteMeta {
  channelTitle: string | null;
  threadTitle: string | null;
}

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

/** Add or update an unsaved draft route on a webhook that has not been created yet. */
export const upsertDraftRoute = (
  routes: InboundWebhookRouteItem[],
  input: InboundWebhookChannelRouteInput,
  meta: DraftRouteMeta,
  createId: () => string = () => uuid(),
): InboundWebhookRouteItem[] => {
  const nextItem: InboundWebhookRouteItem = {
    channelId: input.channelId,
    channelTitle: meta.channelTitle,
    enabled: input.enabled ?? true,
    id: input.id ?? createId(),
    instructions: input.instructions,
    projectId: null,
    threadId: input.threadId ?? null,
    threadTitle: input.threadId ? meta.threadTitle : null,
  };
  if (input.id) {
    return routes.map((entry) => (entry.id === input.id ? nextItem : entry));
  }
  const targetKey = routeTargetKey(nextItem.channelId, nextItem.threadId);
  const existingIndex = routes.findIndex(
    (entry) => routeTargetKey(entry.channelId, entry.threadId) === targetKey,
  );
  if (existingIndex >= 0) {
    return routes.map((entry, index) =>
      index === existingIndex ? { ...nextItem, id: entry.id } : entry,
    );
  }
  return [...routes, nextItem];
};

export const setDraftRouteEnabled = (
  routes: InboundWebhookRouteItem[],
  routeId: string,
  enabled: boolean,
): InboundWebhookRouteItem[] =>
  routes.map((entry) => (entry.id === routeId ? { ...entry, enabled } : entry));

export const removeDraftRoute = (
  routes: InboundWebhookRouteItem[],
  routeId: string,
): InboundWebhookRouteItem[] => routes.filter((entry) => entry.id !== routeId);
