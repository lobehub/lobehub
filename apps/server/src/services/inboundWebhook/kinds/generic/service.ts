import { randomBytes } from 'node:crypto';

import type {
  GenericWebhookTopicMode,
  InboundWebhookChannelDelivery,
  InboundWebhookChannelRoute,
  InboundWebhookChannelRouteInput,
  InboundWebhookStatus,
} from '@lobechat/types';
import {
  activeWebhookRoutes,
  genericWebhookIdentifierFromName,
  genericWebhookIdentifierOf,
  isInboundWebhookOfKind,
  MAX_INBOUND_WEBHOOK_ROUTES,
  uniqueGenericWebhookIdentifier,
} from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import { assertChannelDelivery } from '@/business/server/channel/runDelivery';
import type { InboundWebhookView, InboundWebhookViewOf } from '@/database/models/inboundWebhook';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import { TopicModel } from '@/database/models/topic';
import { inboundWebhooks } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';

import { receiveInboundWebhook } from '../../receiver';
import { generateWebhookToken } from './token';

export interface GenericWebhookSettings {
  autoApprove?: boolean;
  /** Post each run's answer to this Channel or Thread; null stops posting. Needs `autoApprove`. */
  delivery?: InboundWebhookChannelDelivery | null;
  instructions?: string | null;
  name?: string | null;
  /** `reuse` only: an existing Topic of the agent to continue; null clears it. */
  topicId?: string | null;
  topicMode?: GenericWebhookTopicMode;
}

export class GenericWebhookError extends Error {
  constructor(
    readonly code:
      | 'auto_approve_required'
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

/**
 * A Channel delivery, checked as the creator. Nobody can approve a tool in a Channel delivery's
 * run, so it never waits for approval; setting one needs the creator to have turned on
 * auto-approval, so that is never a side effect.
 */
const checkedDelivery = async (
  db: LobeChatDatabase,
  scope: { userId: string; workspaceId?: string },
  agentId: string,
  delivery: InboundWebhookChannelDelivery | null | undefined,
  autoApprove: boolean,
): Promise<InboundWebhookChannelDelivery | undefined> => {
  if (!delivery) return undefined;
  if (!autoApprove)
    throw new GenericWebhookError(
      'auto_approve_required',
      'Posting to a Channel needs auto-approval: nobody can approve a tool call there.',
    );
  return assertChannelDelivery(db, scope, agentId, delivery);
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
  const delivery = await checkedDelivery(db, scope, input.agentId, input.delivery, autoApprove);
  const row = await model.createWithLimits(
    {
      agentId: input.agentId,
      config: {
        autoApprove,
        ...(delivery && { delivery }),
        // Fixed from here on: renaming the webhook for people leaves what the Agent knows it as.
        // Made unique under the creation locks, below.
        identifier: genericWebhookIdentifierFromName(input.name),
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
    undefined,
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
    const routes = row.config.routes;
    if (!autoApprove && activeWebhookRoutes(row.config).length > 0)
      throw new GenericWebhookError(
        'auto_approve_required',
        'Active Channel routes need auto-approval: disable or remove routes before turning auto-approval off.',
      );
    // An unchanged delivery is checked again too: turning auto-approval off must not leave a
    // Channel delivery whose runs would approve tools anyway.
    const delivery = await checkedDelivery(
      db,
      scope,
      row.agentId,
      input.delivery === undefined ? row.config.delivery : input.delivery,
      autoApprove,
    );
    config = {
      autoApprove,
      ...(delivery && { delivery }),
      ...(row.config.identifier && { identifier: row.config.identifier }),
      ...(routes?.length ? { routes } : {}),
      topicMode,
      ...(topicId && { topicId }),
    };
  }
  const updated = await model.update(row.id, {
    ...(config && { config }),
    ...(input.instructions !== undefined && { instructions: clean(input.instructions) }),
    ...(input.name !== undefined && { name: clean(input.name) }),
    ...(status && { status }),
  });
  return asGeneric(updated);
}

const sameRouteTarget = (
  route: Pick<InboundWebhookChannelRoute, 'channelId' | 'threadId'>,
  channelId: string,
  threadId: string | undefined,
) => route.channelId === channelId && (route.threadId ?? undefined) === (threadId ?? undefined);

/**
 * Add or update a Layer 2 Channel route on a generic webhook. Matches by `input.id` when given,
 * otherwise upserts by `(channelId, threadId)` so re-stating a rule in the same Channel updates
 * it in place instead of creating duplicates.
 */
export async function upsertGenericWebhookRoute(
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  input: InboundWebhookChannelRouteInput & { autoApprove?: boolean },
): Promise<{ route: InboundWebhookChannelRoute; row: InboundWebhookViewOf<'generic'> }> {
  const instructions = input.instructions.trim();
  if (!instructions)
    throw new GenericWebhookError('invalid_route', 'Route instructions cannot be empty.');

  const enabled = input.enabled ?? true;
  const autoApprove = input.autoApprove ?? row.config.autoApprove;
  if (enabled && !autoApprove)
    throw new GenericWebhookError(
      'auto_approve_required',
      'Posting to a Channel needs auto-approval: nobody can approve a tool call there.',
    );

  const scope = { userId: row.userId, workspaceId: row.workspaceId ?? undefined };
  const checked = await assertChannelDelivery(db, scope, row.agentId, {
    channelId: input.channelId,
    ...(input.threadId ? { threadId: input.threadId } : {}),
  });

  const existing = [...(row.config.routes ?? [])];
  let index = -1;
  if (input.id) {
    index = existing.findIndex((route) => route.id === input.id);
    if (index === -1) throw new GenericWebhookError('not_found', 'Route not found.');
  } else {
    index = existing.findIndex((route) =>
      sameRouteTarget(route, checked.channelId, checked.threadId),
    );
  }

  const nextRoute: InboundWebhookChannelRoute = {
    channelId: checked.channelId,
    ...(enabled ? {} : { enabled: false }),
    id: index >= 0 ? existing[index].id : `rt_${randomBytes(6).toString('hex')}`,
    instructions,
    ...(checked.threadId ? { threadId: checked.threadId } : {}),
  };

  if (index >= 0) {
    existing[index] = nextRoute;
  } else {
    if (existing.length >= MAX_INBOUND_WEBHOOK_ROUTES)
      throw new GenericWebhookError(
        'route_limit',
        `A webhook can have at most ${MAX_INBOUND_WEBHOOK_ROUTES} Channel routes.`,
      );
    existing.push(nextRoute);
  }

  const model = await ownerModel(db, row);
  const updated = await model.update(row.id, {
    config: {
      ...row.config,
      autoApprove,
      routes: existing,
    },
  });
  return { route: nextRoute, row: asGeneric(updated) };
}

/** Remove a Layer 2 Channel route from a generic webhook, by `routeId` or `(channelId, threadId)`. */
export async function removeGenericWebhookRoute(
  db: LobeChatDatabase,
  row: InboundWebhookViewOf<'generic'>,
  selector: { channelId?: string; routeId?: string; threadId?: string },
): Promise<InboundWebhookViewOf<'generic'>> {
  const existing = row.config.routes ?? [];
  const index = selector.routeId
    ? existing.findIndex((route) => route.id === selector.routeId)
    : selector.channelId
      ? existing.findIndex((route) =>
          sameRouteTarget(route, selector.channelId!, selector.threadId),
        )
      : -1;
  if (index === -1) throw new GenericWebhookError('not_found', 'Route not found.');

  const remaining = existing.filter((_, i) => i !== index);
  const { routes: _prev, ...restConfig } = row.config;
  const model = await ownerModel(db, row);
  const updated = await model.update(row.id, {
    config: remaining.length > 0 ? { ...restConfig, routes: remaining } : restConfig,
  });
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
    error: typeof result.body.error === 'string' ? result.body.error : undefined,
    status: result.status,
  };
}
