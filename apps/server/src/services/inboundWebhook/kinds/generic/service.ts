import { randomBytes } from 'node:crypto';

import type {
  GenericWebhookTopicMode,
  InboundWebhookBranch,
  InboundWebhookBranchInput,
  InboundWebhookBranchTarget,
  InboundWebhookBranchTargetInput,
  InboundWebhookChannelDelivery,
  InboundWebhookChannelRoute,
  InboundWebhookChannelRouteInput,
  InboundWebhookDeliverySelection,
  InboundWebhookStatus,
} from '@lobechat/types';
import {
  activeWebhookRoutes,
  DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
  genericWebhookIdentifierFromName,
  genericWebhookIdentifierOf,
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  isInboundWebhookOfKind,
  LEGACY_DELIVERY_ROUTE_ID,
  MAX_INBOUND_WEBHOOK_BRANCH_TARGETS,
  MAX_INBOUND_WEBHOOK_BRANCHES,
  MAX_INBOUND_WEBHOOK_ROUTES,
  normalizeGenericWebhookBranches,
  normalizeGenericWebhookRoutes,
  uniqueGenericWebhookIdentifier,
  webhookRouteMode,
} from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import { visibleDeliveryChannels } from '@/business/server/channel/deliveryChannels';
import { assertChannelDelivery } from '@/business/server/channel/runDelivery';
import { resolveDefaultChannelDelivery } from '@/business/server/channel/webhookDeliveryTargets';
import { getInboundWebhookLimits } from '@/business/server/inboundWebhookLimits';
import type { InboundWebhookView, InboundWebhookViewOf } from '@/database/models/inboundWebhook';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import { TopicModel } from '@/database/models/topic';
import { inboundWebhooks } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

import { receiveInboundWebhook } from '../../receiver';
import { ChannelDeliveryError } from '../../reportRun';
import { generateWebhookToken } from './token';

export interface GenericWebhookSettings {
  autoApprove?: boolean;
  /** Ordered `if / else-if / else` delivery branches (each with parallel Channel targets). */
  branches?: InboundWebhookBranchInput[];
  delivery?: InboundWebhookDeliverySelection;
  instructions?: string | null;
  name?: string | null;
  /** Legacy Channel delivery targets (direct Channel, group Channels, or Threads). */
  routes?: InboundWebhookChannelRouteInput[];
  /** `reuse` only: an existing Topic of the agent to continue; null clears it. */
  topicId?: string | null;
  topicMode?: GenericWebhookTopicMode;
}

export class GenericWebhookError extends Error {
  constructor(
    readonly code: 'invalid_route' | 'invalid_topic' | 'not_generic' | 'not_found' | 'route_limit',
    message: string,
  ) {
    super(message);
    this.name = 'GenericWebhookError';
  }
}

const clean = (value: string | null | undefined) => value?.trim() || null;

/**
 * The Topic a `reuse` webhook continues, checked against the agent and the creator: runs go out
 * as the creator, so only their own Topic of that agent can be picked. `new` keeps none.
 */
const pinnedTopic = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  agentId: string,
  topicMode: GenericWebhookTopicMode,
  topicId: string | null | undefined,
): Promise<string | undefined> => {
  if (topicMode !== 'reuse' || !topicId) return undefined;
  const topic = await new TopicModel(db, scope.userId, scope.workspaceId).findById(topicId);
  if (!topic || topic.agentId !== agentId || topic.userId !== scope.userId)
    throw new GenericWebhookError('invalid_topic', 'Pick one of your own topics of this agent.');
  return topic.id;
};

const sameTarget = (a: InboundWebhookChannelDelivery, b: InboundWebhookChannelDelivery) =>
  a.channelId === b.channelId && (a.threadId ?? undefined) === (b.threadId ?? undefined);

const newRouteId = () => `rt_${randomBytes(6).toString('hex')}`;
const newBranchId = () => `br_${randomBytes(6).toString('hex')}`;
const newTargetId = () => `tg_${randomBytes(6).toString('hex')}`;

const makeBranchTarget = (
  target: InboundWebhookChannelDelivery,
  options: { id?: string; instructions?: string } = {},
): InboundWebhookBranchTarget => {
  const instructions = options.instructions?.trim();
  const id = options.id && options.id !== LEGACY_DELIVERY_ROUTE_ID ? options.id : newTargetId();
  return {
    channelId: target.channelId,
    id,
    ...(instructions ? { instructions } : {}),
    ...(target.threadId ? { threadId: target.threadId } : {}),
  };
};

const isEmptyTopicOnlyBranches = (branches: readonly InboundWebhookBranch[]): boolean =>
  branches.length === 1 &&
  Boolean(branches[0].fallback) &&
  branches[0].enabled !== false &&
  branches[0].targets.length === 0;

const makeRoute = (
  target: InboundWebhookChannelDelivery,
  options: Omit<InboundWebhookChannelRouteInput, 'channelId' | 'threadId'> = {},
): InboundWebhookChannelRoute => {
  const instructions = options.instructions?.trim();
  const id = options.id && options.id !== LEGACY_DELIVERY_ROUTE_ID ? options.id : newRouteId();
  return {
    channelId: target.channelId,
    ...(options.enabled === false ? { enabled: false } : {}),
    ...(options.fallback && { fallback: true }),
    id,
    ...(instructions ? { instructions } : {}),
    ...(target.threadId ? { threadId: target.threadId } : {}),
  };
};

/**
 * When a legacy webhook still carries `config.delivery` that `normalizeGenericWebhookRoutes` could
 * not materialize into `existing` (either because a paused explicit route already occupies its
 * `(channelId, threadId)` target or because all 20 route slots are occupied by paused routes),
 * keep that active runtime fallback alive across route mutations until either an explicit route
 * becomes active or there is room to materialize the fallback as a real route.
 */
const carryOmittedLegacyDelivery = (
  row: InboundWebhookViewOf<'generic'>,
  existing: readonly InboundWebhookChannelRoute[],
  nextRoutes: InboundWebhookChannelRoute[],
  options?: { removedTarget?: InboundWebhookChannelDelivery },
): { delivery?: InboundWebhookChannelDelivery; routes: InboundWebhookChannelRoute[] } => {
  const legacyDelivery = row.config.delivery;
  const fallbackWasOmitted =
    !!legacyDelivery &&
    !existing.some((route) => route.id === LEGACY_DELIVERY_ROUTE_ID) &&
    activeWebhookRoutes(row.config).length === 0;
  if (!fallbackWasOmitted) return { routes: nextRoutes };

  if (options?.removedTarget && sameTarget(options.removedTarget, legacyDelivery)) {
    return { routes: nextRoutes };
  }

  if (activeWebhookRoutes({ routes: nextRoutes }).length > 0) {
    return { routes: nextRoutes };
  }

  if (
    nextRoutes.length < MAX_INBOUND_WEBHOOK_ROUTES &&
    !nextRoutes.some((route) => sameTarget(route, legacyDelivery))
  ) {
    return { routes: [...nextRoutes, makeRoute(legacyDelivery)] };
  }

  return { delivery: legacyDelivery, routes: nextRoutes };
};

const resolveDelivery = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  agentId: string,
  target: InboundWebhookDeliverySelection | undefined,
): Promise<InboundWebhookChannelDelivery | undefined> => {
  if (target === null) return undefined;
  if (target && target !== INBOUND_WEBHOOK_DIRECT_CHANNEL)
    return assertChannelDelivery(db, scope, agentId, target);

  const delivery = await resolveDefaultChannelDelivery(db, scope, agentId);
  if (target === INBOUND_WEBHOOK_DIRECT_CHANNEL && !delivery)
    throw new ChannelDeliveryError("This Agent's direct Channel is unavailable.");
  return delivery;
};

/** Resolve a route target, opening the Agent's direct Channel when `channelId === 'direct'`. */
const resolveRouteTarget = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  agentId: string,
  target: { channelId: string; threadId?: string },
): Promise<InboundWebhookChannelDelivery> => {
  if (target.channelId === INBOUND_WEBHOOK_DIRECT_CHANNEL) {
    const direct = await resolveDefaultChannelDelivery(db, scope, agentId);
    if (!direct) throw new ChannelDeliveryError("This Agent's direct Channel is unavailable.");
    return target.threadId
      ? assertChannelDelivery(db, scope, agentId, {
          channelId: direct.channelId,
          threadId: target.threadId,
        })
      : direct;
  }
  return assertChannelDelivery(db, scope, agentId, {
    channelId: target.channelId,
    ...(target.threadId ? { threadId: target.threadId } : {}),
  });
};

const resolveBranchTargets = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  agentId: string,
  entries: readonly InboundWebhookBranchTargetInput[],
  previousTargets: readonly InboundWebhookBranchTarget[] = [],
): Promise<InboundWebhookBranchTarget[]> => {
  if (entries.length > MAX_INBOUND_WEBHOOK_BRANCH_TARGETS)
    throw new GenericWebhookError(
      'route_limit',
      `A branch can have at most ${MAX_INBOUND_WEBHOOK_BRANCH_TARGETS} parallel Channel targets.`,
    );
  const built: InboundWebhookBranchTarget[] = [];
  for (const entry of entries) {
    const checked = await resolveRouteTarget(db, scope, agentId, entry);
    if (built.some((other) => sameTarget(other, checked)))
      throw new GenericWebhookError(
        'invalid_route',
        'Duplicate Channel or Thread target within the same branch.',
      );
    const matchedPrev = entry.id
      ? previousTargets.find((prev) => prev.id === entry.id)
      : previousTargets.find((prev) => sameTarget(prev, checked));
    built.push(
      makeBranchTarget(checked, {
        id: entry.id ?? matchedPrev?.id,
        instructions: entry.instructions,
      }),
    );
  }
  return built;
};

const buildInitialBranches = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  agentId: string,
  entries: readonly InboundWebhookBranchInput[],
): Promise<InboundWebhookBranch[]> => {
  if (entries.length > MAX_INBOUND_WEBHOOK_BRANCHES)
    throw new GenericWebhookError(
      'route_limit',
      `A webhook can have at most ${MAX_INBOUND_WEBHOOK_BRANCHES} delivery branches.`,
    );
  if (entries.filter((entry) => entry.fallback).length > 1)
    throw new GenericWebhookError('invalid_route', 'Only one fallback branch is allowed.');

  const built: InboundWebhookBranch[] = [];
  for (const entry of entries) {
    const condition = entry.condition?.trim();
    if (entry.fallback && condition)
      throw new GenericWebhookError(
        'invalid_route',
        'The fallback branch cannot carry a condition.',
      );
    if (!entry.fallback && !condition)
      throw new GenericWebhookError('invalid_route', 'A conditional branch requires a condition.');
    const targets = await resolveBranchTargets(db, scope, agentId, entry.targets);
    built.push({
      ...(!entry.fallback && condition ? { condition } : {}),
      ...(entry.enabled === false ? { enabled: false } : {}),
      ...(entry.fallback ? { fallback: true } : {}),
      id: entry.id || (entry.fallback ? DEFAULT_WEBHOOK_ELSE_BRANCH_ID : newBranchId()),
      targets,
    });
  }
  const normalized = normalizeGenericWebhookBranches({ branches: built });
  if (normalized.length > MAX_INBOUND_WEBHOOK_BRANCHES)
    throw new GenericWebhookError(
      'route_limit',
      `A webhook can have at most ${MAX_INBOUND_WEBHOOK_BRANCHES} delivery branches.`,
    );
  return isEmptyTopicOnlyBranches(normalized) ? [] : normalized;
};

const buildInitialRoutes = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  agentId: string,
  input: Pick<GenericWebhookSettings, 'delivery' | 'routes'>,
): Promise<InboundWebhookChannelRoute[]> => {
  if (input.routes !== undefined) {
    if (input.routes.length > MAX_INBOUND_WEBHOOK_ROUTES)
      throw new GenericWebhookError(
        'route_limit',
        `A webhook can have at most ${MAX_INBOUND_WEBHOOK_ROUTES} Channel routes.`,
      );
    const built: InboundWebhookChannelRoute[] = [];
    for (const entry of input.routes) {
      const checked = await resolveRouteTarget(db, scope, agentId, entry);
      if (built.some((other) => sameTarget(other, checked)))
        throw new GenericWebhookError(
          'invalid_route',
          'Duplicate Channel or Thread target in webhook routes.',
        );
      built.push(
        makeRoute(checked, {
          enabled: entry.enabled,
          fallback: entry.fallback,
          instructions: entry.instructions,
        }),
      );
    }
    return built;
  }

  const delivery = await resolveDelivery(db, scope, agentId, input.delivery);
  return delivery ? [makeRoute(delivery)] : [];
};

/** Model scoped to the row's creator, with a gatekeeper: secrets are read and written as theirs. */
const ownerModel = async (db: LobeChatDatabase, row: InboundWebhookView) =>
  new InboundWebhookModel(
    db,
    row.userId,
    row.workspaceId ?? undefined,
    await KeyVaultsGateKeeper.initWithEnvKey(),
  );

export const asGeneric = (row: InboundWebhookView | undefined): InboundWebhookViewOf<'generic'> => {
  if (!row || row.status === 'deleting' || row.status === 'pending')
    throw new GenericWebhookError('not_found', 'Webhook not found.');
  if (!isInboundWebhookOfKind(row, 'generic'))
    throw new GenericWebhookError('not_generic', 'Only generic webhooks can be changed here.');
  return row;
};

/**
 * Create a generic webhook for `agentId`, active at once, with a fresh key. The key comes back
 * only here and from {@link rotateGenericWebhookToken}: it is stored encrypted and never shown
 * again.
 */
export async function createGenericWebhook(
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  input: GenericWebhookSettings & { agentId: string },
) {
  const model = new InboundWebhookModel(
    db,
    scope.userId,
    scope.workspaceId,
    await KeyVaultsGateKeeper.initWithEnvKey(),
  );
  const token = generateWebhookToken();
  const topicMode = input.topicMode ?? 'new';
  const topicId = await pinnedTopic(db, scope, input.agentId, topicMode, input.topicId);
  const autoApprove = input.autoApprove ?? false;
  const branches =
    input.branches !== undefined
      ? await buildInitialBranches(db, scope, input.agentId, input.branches)
      : undefined;
  const routes =
    branches === undefined ? await buildInitialRoutes(db, scope, input.agentId, input) : [];
  const row = await model.createWithLimits(
    {
      agentId: input.agentId,
      config: {
        autoApprove,
        ...(branches && branches.length > 0 && { branches }),
        // Fixed from here on: renaming the webhook for people leaves what the Agent knows it as.
        // Made unique under the creation locks, below.
        identifier: genericWebhookIdentifierFromName(input.name),
        ...(routes.length > 0 && { routes }),
        topicMode,
        ...(topicId && { topicId }),
      },
      instructions: clean(input.instructions),
      kind: 'generic',
      name: clean(input.name),
      secret: token,
      // Generic webhooks have no handshake; `pending` would be refused and swept away.
      status: 'active',
      verification: { scheme: 'bearer_token' },
    },
    await getInboundWebhookLimits(scope),
    // Under the creation locks, so two webhooks made at once for one agent cannot both take it.
    async (tx, config) => {
      const existing = await tx
        .select({ config: inboundWebhooks.config, id: inboundWebhooks.id })
        .from(inboundWebhooks)
        .where(
          and(eq(inboundWebhooks.agentId, input.agentId), eq(inboundWebhooks.kind, 'generic')),
        );
      const taken = new Set(
        existing.map((other) =>
          genericWebhookIdentifierOf({
            config: other.config as { identifier?: string },
            id: other.id,
          }),
        ),
      );
      const { identifier } = config as { identifier?: string };
      return {
        ...config,
        identifier: uniqueGenericWebhookIdentifier(
          identifier ?? genericWebhookIdentifierFromName(input.name),
          taken,
        ),
      };
    },
  );
  return { row: asGeneric(row), secret: token };
}

/** Change a generic webhook's settings, or pause / resume it. */
export async function updateGenericWebhook(
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  input: GenericWebhookSettings & { paused?: boolean },
) {
  const model = await ownerModel(db, row);
  let status: InboundWebhookStatus | undefined;
  if (input.paused === true) status = 'paused';
  else if (input.paused === false && row.status === 'paused') status = 'active';
  let config: typeof row.config | undefined;
  if (
    input.autoApprove !== undefined ||
    input.delivery !== undefined ||
    input.topicMode !== undefined ||
    input.topicId !== undefined
  ) {
    const scope = { userId: row.userId, workspaceId: row.workspaceId ?? undefined };
    const topicMode = input.topicMode ?? row.config.topicMode;
    const topicId = await pinnedTopic(
      db,
      scope,
      row.agentId,
      topicMode,
      input.topicId === undefined ? row.config.topicId : input.topicId,
    );
    const autoApprove = input.autoApprove ?? row.config.autoApprove;
    let branches = row.config.branches;
    let routes = row.config.routes;
    let delivery = row.config.delivery;
    if (input.delivery !== undefined) {
      if (input.delivery === null) {
        branches = undefined;
        routes = undefined;
        delivery = undefined;
      } else if (branches !== undefined) {
        const resolved = await resolveDelivery(db, scope, row.agentId, input.delivery);
        if (!resolved)
          throw new ChannelDeliveryError("This Agent's direct Channel is unavailable.");
        const normalized = normalizeGenericWebhookBranches(row.config);
        const conditionals = normalized.filter((b) => !b.fallback);
        const elseBranch = normalized.find((b) => b.fallback)!;
        if (conditionals.length === 0 && elseBranch.targets.length <= 1) {
          branches = [
            {
              fallback: true,
              id: elseBranch.id,
              targets: [makeBranchTarget(resolved, { id: elseBranch.targets[0]?.id })],
            },
          ];
        } else {
          const existingIdx = elseBranch.targets.findIndex((t) => sameTarget(t, resolved));
          const nextElseTargets =
            existingIdx >= 0
              ? elseBranch.targets
              : [...elseBranch.targets, makeBranchTarget(resolved)];
          if (nextElseTargets.length > MAX_INBOUND_WEBHOOK_BRANCH_TARGETS)
            throw new GenericWebhookError(
              'route_limit',
              `A branch can have at most ${MAX_INBOUND_WEBHOOK_BRANCH_TARGETS} parallel Channel targets.`,
            );
          branches = [
            ...conditionals,
            {
              fallback: true,
              id: elseBranch.id,
              targets: nextElseTargets,
            },
          ];
        }
        routes = undefined;
        delivery = undefined;
      } else {
        const normalized = normalizeGenericWebhookRoutes(row.config);
        const resolved = await resolveDelivery(db, scope, row.agentId, input.delivery);
        if (!resolved)
          throw new ChannelDeliveryError("This Agent's direct Channel is unavailable.");
        const isSingleUnconditional =
          normalized.length === 0 ||
          (normalized.length === 1 && webhookRouteMode(normalized[0]) === 'always');
        if (isSingleUnconditional) {
          routes = [makeRoute(resolved, { id: normalized[0]?.id })];
        } else {
          const next = normalized.map((route) => makeRoute(route, route));
          const existingIndex = next.findIndex((route) => sameTarget(route, resolved));
          if (existingIndex >= 0) {
            next[existingIndex] = makeRoute(resolved, {
              ...next[existingIndex],
              enabled: true,
            });
          } else {
            if (next.length >= MAX_INBOUND_WEBHOOK_ROUTES)
              throw new GenericWebhookError(
                'route_limit',
                `A webhook can have at most ${MAX_INBOUND_WEBHOOK_ROUTES} Channel routes.`,
              );
            next.push(makeRoute(resolved));
          }
          routes = next;
        }
        delivery = undefined;
      }
    }
    config = {
      autoApprove,
      ...(branches?.length ? { branches } : {}),
      ...(delivery && { delivery }),
      ...(row.config.identifier && { identifier: row.config.identifier }),
      ...(routes?.length ? { routes } : {}),
      topicMode,
      ...(topicId && { topicId }),
    };
  }
  const updated = await model.update(
    row.id,
    {
      ...(config && { config }),
      ...(input.instructions !== undefined && { instructions: clean(input.instructions) }),
      ...(input.name !== undefined && { name: clean(input.name) }),
      ...(status && { status }),
    },
    config ? row.config : undefined,
  );
  return asGeneric(updated);
}

/**
 * Add or update an ordered `if / else-if / else` delivery branch on a generic webhook.
 * Materializes any legacy `config.routes` and `config.delivery` into `config.branches` on write.
 */
export async function upsertGenericWebhookBranch(
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  input: InboundWebhookBranchInput & { autoApprove?: boolean },
): Promise<{ branch: InboundWebhookBranch; row: InboundWebhookViewOf<'generic'> }> {
  const autoApprove = input.autoApprove ?? row.config.autoApprove;
  const scope = { userId: row.userId, workspaceId: row.workspaceId ?? undefined };
  const existing = normalizeGenericWebhookBranches(row.config);
  const elseIndex = existing.findIndex((b) => b.fallback);

  const isFallback =
    Boolean(input.fallback) || (Boolean(input.id) && existing[elseIndex]?.id === input.id);
  const condition = input.condition?.trim();
  if (isFallback && condition)
    throw new GenericWebhookError('invalid_route', 'The fallback branch cannot carry a condition.');
  if (!isFallback && !condition)
    throw new GenericWebhookError('invalid_route', 'A conditional branch requires a condition.');

  const matchIndex = isFallback
    ? elseIndex
    : input.id
      ? existing.findIndex((b) => b.id === input.id && !b.fallback)
      : -1;
  if (!isFallback && input.id && matchIndex === -1)
    throw new GenericWebhookError('not_found', 'Branch not found.');

  const previous = matchIndex >= 0 ? existing[matchIndex] : undefined;
  const enabled = input.enabled ?? (previous ? previous.enabled !== false : true);
  const targets = await resolveBranchTargets(
    db,
    scope,
    row.agentId,
    input.targets,
    previous?.targets,
  );

  const savedBranch: InboundWebhookBranch = {
    ...(!isFallback && condition ? { condition } : {}),
    ...(enabled === false ? { enabled: false } : {}),
    ...(isFallback ? { fallback: true } : {}),
    id:
      previous && previous.id !== LEGACY_DELIVERY_ROUTE_ID
        ? previous.id
        : isFallback
          ? DEFAULT_WEBHOOK_ELSE_BRANCH_ID
          : newBranchId(),
    targets,
  };

  let nextBranches: InboundWebhookBranch[];
  if (matchIndex >= 0) {
    nextBranches = existing.map((b, i) => (i === matchIndex ? savedBranch : b));
  } else {
    if (existing.length >= MAX_INBOUND_WEBHOOK_BRANCHES)
      throw new GenericWebhookError(
        'route_limit',
        `A webhook can have at most ${MAX_INBOUND_WEBHOOK_BRANCHES} delivery branches.`,
      );
    nextBranches = [...existing.slice(0, elseIndex), savedBranch, ...existing.slice(elseIndex)];
  }

  const {
    branches: _prevBranches,
    delivery: _legacyDelivery,
    routes: _legacyRoutes,
    ...restConfig
  } = row.config;
  const config = {
    ...restConfig,
    autoApprove,
    ...(!isEmptyTopicOnlyBranches(nextBranches) ? { branches: nextBranches } : {}),
  };
  const model = await ownerModel(db, row);
  const updated = await model.update(row.id, { config }, row.config);
  return { branch: savedBranch, row: asGeneric(updated) };
}

/**
 * Remove a conditional branch by `branchId` (or clear all targets of the trailing `fallback` branch).
 */
export async function removeGenericWebhookBranch(
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  branchId: string,
): Promise<InboundWebhookViewOf<'generic'>> {
  const existing = normalizeGenericWebhookBranches(row.config);
  const index = existing.findIndex((b) => b.id === branchId);
  if (index === -1) throw new GenericWebhookError('not_found', 'Branch not found.');

  const targetBranch = existing[index];
  const nextBranches = targetBranch.fallback
    ? existing.map((b, i) =>
        i === index
          ? { fallback: true as const, id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID, targets: [] }
          : b,
      )
    : existing.filter((_, i) => i !== index);

  const {
    branches: _prevBranches,
    delivery: _legacyDelivery,
    routes: _legacyRoutes,
    ...restConfig
  } = row.config;
  const config = {
    ...restConfig,
    ...(!isEmptyTopicOnlyBranches(nextBranches) ? { branches: nextBranches } : {}),
  };
  const model = await ownerModel(db, row);
  const updated = await model.update(row.id, { config }, row.config);
  return asGeneric(updated);
}

/**
 * Reorder the conditional (`if / else-if`) branches of a generic webhook while keeping the trailing
 * `fallback` ("otherwise") branch last.
 */
export async function reorderGenericWebhookBranches(
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  branchIds: readonly string[],
): Promise<InboundWebhookViewOf<'generic'>> {
  const existing = normalizeGenericWebhookBranches(row.config);
  const conditionals = existing.filter((b) => !b.fallback);
  const elseBranch = existing.find((b) => b.fallback)!;

  if (
    branchIds.length !== conditionals.length ||
    new Set(branchIds).size !== conditionals.length ||
    branchIds.some((id) => !conditionals.some((b) => b.id === id))
  ) {
    throw new GenericWebhookError(
      'invalid_route',
      'branchIds must list every conditional branch exactly once.',
    );
  }

  const byId = new Map(conditionals.map((b) => [b.id, b]));
  const nextBranches: InboundWebhookBranch[] = [
    ...branchIds.map((id) => byId.get(id)!),
    elseBranch,
  ];
  const {
    branches: _prevBranches,
    delivery: _legacyDelivery,
    routes: _legacyRoutes,
    ...restConfig
  } = row.config;
  const config = {
    ...restConfig,
    ...(!isEmptyTopicOnlyBranches(nextBranches) ? { branches: nextBranches } : {}),
  };
  const model = await ownerModel(db, row);
  const updated = await model.update(row.id, { config }, row.config);
  return asGeneric(updated);
}

/**
 * Add or update a Channel delivery route on a generic webhook. Matches by `input.id` when given,
 * otherwise upserts by `(channelId, threadId)` so re-stating a rule in the same Channel updates
 * it in place instead of creating duplicates. Omit both rule fields to preserve the current rule.
 * Materializes any legacy `config.delivery` into `config.routes` on write.
 */
export async function upsertGenericWebhookRoute(
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  input: InboundWebhookChannelRouteInput & { autoApprove?: boolean },
): Promise<{ route: InboundWebhookChannelRoute; row: InboundWebhookViewOf<'generic'> }> {
  if (row.config.branches !== undefined) {
    const multiTargetConflict = () =>
      new GenericWebhookError(
        'invalid_route',
        'This route belongs to a multi-Channel branch; update the branch instead so sibling Channels are not affected.',
      );
    const scope = { userId: row.userId, workspaceId: row.workspaceId ?? undefined };
    const checked = await resolveRouteTarget(db, scope, row.agentId, {
      channelId: input.channelId,
      ...(input.threadId ? { threadId: input.threadId } : {}),
    });
    const existing = normalizeGenericWebhookBranches(row.config);
    const elseBranch = existing.find((b) => b.fallback)!;

    if (input.id) {
      const elseTargetIdx = elseBranch.targets.findIndex((t) => t.id === input.id);
      if (input.id === elseBranch.id || elseTargetIdx >= 0) {
        if (elseBranch.targets.length > 1) {
          if (elseTargetIdx === -1) throw multiTargetConflict();
          if (input.enabled !== undefined && input.enabled !== (elseBranch.enabled !== false))
            throw multiTargetConflict();
          const currentTarget = elseBranch.targets[elseTargetIdx];
          if (!input.fallback && input.instructions?.trim() && !currentTarget.instructions)
            throw multiTargetConflict();
          if (elseBranch.targets.some((t, i) => i !== elseTargetIdx && sameTarget(t, checked)))
            throw new GenericWebhookError(
              'invalid_route',
              'Another target in this branch already posts to this Channel or Thread.',
            );
          const nextInstructions = input.fallback
            ? undefined
            : input.instructions === undefined
              ? currentTarget.instructions
              : input.instructions.trim() || undefined;
          const nextTargets = elseBranch.targets.map((t, i) =>
            i === elseTargetIdx
              ? makeBranchTarget(checked, { id: currentTarget.id, instructions: nextInstructions })
              : t,
          );
          const { branch, row: updated } = await upsertGenericWebhookBranch(db, row, {
            autoApprove: input.autoApprove,
            enabled: elseBranch.enabled !== false,
            fallback: true,
            id: elseBranch.id,
            targets: nextTargets,
          });
          const saved = branch.targets.find((t) => t.id === currentTarget.id)!;
          return {
            route: makeRoute(checked, {
              enabled: branch.enabled !== false,
              fallback: !saved.instructions,
              id: saved.id,
              instructions: saved.instructions,
            }),
            row: updated,
          };
        }

        const singleTarget = elseBranch.targets[0];
        const nextCondition = !input.fallback ? input.instructions?.trim() : undefined;
        if (nextCondition && !singleTarget?.instructions) {
          const clearedRow = await removeGenericWebhookBranch(db, row, elseBranch.id);
          const { branch, row: updated } = await upsertGenericWebhookBranch(db, clearedRow, {
            autoApprove: input.autoApprove,
            condition: nextCondition,
            enabled: input.enabled ?? elseBranch.enabled !== false,
            targets: [
              { channelId: checked.channelId, id: singleTarget?.id, threadId: checked.threadId },
            ],
          });
          return {
            route: makeRoute(checked, {
              enabled: branch.enabled !== false,
              id: branch.id,
              instructions: branch.condition,
            }),
            row: updated,
          };
        }

        const nextInstructions = input.fallback
          ? undefined
          : input.instructions === undefined
            ? singleTarget?.instructions
            : input.instructions.trim() || undefined;
        const { branch, row: updated } = await upsertGenericWebhookBranch(db, row, {
          autoApprove: input.autoApprove,
          enabled: input.enabled ?? elseBranch.enabled !== false,
          fallback: true,
          id: elseBranch.id,
          targets: [
            makeBranchTarget(checked, { id: singleTarget?.id, instructions: nextInstructions }),
          ],
        });
        const saved = branch.targets[0]!;
        return {
          route: makeRoute(checked, {
            enabled: branch.enabled !== false,
            fallback: !saved.instructions,
            id: saved.id,
            instructions: saved.instructions,
          }),
          row: updated,
        };
      }

      const condBranch = existing.find(
        (b) => !b.fallback && (b.id === input.id || b.targets.some((t) => t.id === input.id)),
      );
      if (!condBranch) throw new GenericWebhookError('not_found', 'Route not found.');

      const targetIdx = condBranch.targets.findIndex((t) => t.id === input.id);
      if (condBranch.targets.length > 1) {
        if (targetIdx === -1) throw multiTargetConflict();
        const selectedTarget = condBranch.targets[targetIdx];
        const combined = [condBranch.condition?.trim(), selectedTarget.instructions?.trim()]
          .filter(Boolean)
          .join('\n');
        const trimmed = input.instructions?.trim();
        const sameRule =
          !input.fallback &&
          (input.instructions === undefined ||
            trimmed === condBranch.condition?.trim() ||
            trimmed === combined);
        if (
          !sameRule ||
          (input.enabled !== undefined && input.enabled !== (condBranch.enabled !== false))
        )
          throw multiTargetConflict();
        if (condBranch.targets.some((t, i) => i !== targetIdx && sameTarget(t, checked)))
          throw new GenericWebhookError(
            'invalid_route',
            'Another target in this branch already posts to this Channel or Thread.',
          );
        const preservedInstructions =
          input.instructions === undefined || trimmed === combined
            ? selectedTarget.instructions
            : undefined;
        const nextTargets = condBranch.targets.map((t, i) =>
          i === targetIdx
            ? makeBranchTarget(checked, {
                id: selectedTarget.id,
                instructions: preservedInstructions,
              })
            : t,
        );
        const { branch, row: updated } = await upsertGenericWebhookBranch(db, row, {
          autoApprove: input.autoApprove,
          condition: condBranch.condition,
          enabled: condBranch.enabled !== false,
          id: condBranch.id,
          targets: nextTargets,
        });
        const saved = branch.targets.find((t) => t.id === selectedTarget.id)!;
        const routeInstructions = [branch.condition?.trim(), saved.instructions?.trim()]
          .filter(Boolean)
          .join('\n');
        return {
          route: makeRoute(checked, {
            enabled: branch.enabled !== false,
            id: saved.id,
            instructions: routeInstructions,
          }),
          row: updated,
        };
      }

      const onlyTarget = condBranch.targets[0];
      if (
        Boolean(input.fallback) ||
        (input.instructions !== undefined && !input.instructions.trim())
      ) {
        const withoutCond = await removeGenericWebhookBranch(db, row, condBranch.id);
        const refreshedElse = normalizeGenericWebhookBranches(withoutCond.config).find(
          (b) => b.fallback,
        )!;
        const elseIdx = refreshedElse.targets.findIndex((t) => sameTarget(t, checked));
        const nextElseTargets =
          elseIdx >= 0
            ? refreshedElse.targets.map((t, i) =>
                i === elseIdx
                  ? makeBranchTarget(checked, { id: t.id, instructions: t.instructions })
                  : t,
              )
            : [...refreshedElse.targets, makeBranchTarget(checked, { id: onlyTarget?.id })];
        const { branch, row: updated } = await upsertGenericWebhookBranch(db, withoutCond, {
          autoApprove: input.autoApprove,
          enabled: input.enabled ?? refreshedElse.enabled !== false,
          fallback: true,
          id: refreshedElse.id,
          targets: nextElseTargets,
        });
        const saved = branch.targets.find((t) => sameTarget(t, checked))!;
        return {
          route: makeRoute(checked, {
            enabled: branch.enabled !== false,
            fallback: !saved.instructions,
            id: saved.id,
            instructions: saved.instructions,
          }),
          row: updated,
        };
      }

      const condition =
        input.instructions === undefined ? condBranch.condition : input.instructions.trim();
      if (!condition)
        throw new GenericWebhookError(
          'invalid_route',
          'A conditional branch requires a condition.',
        );
      const preservedInstructions =
        input.instructions === undefined ? onlyTarget?.instructions : undefined;
      const { branch, row: updated } = await upsertGenericWebhookBranch(db, row, {
        autoApprove: input.autoApprove,
        condition,
        enabled: input.enabled ?? condBranch.enabled !== false,
        id: condBranch.id,
        targets: [
          {
            channelId: checked.channelId,
            id: onlyTarget?.id,
            instructions: preservedInstructions,
            threadId: checked.threadId,
          },
        ],
      });
      const savedOnly = branch.targets[0];
      const routeInstructions = [branch.condition?.trim(), savedOnly?.instructions?.trim()]
        .filter(Boolean)
        .join('\n');
      return {
        route: makeRoute(checked, {
          enabled: branch.enabled !== false,
          id: branch.id,
          instructions: routeInstructions,
        }),
        row: updated,
      };
    }

    const isUnconditionalOrFallback = Boolean(input.fallback) || !input.instructions?.trim();
    if (isUnconditionalOrFallback) {
      const targetIdx = elseBranch.targets.findIndex((t) => sameTarget(t, checked));
      const nextTargets =
        targetIdx >= 0
          ? elseBranch.targets.map((t, i) =>
              i === targetIdx
                ? makeBranchTarget(checked, { id: t.id, instructions: t.instructions })
                : t,
            )
          : [...elseBranch.targets, makeBranchTarget(checked)];
      const { branch, row: updated } = await upsertGenericWebhookBranch(db, row, {
        autoApprove: input.autoApprove,
        enabled: input.enabled ?? elseBranch.enabled !== false,
        fallback: true,
        id: elseBranch.id,
        targets: nextTargets,
      });
      const savedTarget = branch.targets.find((t) => sameTarget(t, checked))!;
      return {
        route: makeRoute(checked, {
          enabled: branch.enabled !== false,
          fallback: !savedTarget.instructions,
          id: savedTarget.id,
          instructions: savedTarget.instructions,
        }),
        row: updated,
      };
    }

    const existingCond = existing.find(
      (b) => !b.fallback && b.targets.length === 1 && sameTarget(b.targets[0], checked),
    );
    const condition = input.instructions!.trim();
    const { branch, row: updated } = await upsertGenericWebhookBranch(db, row, {
      autoApprove: input.autoApprove,
      condition,
      enabled: input.enabled ?? (existingCond ? existingCond.enabled !== false : true),
      id: existingCond?.id,
      targets: [
        {
          channelId: checked.channelId,
          id: existingCond?.targets[0]?.id,
          threadId: checked.threadId,
        },
      ],
    });
    return {
      route: makeRoute(checked, {
        enabled: branch.enabled !== false,
        id: branch.id,
        instructions: branch.condition,
      }),
      row: updated,
    };
  }
  const enabled = input.enabled ?? true;
  const autoApprove = input.autoApprove ?? row.config.autoApprove;

  const scope = { userId: row.userId, workspaceId: row.workspaceId ?? undefined };
  const checked = await resolveRouteTarget(db, scope, row.agentId, {
    channelId: input.channelId,
    ...(input.threadId ? { threadId: input.threadId } : {}),
  });

  const existing = normalizeGenericWebhookRoutes(row.config);
  const targetIndex = existing.findIndex((route) => sameTarget(route, checked));
  const index = input.id ? existing.findIndex((route) => route.id === input.id) : targetIndex;
  if (input.id && index === -1) throw new GenericWebhookError('not_found', 'Route not found.');
  if (targetIndex >= 0 && targetIndex !== index)
    throw new GenericWebhookError(
      'invalid_route',
      `Route ${existing[targetIndex].id} already targets this Channel or Thread. Edit that route or choose a different target.`,
    );

  // A toggle keeps the existing rule. Explicit instructions (including blank) replace it.
  const previous = existing[index];
  const rule = input.instructions === undefined && input.fallback === undefined ? previous : input;
  const nextRoute = makeRoute(checked, {
    enabled,
    fallback: rule?.fallback,
    id: previous?.id,
    instructions: rule?.instructions,
  });

  const nextRoutes = existing.map((route, i) =>
    i === index ? nextRoute : makeRoute(route, route),
  );
  if (index === -1) {
    if (nextRoutes.length >= MAX_INBOUND_WEBHOOK_ROUTES)
      throw new GenericWebhookError(
        'route_limit',
        `A webhook can have at most ${MAX_INBOUND_WEBHOOK_ROUTES} Channel routes.`,
      );
    nextRoutes.push(nextRoute);
  }

  const carried = carryOmittedLegacyDelivery(row, existing, nextRoutes);
  const { delivery: _legacyDelivery, ...restConfig } = row.config;
  const config = {
    ...restConfig,
    autoApprove,
    ...(carried.delivery ? { delivery: carried.delivery } : {}),
    routes: carried.routes,
  };
  const model = await ownerModel(db, row);
  const updated = await model.update(row.id, { config }, row.config);
  return { route: nextRoute, row: asGeneric(updated) };
}

/** Remove a Channel delivery route from a generic webhook, by `routeId` or `(channelId, threadId)`. */
export async function removeGenericWebhookRoute(
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  selector: { channelId?: string; routeId?: string; threadId?: string },
): Promise<InboundWebhookViewOf<'generic'>> {
  if (row.config.branches !== undefined) {
    const existing = normalizeGenericWebhookBranches(row.config);
    if (selector.routeId) {
      const byBranch = existing.find((b) => b.id === selector.routeId);
      if (byBranch) return removeGenericWebhookBranch(db, row, byBranch.id);
      const ownerBranch = existing.find((b) => b.targets.some((t) => t.id === selector.routeId));
      if (!ownerBranch) throw new GenericWebhookError('not_found', 'Route not found.');
      const remainingTargets = ownerBranch.targets.filter((t) => t.id !== selector.routeId);
      if (!ownerBranch.fallback && remainingTargets.length === 0)
        return removeGenericWebhookBranch(db, row, ownerBranch.id);
      const { row: updated } = await upsertGenericWebhookBranch(db, row, {
        condition: ownerBranch.condition,
        enabled: ownerBranch.enabled !== false,
        fallback: ownerBranch.fallback,
        id: ownerBranch.id,
        targets: remainingTargets,
      });
      return updated;
    }
    let targetChannelId = selector.channelId;
    if (targetChannelId === INBOUND_WEBHOOK_DIRECT_CHANNEL) {
      const scope = { userId: row.userId, workspaceId: row.workspaceId ?? undefined };
      const allChannels = [...new Set(existing.flatMap((b) => b.targets.map((t) => t.channelId)))];
      const visible = await visibleDeliveryChannels(db, scope, allChannels);
      targetChannelId = allChannels.find((id) => visible.get(id)?.isDirect);
    }
    if (!targetChannelId) throw new GenericWebhookError('not_found', 'Route not found.');
    const targetRef = { channelId: targetChannelId, threadId: selector.threadId };
    let changed = false;
    const nextBranches: InboundWebhookBranch[] = [];
    for (const branch of existing) {
      const filtered = branch.targets.filter((t) => !sameTarget(t, targetRef));
      if (filtered.length !== branch.targets.length) changed = true;
      if (!branch.fallback && branch.targets.length > 0 && filtered.length === 0) continue;
      nextBranches.push({ ...branch, targets: filtered });
    }
    if (!changed) throw new GenericWebhookError('not_found', 'Route not found.');
    const {
      branches: _prevBranches,
      delivery: _legacyDelivery,
      routes: _legacyRoutes,
      ...restConfig
    } = row.config;
    const config = {
      ...restConfig,
      ...(!isEmptyTopicOnlyBranches(nextBranches) ? { branches: nextBranches } : {}),
    };
    const model = await ownerModel(db, row);
    const updated = await model.update(row.id, { config }, row.config);
    return asGeneric(updated);
  }
  const existing = normalizeGenericWebhookRoutes(row.config);
  let targetChannelId = selector.channelId;
  if (targetChannelId === INBOUND_WEBHOOK_DIRECT_CHANNEL) {
    // Read-only lookup across existing route channels so deleting a missing direct route never opens one.
    const scope = { userId: row.userId, workspaceId: row.workspaceId ?? undefined };
    const visible = await visibleDeliveryChannels(db, scope, [
      ...new Set(existing.map((route) => route.channelId)),
    ]);
    targetChannelId = existing.find((route) => visible.get(route.channelId)?.isDirect)?.channelId;
  }
  const index = selector.routeId
    ? existing.findIndex((route) => route.id === selector.routeId)
    : targetChannelId
      ? existing.findIndex((route) =>
          sameTarget(route, { channelId: targetChannelId, threadId: selector.threadId }),
        )
      : -1;
  if (index === -1) throw new GenericWebhookError('not_found', 'Route not found.');

  const remaining = existing.filter((_, i) => i !== index).map((route) => makeRoute(route, route));
  const carried = carryOmittedLegacyDelivery(row, existing, remaining, {
    removedTarget: existing[index],
  });
  const { delivery: _legacyDelivery, routes: _prev, ...restConfig } = row.config;
  const config = {
    ...restConfig,
    ...(carried.delivery ? { delivery: carried.delivery } : {}),
    ...(carried.routes.length > 0 ? { routes: carried.routes } : {}),
  };
  const model = await ownerModel(db, row);
  const updated = await model.update(row.id, { config }, row.config);
  return asGeneric(updated);
}

/**
 * Replace the key; the previous one stops working at once. The URL stays, but a caller that sends
 * the key as `?key=` needs the new key in its URL.
 */
export async function rotateGenericWebhookToken(
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
) {
  const token = generateWebhookToken();
  const updated = await (await ownerModel(db, row)).rotateSecret(row.id, token);
  return { row: asGeneric(updated), secret: token };
}

/**
 * Deliver a sample request through the same receiver a caller reaches, so the test shows exactly
 * what a real call would do: stored, deduplicated, and waking the Agent.
 */
export async function sendGenericWebhookTest(
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
) {
  const secret = await (await ownerModel(db, row)).getSecret(row.id);
  if (!secret) throw new GenericWebhookError('not_found', 'Webhook not found.');
  const result = await receiveInboundWebhook(db, {
    body: JSON.stringify({
      message: 'This is a test delivery sent from the webhook settings.',
      sentAt: new Date().toISOString(),
    }),
    headers: new Headers({
      'authorization': `Bearer ${secret}`,
      'content-type': 'application/json',
      'user-agent': 'LobeHub-Test',
    }),
    id: row.id,
    test: true,
  });
  return {
    accepted: result.status === 200 || result.status === 202,
    deliveryId: typeof result.body.id === 'string' ? result.body.id : undefined,
    error: typeof result.body.error === 'string' ? result.body.error : undefined,
    status: result.status,
  };
}
