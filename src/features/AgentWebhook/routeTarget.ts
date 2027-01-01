import {
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  type InboundWebhookChannelRouteInput,
  type InboundWebhookDeliveryTargets,
  type InboundWebhookItem,
  type InboundWebhookRouteItem,
} from '@lobechat/types';

export type DeliveryTargetChannel = InboundWebhookDeliveryTargets['channels'][number];
export type DeliveryTargetDirectChannel = NonNullable<
  InboundWebhookDeliveryTargets['directChannel']
>;

export interface DraftRouteMeta {
  channelTitle: string | null;
  isDirect?: boolean;
  threadTitle: string | null;
}

/** Canonical key for one route destination: either the Channel timeline or a specific Thread. */
export const routeTargetKey = (channelId: string, threadId?: string | null): string =>
  threadId ? `${channelId}:${threadId}` : channelId;

/** Target key used for the Agent's direct Channel before or after it has been opened. */
export const directChannelTargetId = (direct: DeliveryTargetDirectChannel): string =>
  direct.channelId ?? INBOUND_WEBHOOK_DIRECT_CHANNEL;

/** Whether the Agent's direct Channel is already claimed by another route of this webhook. */
export const isDirectChannelTaken = (
  direct: DeliveryTargetDirectChannel,
  taken: ReadonlySet<string>,
): boolean =>
  taken.has(INBOUND_WEBHOOK_DIRECT_CHANNEL) ||
  (direct.channelId !== null && taken.has(routeTargetKey(direct.channelId)));

/**
 * Targets (`channelId` or `channelId:threadId`) already claimed by another route of this webhook.
 * `editing` is the route being changed, which may keep its own target.
 */
export const takenRouteTargets = (
  item: Pick<InboundWebhookItem, 'routes'>,
  editing?: Pick<InboundWebhookRouteItem, 'id'>,
): Set<string> => {
  const taken = new Set<string>();
  for (const route of item.routes ?? []) {
    if (route.id === editing?.id) continue;
    taken.add(routeTargetKey(route.channelId, route.threadId));
    if (route.isDirect && !route.threadId) taken.add(INBOUND_WEBHOOK_DIRECT_CHANNEL);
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

/** Initial draft routes when creating a new webhook: direct Channel (every call) when available. */
export const defaultDraftRoutes = (
  targets: InboundWebhookDeliveryTargets | undefined,
  createId: () => string = () => crypto.randomUUID(),
): InboundWebhookRouteItem[] => {
  if (!targets?.available || !targets.directChannel) return [];
  return [
    {
      channelId: directChannelTargetId(targets.directChannel),
      channelTitle: targets.directChannel.title,
      enabled: true,
      id: createId(),
      instructions: '',
      isDirect: true,
      projectId: null,
      threadId: null,
      threadTitle: null,
    },
  ];
};

/** Add or update an unsaved draft route on a webhook that has not been created yet. */
export const upsertDraftRoute = (
  routes: InboundWebhookRouteItem[],
  input: InboundWebhookChannelRouteInput,
  meta: DraftRouteMeta,
  createId: () => string = () => crypto.randomUUID(),
): InboundWebhookRouteItem[] => {
  const nextItem: InboundWebhookRouteItem = {
    channelId: input.channelId,
    channelTitle: meta.channelTitle,
    enabled: input.enabled ?? true,
    ...(input.fallback && { fallback: true }),
    id: input.id ?? createId(),
    instructions: input.instructions?.trim() ?? '',
    ...(meta.isDirect ? { isDirect: true } : {}),
    projectId: null,
    threadId: input.threadId ?? null,
    threadTitle: input.threadId ? meta.threadTitle : null,
  };
  if (input.id) {
    return routes.map((entry) => (entry.id === input.id ? nextItem : entry));
  }
  const targetKey = routeTargetKey(nextItem.channelId, nextItem.threadId);
  const existingIndex = routes.findIndex(
    (entry) =>
      routeTargetKey(entry.channelId, entry.threadId) === targetKey ||
      (!!meta.isDirect && !!entry.isDirect && !entry.threadId && !nextItem.threadId),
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
