import { randomBytes } from 'node:crypto';

import { isHeterogeneousAgentModelId } from '@lobechat/const';
import type {
  GenericWebhookTopicMode,
  InboundWebhookBranch,
  InboundWebhookBranchInput,
  InboundWebhookBranchTarget,
  InboundWebhookBranchTargetInput,
  InboundWebhookChannelDelivery,
  InboundWebhookDeliverySelection,
  InboundWebhookStatus,
} from '@lobechat/types';
import {
  DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
  genericWebhookIdentifierFromName,
  genericWebhookIdentifierOf,
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  isHeterogeneousRuntimeProvider,
  isInboundWebhookOfKind,
  LEGACY_DELIVERY_ROUTE_ID,
  MAX_INBOUND_WEBHOOK_BRANCH_TARGETS,
  MAX_INBOUND_WEBHOOK_BRANCHES,
  MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES,
  normalizeGenericWebhookBranches,
  uniqueGenericWebhookIdentifier,
} from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import { assertChannelDelivery } from '@/business/server/channel/runDelivery';
import { resolveDefaultChannelDelivery } from '@/business/server/channel/webhookDeliveryTargets';
import { getInboundWebhookLimits } from '@/business/server/inboundWebhookLimits';
import type { InboundWebhookView, InboundWebhookViewOf } from '@/database/models/inboundWebhook';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import { TopicModel } from '@/database/models/topic';
import { agents, inboundWebhooks } from '@/database/schemas';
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
  /** Optional model override for LobeHub-harness agents; pass null to follow the agent default. */
  model?: string | null;
  name?: string | null;
  /** Provider for `model`; must be supplied whenever `model` is set. */
  provider?: string | null;
  /** `reuse` only: an existing Topic of the agent to continue; null clears it. */
  topicId?: string | null;
  topicMode?: GenericWebhookTopicMode;
}

export class GenericWebhookError extends Error {
  constructor(
    readonly code:
      | 'invalid_model'
      | 'invalid_route'
      | 'invalid_topic'
      | 'not_generic'
      | 'not_found'
      | 'route_limit',
    message: string,
  ) {
    super(message);
    this.name = 'GenericWebhookError';
  }
}

const clean = (value: string | null | undefined) => value?.trim() || null;

/**
 * Resolve an optional per-webhook model override. Only agents running on the built-in LobeHub
 * harness support independent webhook models; clearing (`null`) is always allowed so stale
 * overrides can be removed even after an agent switches harnesses.
 */
const resolveGenericWebhookModel = async (
  db: LobeChatDatabase,
  agentId: string,
  input: Pick<GenericWebhookSettings, 'model' | 'provider'>,
  current?: { model?: string; provider?: string },
): Promise<{ model?: string; provider?: string }> => {
  if (input.model === undefined && input.provider === undefined) {
    return current?.model && current?.provider
      ? { model: current.model, provider: current.provider }
      : {};
  }

  const nextModel = clean(input.model);
  const nextProvider = clean(input.provider);

  if (!nextModel && !nextProvider) return {};
  if (!nextModel || !nextProvider) {
    throw new GenericWebhookError(
      'invalid_model',
      'Both model and provider are required to set a webhook model.',
    );
  }
  if (isHeterogeneousRuntimeProvider(nextProvider) || isHeterogeneousAgentModelId(nextModel)) {
    throw new GenericWebhookError(
      'invalid_model',
      'External runtime models cannot be selected on a webhook.',
    );
  }

  const [agent] = await db
    .select({ agencyConfig: agents.agencyConfig, model: agents.model })
    .from(agents)
    .where(eq(agents.id, agentId))
    .limit(1);
  if (
    agent?.agencyConfig?.heterogeneousProvider ||
    (agent?.model && isHeterogeneousAgentModelId(agent.model))
  ) {
    throw new GenericWebhookError(
      'invalid_model',
      'Independent model selection is only available for agents using the LobeHub harness.',
    );
  }

  return { model: nextModel, provider: nextProvider };
};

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

const newBranchId = () => `br_${randomBytes(6).toString('hex')}`;
const newTargetId = () => `tg_${randomBytes(6).toString('hex')}`;

const makeBranchTarget = (
  target: InboundWebhookChannelDelivery,
  options: { enabled?: boolean; id?: string; instructions?: string } = {},
): InboundWebhookBranchTarget => {
  const instructions = options.instructions?.trim();
  const id = options.id && options.id !== LEGACY_DELIVERY_ROUTE_ID ? options.id : newTargetId();
  return {
    channelId: target.channelId,
    ...(options.enabled === false ? { enabled: false } : {}),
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
  const explicitIds = new Set<string>();
  for (const entry of entries) {
    if (!entry.id) continue;
    if (explicitIds.has(entry.id))
      throw new GenericWebhookError('invalid_route', 'Duplicate target ID within the same branch.');
    explicitIds.add(entry.id);
  }
  const usedIds = new Set<string>();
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
    const enabled = entry.enabled ?? matchedPrev?.enabled;
    const reusedPrevId =
      !entry.id &&
      matchedPrev?.id &&
      !explicitIds.has(matchedPrev.id) &&
      !usedIds.has(matchedPrev.id)
        ? matchedPrev.id
        : undefined;
    const target = makeBranchTarget(checked, {
      ...(enabled === false ? { enabled: false } : {}),
      id: entry.id ?? reusedPrevId,
      instructions: entry.instructions,
    });
    usedIds.add(target.id);
    built.push(target);
  }
  return built;
};

const buildInitialBranches = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  agentId: string,
  input: Pick<GenericWebhookSettings, 'branches' | 'delivery'>,
): Promise<InboundWebhookBranch[]> => {
  if (input.branches === undefined) {
    const delivery = await resolveDelivery(db, scope, agentId, input.delivery);
    return delivery
      ? [
          {
            fallback: true,
            id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
            targets: [makeBranchTarget(delivery)],
          },
        ]
      : [];
  }

  const entries = input.branches;
  if (entries.length > MAX_INBOUND_WEBHOOK_BRANCHES)
    throw new GenericWebhookError(
      'route_limit',
      `A webhook can have at most ${MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES} conditional branches.`,
    );
  if (entries.filter((entry) => entry.fallback).length > 1)
    throw new GenericWebhookError('invalid_route', 'Only one fallback branch is allowed.');
  if (entries.filter((entry) => !entry.fallback).length > MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES)
    throw new GenericWebhookError(
      'route_limit',
      `A webhook can have at most ${MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES} conditional branches.`,
    );

  const usedBranchIds = new Set<string>();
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
    const branchId = entry.id || (entry.fallback ? DEFAULT_WEBHOOK_ELSE_BRANCH_ID : newBranchId());
    if (
      usedBranchIds.has(branchId) ||
      (!entry.fallback && branchId === DEFAULT_WEBHOOK_ELSE_BRANCH_ID)
    )
      throw new GenericWebhookError('invalid_route', 'Duplicate branch ID in webhook branches.');
    usedBranchIds.add(branchId);
    const targets = await resolveBranchTargets(db, scope, agentId, entry.targets);
    built.push({
      ...(!entry.fallback && condition ? { condition } : {}),
      ...(entry.enabled === false ? { enabled: false } : {}),
      ...(entry.fallback ? { fallback: true } : {}),
      id: branchId,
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
  const modelOverride = await resolveGenericWebhookModel(db, input.agentId, input);
  const branches = await buildInitialBranches(db, scope, input.agentId, input);
  const row = await model.createWithLimits(
    {
      agentId: input.agentId,
      config: {
        autoApprove,
        ...(branches.length > 0 && { branches }),
        // Fixed from here on: renaming the webhook for people leaves what the Agent knows it as.
        // Made unique under the creation locks, below.
        identifier: genericWebhookIdentifierFromName(input.name),
        ...modelOverride,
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
    input.model !== undefined ||
    input.provider !== undefined ||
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
    const modelOverride = await resolveGenericWebhookModel(db, row.agentId, input, {
      model: row.config.model,
      provider: row.config.provider,
    });
    let branches = row.config.branches;
    let routes = row.config.routes;
    let delivery = row.config.delivery;
    if (input.delivery !== undefined) {
      if (input.delivery === null) {
        branches = undefined;
        routes = undefined;
        delivery = undefined;
      } else {
        const resolved = await resolveDelivery(db, scope, row.agentId, input.delivery);
        if (!resolved)
          throw new ChannelDeliveryError("This Agent's direct Channel is unavailable.");
        const normalized = normalizeGenericWebhookBranches(row.config);
        const conditionals = normalized.filter((b) => !b.fallback);
        const elseBranch = normalized.find((b) => b.fallback)!;
        const isSingleUnconditional =
          conditionals.length === 0 &&
          elseBranch.targets.length <= 1 &&
          !elseBranch.targets[0]?.instructions?.trim();
        const elseBranchId =
          elseBranch.id !== LEGACY_DELIVERY_ROUTE_ID
            ? elseBranch.id
            : DEFAULT_WEBHOOK_ELSE_BRANCH_ID;
        if (isSingleUnconditional) {
          branches = [
            {
              fallback: true,
              id: elseBranchId,
              targets: [makeBranchTarget(resolved, { id: elseBranch.targets[0]?.id })],
            },
          ];
        } else {
          const existingIdx = elseBranch.targets.findIndex((t) => sameTarget(t, resolved));
          const existingSiblings = elseBranch.targets.map((t) =>
            elseBranch.enabled === false ? { ...t, enabled: false } : t,
          );
          const nextElseTargets =
            existingIdx >= 0
              ? existingSiblings.map((t, i) =>
                  i === existingIdx
                    ? makeBranchTarget(resolved, { id: t.id, instructions: t.instructions })
                    : t,
                )
              : [...existingSiblings, makeBranchTarget(resolved)];
          if (nextElseTargets.length > MAX_INBOUND_WEBHOOK_BRANCH_TARGETS)
            throw new GenericWebhookError(
              'route_limit',
              `A branch can have at most ${MAX_INBOUND_WEBHOOK_BRANCH_TARGETS} parallel Channel targets.`,
            );
          branches = [
            ...conditionals,
            {
              fallback: true,
              id: elseBranchId,
              targets: nextElseTargets,
            },
          ];
        }
        routes = undefined;
        delivery = undefined;
      }
    }
    config = {
      autoApprove,
      ...(branches?.length ? { branches } : {}),
      ...(delivery && { delivery }),
      ...(row.config.identifier && { identifier: row.config.identifier }),
      ...modelOverride,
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
    if (existing.filter((b) => !b.fallback).length >= MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES)
      throw new GenericWebhookError(
        'route_limit',
        `A webhook can have at most ${MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES} conditional branches.`,
      );
    nextBranches = [...existing.slice(0, elseIndex), savedBranch, ...existing.slice(elseIndex)];
  }

  const updated = await saveBranchesConfig(db, row, nextBranches, autoApprove);
  return { branch: savedBranch, row: updated };
}

const saveBranchesConfig = async (
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  nextBranches: InboundWebhookBranch[],
  autoApprove = row.config.autoApprove,
): Promise<InboundWebhookViewOf<'generic'>> => {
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
  return asGeneric(await model.update(row.id, { config }, row.config));
};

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

  return saveBranchesConfig(db, row, nextBranches);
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
  return saveBranchesConfig(db, row, [...branchIds.map((id) => byId.get(id)!), elseBranch]);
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
