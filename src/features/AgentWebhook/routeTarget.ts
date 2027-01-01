import {
  DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  type InboundWebhookBranchInput,
  type InboundWebhookBranchItem,
  type InboundWebhookBranchTargetItem,
  type InboundWebhookDeliveryTargets,
  type InboundWebhookItem,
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

/** Deduplicated active Channel/Thread targets across all enabled branches. */
export const uniqueActiveWebhookTargets = (
  item: Pick<InboundWebhookItem, 'branches'>,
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
  for (const branch of item.branches ?? []) {
    if (!branch.enabled) continue;
    for (const target of branch.targets) {
      if (target.enabled === false) continue;
      const key = routeTargetKey(target.channelId, target.threadId);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(target);
    }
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

/** Canonical ordered `if / else-if / else` branches of a webhook item. */
export const branchesOfWebhookItem = (
  item: Pick<InboundWebhookItem, 'branches'>,
): InboundWebhookBranchItem[] =>
  item.branches?.length ? ensureTrailingElseBranch(item.branches) : [];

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
      ...(target.enabled === false ? { enabled: false } : {}),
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
