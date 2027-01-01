import { randomBytes } from 'node:crypto';

import type {
  GenericWebhookTopicMode,
  InboundWebhookChannelDelivery,
  InboundWebhookChannelRoute,
  InboundWebhookChannelRouteInput,
  InboundWebhookDeliverySelection,
  InboundWebhookStatus,
} from '@lobechat/types';
import {
  activeWebhookRoutes,
  genericWebhookIdentifierFromName,
  genericWebhookIdentifierOf,
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  isInboundWebhookOfKind,
  LEGACY_DELIVERY_ROUTE_ID,
  MAX_INBOUND_WEBHOOK_ROUTES,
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
  delivery?: InboundWebhookDeliverySelection;
  instructions?: string | null;
  name?: string | null;
  /** Channel delivery targets (direct Channel, group Channels, or Threads). */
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
  const routes = await buildInitialRoutes(db, scope, input.agentId, input);
  const row = await model.createWithLimits(
    {
      agentId: input.agentId,
      config: {
        autoApprove,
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
    let routes = row.config.routes;
    let delivery = row.config.delivery;
    if (input.delivery !== undefined) {
      const normalized = normalizeGenericWebhookRoutes(row.config);
      if (input.delivery === null) {
        routes = undefined;
        delivery = undefined;
      } else {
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
