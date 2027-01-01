import {
  DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  type InboundWebhookBranchInput,
  type InboundWebhookBranchItem,
  type InboundWebhookBranchTargetItem,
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

/** Whether the Agent's direct Channel is already claimed by another target in the taken set. */
export const isDirectChannelTaken = (
  direct: DeliveryTargetDirectChannel,
  taken: ReadonlySet<string>,
): boolean =>
  taken.has(INBOUND_WEBHOOK_DIRECT_CHANNEL) ||
  (direct.channelId !== null && taken.has(routeTargetKey(direct.channelId)));

/**
 * Targets (`channelId` or `channelId:threadId`) already claimed within a single branch's parallel
 * target list. `editingTargetKey` (or `editingId`) lets the row being changed keep its own target.
 * Targets in OTHER branches are NOT marked taken because different `if / else-if / else` branches
 * may deliver to the same Channel.
 */
export const takenBranchTargets = (
  targets: ReadonlyArray<{
    channelId: string;
    id?: string;
    isDirect?: boolean;
    threadId?: string | null;
  }>,
  editingId?: string,
): Set<string> => {
  const taken = new Set<string>();
  for (const target of targets) {
    if (editingId && target.id === editingId) continue;
    taken.add(routeTargetKey(target.channelId, target.threadId));
    if (
      (target.isDirect || target.channelId === INBOUND_WEBHOOK_DIRECT_CHANNEL) &&
      !target.threadId
    )
      taken.add(INBOUND_WEBHOOK_DIRECT_CHANNEL);
  }
  return taken;
};

/**
 * Targets (`channelId` or `channelId:threadId`) already claimed by another route of this webhook.
 * `editing` is the route being changed, which may keep its own target.
 */
export const takenRouteTargets = (
  item: Pick<InboundWebhookItem, 'routes'>,
  editing?: Pick<InboundWebhookRouteItem, 'id'>,
): Set<string> => takenBranchTargets(item.routes ?? [], editing?.id);

/** Whether the Channel timeline and every listed Thread of it are already claimed. */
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

/** Deduplicated active Channel/Thread targets across all enabled branches (or legacy routes). */
export const uniqueActiveWebhookTargets = (
  item: Pick<InboundWebhookItem, 'branches' | 'routes'>,
): Array<{
  channelId: string;
  channelTitle: string | null;
  isDirect?: boolean;
  projectId: string | null;
  threadId: string | null;
  threadTitle: string | null;
}> => {
  const seen = new Set<string>();
  const out: Array<{
    channelId: string;
    channelTitle: string | null;
    isDirect?: boolean;
    projectId: string | null;
    threadId: string | null;
    threadTitle: string | null;
  }> = [];
  if (item.branches?.length) {
    for (const branch of item.branches) {
      if (!branch.enabled) continue;
      for (const target of branch.targets) {
        const key = routeTargetKey(target.channelId, target.threadId);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(target);
      }
    }
    return out;
  }
  for (const route of item.routes ?? []) {
    if (!route.enabled) continue;
    const key = routeTargetKey(route.channelId, route.threadId);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(route);
  }
  return out;
};

/** Ensure a branch list always ends with exactly one trailing `fallback: true` ("otherwise") branch. */
export const ensureTrailingElseBranch = (
  branches: readonly InboundWebhookBranchItem[],
): InboundWebhookBranchItem[] => {
  if (branches.length === 0) return [];
  const conditionals = branches.filter((b) => !b.fallback);
  const elseBranch = branches.find((b) => b.fallback) ?? {
    condition: '',
    enabled: true,
    fallback: true,
    id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
    targets: [],
  };
  if (conditionals.length === 0 && elseBranch.targets.length === 0 && !elseBranch.hiddenTargetCount)
    return [];
  return [...conditionals, elseBranch];
};

/** Project legacy `item.routes` onto `InboundWebhookBranchItem[]` when `item.branches` is absent. */
export const branchesOfWebhookItem = (
  item: Pick<InboundWebhookItem, 'branches' | 'routes'>,
): InboundWebhookBranchItem[] => {
  if (item.branches?.length) return ensureTrailingElseBranch(item.branches);
  const routes = item.routes ?? [];
  if (!routes.length) return [];
  const conditionals: InboundWebhookBranchItem[] = [];
  const elseRoutes: InboundWebhookRouteItem[] = [];
  for (const route of routes) {
    if (!route.fallback && route.instructions.trim()) {
      conditionals.push({
        condition: route.instructions.trim(),
        enabled: route.enabled,
        id: route.id,
        targets: [
          {
            channelId: route.channelId,
            channelTitle: route.channelTitle,
            id: route.id,
            instructions: '',
            ...(route.isDirect ? { isDirect: true } : {}),
            projectId: route.projectId,
            threadId: route.threadId,
            threadTitle: route.threadTitle,
          },
        ],
      });
    } else {
      elseRoutes.push(route);
    }
  }
  const anyElseEnabled = elseRoutes.some((r) => r.enabled);
  const chosenElse = anyElseEnabled ? elseRoutes.filter((r) => r.enabled) : elseRoutes;
  return ensureTrailingElseBranch([
    ...conditionals,
    {
      condition: '',
      enabled: elseRoutes.length === 0 ? true : anyElseEnabled,
      fallback: true,
      id: chosenElse.length === 1 ? chosenElse[0].id : DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
      targets: chosenElse.map((r) => ({
        channelId: r.channelId,
        channelTitle: r.channelTitle,
        id: r.id,
        instructions: '',
        ...(r.isDirect ? { isDirect: true } : {}),
        projectId: r.projectId,
        threadId: r.threadId,
        threadTitle: r.threadTitle,
      })),
    },
  ]);
};

/** Initial draft branches when creating a new webhook: direct Channel in default branch when available. */
export const defaultDraftBranches = (
  targets: InboundWebhookDeliveryTargets | undefined,
  createId: () => string = () => crypto.randomUUID(),
): InboundWebhookBranchItem[] => {
  if (!targets?.available || !targets.directChannel) return [];
  return [
    {
      condition: '',
      enabled: true,
      fallback: true,
      id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
      targets: [
        {
          channelId: directChannelTargetId(targets.directChannel),
          channelTitle: targets.directChannel.title,
          id: createId(),
          instructions: '',
          isDirect: true,
          projectId: null,
          threadId: null,
          threadTitle: null,
        },
      ],
    },
  ];
};

/** Add or update an unsaved draft branch on a webhook being created. */
export const upsertDraftBranch = (
  branches: readonly InboundWebhookBranchItem[],
  input: InboundWebhookBranchInput,
  metas: readonly DraftRouteMeta[],
  createId: () => string = () => crypto.randomUUID(),
): InboundWebhookBranchItem[] => {
  const existing =
    branches.length > 0
      ? ensureTrailingElseBranch(branches)
      : [
          {
            condition: '',
            enabled: true,
            fallback: true,
            id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
            targets: [],
          } satisfies InboundWebhookBranchItem,
        ];
  const elseIdx = existing.findIndex((b) => b.fallback);
  const isFallback =
    Boolean(input.fallback) || (Boolean(input.id) && existing[elseIdx]?.id === input.id);
  const matchIdx = isFallback
    ? elseIdx
    : input.id
      ? existing.findIndex((b) => b.id === input.id && !b.fallback)
      : -1;
  const previous = matchIdx >= 0 ? existing[matchIdx] : undefined;

  const builtTargets: InboundWebhookBranchTargetItem[] = input.targets.map((target, index) => {
    const meta = metas[index] ?? { channelTitle: null, threadTitle: null };
    return {
      channelId: target.channelId,
      channelTitle: meta.channelTitle,
      id: target.id ?? createId(),
      instructions: target.instructions?.trim() ?? '',
      ...(meta.isDirect ? { isDirect: true } : {}),
      projectId: null,
      threadId: target.threadId ?? null,
      threadTitle: target.threadId ? meta.threadTitle : null,
    };
  });

  const saved: InboundWebhookBranchItem = {
    condition: isFallback ? '' : (input.condition?.trim() ?? ''),
    enabled: input.enabled ?? previous?.enabled ?? true,
    ...(isFallback ? { fallback: true } : {}),
    id: previous?.id ?? input.id ?? (isFallback ? DEFAULT_WEBHOOK_ELSE_BRANCH_ID : createId()),
    targets: builtTargets,
  };

  const next =
    matchIdx >= 0
      ? existing.map((b, i) => (i === matchIdx ? saved : b))
      : [...existing.slice(0, elseIdx), saved, ...existing.slice(elseIdx)];
  return ensureTrailingElseBranch(next);
};

export const setDraftBranchEnabled = (
  branches: readonly InboundWebhookBranchItem[],
  branchId: string,
  enabled: boolean,
): InboundWebhookBranchItem[] =>
  branches.map((entry) => (entry.id === branchId ? { ...entry, enabled } : entry));

export const removeDraftBranch = (
  branches: readonly InboundWebhookBranchItem[],
  branchId: string,
): InboundWebhookBranchItem[] => {
  const target = branches.find((entry) => entry.id === branchId);
  if (!target) return [...branches];
  const next = target.fallback
    ? branches.map((entry) =>
        entry.id === branchId ? { ...entry, enabled: true, targets: [] } : entry,
      )
    : branches.filter((entry) => entry.id !== branchId);
  return ensureTrailingElseBranch(next);
};

export const reorderDraftBranches = (
  branches: readonly InboundWebhookBranchItem[],
  branchIds: readonly string[],
): InboundWebhookBranchItem[] => {
  const conditionals = branches.filter((b) => !b.fallback);
  const elseBranch = branches.find((b) => b.fallback);
  const byId = new Map(conditionals.map((b) => [b.id, b]));
  const ordered = branchIds
    .map((id) => byId.get(id))
    .filter((b): b is InboundWebhookBranchItem => !!b);
  return ensureTrailingElseBranch([...ordered, ...(elseBranch ? [elseBranch] : [])]);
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
