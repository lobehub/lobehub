import { A2uiApiName, A2uiIdentifier } from '@lobechat/builtin-tool-a2ui';
import {
  type DeliverToRouteParams,
  type DeliverToRouteState,
  type DeliverToRouteTargetResult,
  WebhookDeliveryIdentifier,
} from '@lobechat/builtin-tool-webhook';
import type {
  BuiltinServerRuntimeOutput,
  GenericWebhookConfig,
  InboundWebhookBranch,
} from '@lobechat/types';
import {
  activeWebhookRoutes,
  flattenWebhookBranchesToRoutes,
  isInboundWebhookOfKind,
  normalizeGenericWebhookBranches,
  normalizeGenericWebhookRoutes,
  RequestTrigger,
  resolveWebhookDeliveryPlan,
  webhookRouteMode,
} from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';
import { toSurfaceRecords } from '@lobehub/a2ui/records';
import { and, eq, exists, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { deliverWebhookRouteToChannel } from '@/business/server/channel/runDelivery';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import { MessageModel } from '@/database/models/message';
import { channelMessages, signalDecisions, signals } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  webhookBranchDigest,
  webhookOperationGrantSchema,
  webhookRouteDigest,
  type WebhookRouteGrant,
} from '@/server/services/inboundWebhook/routeGrant';

import type { ServerRuntimeRegistration } from './types';

interface WebhookDeliveryContext {
  agentId: string;
  db: LobeChatDatabase;
  operationId: string;
  toolCallId?: string;
  userId: string;
  workspaceId?: string;
}

const errorResult = (code: string, message: string): BuiltinServerRuntimeOutput => ({
  content: message,
  error: { message, type: code },
  success: false,
});

const isBranchGranted = (
  grant: WebhookRouteGrant,
  activeBranches: readonly InboundWebhookBranch[],
  branchIndex: number,
): boolean => {
  const branch = activeBranches[branchIndex];
  if (!branch || branchIndex >= grant.routeDigests.length) return false;
  return activeBranches
    .slice(0, branchIndex + 1)
    .every((entry, idx) => grant.routeDigests[idx] === webhookBranchDigest(entry));
};

/**
 * Snapshot unposted A2UI `surfaceIds` drawn so far in this run before fanning out across multiple
 * parallel targets, so every destination in the branch receives the same cards without racing on
 * the first post marking them consumed.
 */
const resolveSharedUnpostedSurfaceIds = async (
  db: LobeChatDatabase,
  params: {
    operationId: string;
    topicId?: string | null;
    userId: string;
    webhookId: string;
    workspaceId?: string;
  },
): Promise<string[] | undefined> => {
  const { operationId, topicId, userId, webhookId, workspaceId } = params;
  if (!topicId || typeof db.select !== 'function') return undefined;
  try {
    const states = await new MessageModel(db, userId, workspaceId).listToolStatesByOperationId({
      apiName: A2uiApiName.renderUI,
      identifier: A2uiIdentifier,
      operationId,
      topicId,
    });
    const drawnIds = [
      ...new Set(
        toSurfaceRecords(states.map((s) => (isRecord(s) ? s.surface : undefined))).map(
          (record) => record.surfaceId,
        ),
      ),
    ];
    if (!drawnIds.length) return undefined;
    const postedRows = await db
      .select({ metadata: channelMessages.metadata })
      .from(channelMessages)
      .where(
        and(
          sql`(${channelMessages.metadata}->>'source') = 'inbound-webhook'`,
          sql`(${channelMessages.metadata}->>'webhookId') = ${webhookId}`,
          sql`(${channelMessages.metadata}->>'operationId') = ${operationId}`,
        ),
      );
    const postedIds = new Set(
      postedRows.flatMap((row) => {
        const surfaces = isRecord(row.metadata) ? row.metadata.surfaces : undefined;
        if (!Array.isArray(surfaces)) return [];
        return surfaces.flatMap((surface) =>
          isRecord(surface) && typeof surface.surfaceId === 'string' ? [surface.surfaceId] : [],
        );
      }),
    );
    const unposted = drawnIds.filter((id) => !postedIds.has(id));
    return unposted.length > 0 ? unposted : undefined;
  } catch (error) {
    console.error('[webhookDelivery] Resolving unposted A2UI surfaces failed', error);
    return undefined;
  }
};

/**
 * Runtime-injected delivery tool for routed webhook runs (`builtin-webhook-delivery`).
 *
 * Security invariants enforced on every call:
 * 1. The waker granted this running operation its ordered branches, not a message or trigger label.
 * 2. Operation, caller, grant, and current webhook must agree on the actor, agent and workspace.
 * 3. Only an active branch whose preceding `if / else-if` chain is unchanged since wake may fire.
 * 4. An event can match AT MOST ONE branch across the entire `if / else-if / else` chain.
 * 5. Delivery fans out in parallel across all Channel targets of the matched branch, enforcing
 *    per-target custom content when configured.
 */
export class WebhookDeliveryServerRuntime {
  constructor(private readonly ctx: WebhookDeliveryContext) {}

  deliverToRoute = async (params: DeliverToRouteParams): Promise<BuiltinServerRuntimeOutput> => {
    const branchId = params.branchId?.trim() || params.routeId?.trim();
    if (!branchId) return errorResult('bad_request', 'branchId is required.');

    const { agentId, db, operationId, toolCallId, userId, workspaceId } = this.ctx;
    const operation = await new AgentOperationModel(db, userId, workspaceId).findById(operationId);
    const { data: grant } = webhookOperationGrantSchema.safeParse(
      operation?.metadata?.webhookRouteGrant,
    );
    if (
      !operation ||
      operation.trigger !== RequestTrigger.Webhook ||
      operation.status !== 'running' ||
      !grant ||
      grant.operationId !== operationId ||
      operation.id !== operationId ||
      grant.agentId !== agentId ||
      operation.agentId !== agentId ||
      grant.userId !== userId ||
      operation.userId !== userId ||
      grant.workspaceId !== (workspaceId ?? null) ||
      operation.workspaceId !== grant.workspaceId
    )
      return errorResult('forbidden', 'No webhook route grant for this operation.');

    const row = await new InboundWebhookModel(db, userId, workspaceId).findById(grant.webhookId);
    if (!row || !isInboundWebhookOfKind(row, 'generic') || row.status !== 'active')
      return errorResult('not_found', 'Webhook is no longer active.');
    if (
      row.id !== grant.webhookId ||
      row.agentId !== agentId ||
      row.userId !== userId ||
      row.workspaceId !== grant.workspaceId
    )
      return errorResult('forbidden', 'Webhook does not belong to this operation.');

    if (!grant.orderedBranches) {
      return this.deliverLegacyFlatRoute(params, {
        grant,
        routeId: branchId,
        row,
        topicId: operation.topicId,
      });
    }

    const plan = resolveWebhookDeliveryPlan(row);
    const activeBranches =
      plan.kind === 'branches'
        ? plan.branches
        : plan.kind === 'direct'
          ? [
              {
                fallback: true,
                id: branchId,
                targets: [
                  {
                    channelId: plan.delivery.channelId,
                    id: branchId,
                    ...(plan.delivery.threadId ? { threadId: plan.delivery.threadId } : {}),
                  },
                ],
              } satisfies InboundWebhookBranch,
            ]
          : [];
    const branchIndex = activeBranches.findIndex(
      (b) =>
        b.id === branchId ||
        (!b.fallback && b.targets.length === 1 && b.targets[0].id === branchId),
    );
    const branch = branchIndex >= 0 ? activeBranches[branchIndex] : undefined;
    if (!branch || !isBranchGranted(grant, activeBranches, branchIndex))
      return errorResult(
        'route_not_allowed',
        `Branch "${branchId}" was not granted to this run or has since changed.`,
      );

    if (branch.targets.length === 0)
      return errorResult(
        'route_not_allowed',
        `Branch "${branch.id}" is configured as silent ignore and posts to no Channels.`,
      );

    // Validate per-target custom content requirements before locking the event's branch choice.
    const resolvedContents = new Map<string, string>();
    for (const target of branch.targets) {
      if (branch.targets.length > 1 && target.instructions?.trim()) {
        const custom = params.targetContents?.[target.id];
        if (custom === undefined)
          return errorResult(
            'bad_request',
            `Target "${target.id}" in branch "${branch.id}" has custom formatting instructions; provide its tailored message in targetContents["${target.id}"].`,
          );
        resolvedContents.set(target.id, custom);
      } else {
        resolvedContents.set(target.id, params.targetContents?.[target.id] ?? params.content ?? '');
      }
    }

    const requiresEventId = Boolean(grant.requiresEventId ?? grant.hasFallback);
    const parsedEventId = z.uuid().safeParse(params.eventId).data;
    if (requiresEventId && !parsedEventId)
      return errorResult('bad_request', 'Pass the id of the <event> as eventId.');

    const eventId = parsedEventId;
    if (eventId && typeof db.update === 'function') {
      const claimedBranch = sql`${signals.metadata} #>> '{extra,webhookBranchId}'`;
      const [accepted] = await db
        .update(signals)
        .set({
          metadata: sql`jsonb_set(${signals.metadata}, '{extra,webhookBranchId}', to_jsonb(${branch.id}::text))`,
        })
        .where(
          and(
            eq(signals.id, eventId),
            eq(signals.userId, userId),
            eq(signals.agentId, agentId),
            eq(signals.source, 'webhook'),
            eq(signals.scopeKey, `inbound-webhook:${row.id}`),
            sql`(${claimedBranch} is null or ${claimedBranch} = ${branch.id})`,
            or(
              sql`${signals.metadata} #>> '{extra,inboundWebhookWake,steer,operationId}' = ${operationId}`,
              exists(
                db
                  .select({ id: signalDecisions.id })
                  .from(signalDecisions)
                  .where(
                    and(
                      eq(signalDecisions.signalId, signals.id),
                      eq(signalDecisions.operationId, operationId),
                      eq(signalDecisions.outcome, 'wake'),
                    ),
                  ),
              ),
            ),
          ),
        )
        .returning({ id: signals.id });
      if (!accepted)
        return errorResult(
          'route_not_allowed',
          'This event is outside the run or already matched another branch.',
        );
    }

    const sharedSurfaceIds =
      branch.targets.length > 1 && params.includeCards !== false && !params.surfaceIds
        ? await resolveSharedUnpostedSurfaceIds(db, {
            operationId,
            topicId: operation.topicId,
            userId: row.userId,
            webhookId: row.id,
            workspaceId: row.workspaceId ?? undefined,
          })
        : undefined;
    const effectiveSurfaceIds = params.surfaceIds ?? sharedSurfaceIds;

    const multiTarget = branch.targets.length > 1;
    const outcomes = await Promise.all(
      branch.targets.map(async (target) => {
        const requestKey =
          !multiTarget && !eventId
            ? `inbound-webhook-route:${operationId}:${toolCallId || branch.id}`
            : `inbound-webhook-route:${operationId}:${eventId ? `${eventId}:${branch.id}:${target.id}` : `${toolCallId || branch.id}:${target.id}`}`;
        const outcome = await deliverWebhookRouteToChannel(db, {
          agentId: row.agentId,
          content: resolvedContents.get(target.id) ?? '',
          includeCards: params.includeCards,
          operationId,
          requestKey,
          route: {
            channelId: target.channelId,
            id: target.id,
            ...(target.instructions ? { instructions: target.instructions } : {}),
            ...(target.threadId ? { threadId: target.threadId } : {}),
          },
          scope: { userId: row.userId, workspaceId: row.workspaceId ?? undefined },
          surfaceIds: effectiveSurfaceIds,
          topicId: operation.topicId ?? undefined,
          webhookId: row.id,
        });
        return { outcome, target };
      }),
    );

    const postedIds = outcomes
      .map(({ outcome }) => (outcome.result === 'posted' ? outcome.messageId : undefined))
      .filter((id): id is string => !!id);

    if (eventId && postedIds.length > 0 && typeof db.update === 'function') {
      const additions = JSON.stringify(postedIds);
      await db
        .update(signals)
        .set({
          metadata: sql`jsonb_set(${signals.metadata}, '{extra,webhookPostIds}', coalesce(${signals.metadata} #> '{extra,webhookPostIds}', '[]'::jsonb) || ${additions}::jsonb)`,
        })
        .where(and(eq(signals.id, eventId), eq(signals.userId, userId)))
        .catch((error) => console.error('[webhookDelivery] Recording post failed', error));
    }

    const deliveries: DeliverToRouteTargetResult[] = outcomes.map(({ outcome, target }) => ({
      channelId: target.channelId,
      ...(outcome.messageId && { messageId: outcome.messageId }),
      result: outcome.result,
      targetId: target.id,
      threadId: target.threadId ?? null,
    }));

    const first = outcomes[0]!;
    const anyPosted = outcomes.some(({ outcome }) => outcome.result === 'posted');
    const allSilent = outcomes.every(({ outcome }) => outcome.result === 'silent');
    const aggregateResult: DeliverToRouteState['result'] = anyPosted
      ? 'posted'
      : allSilent
        ? 'silent'
        : 'unavailable';

    const includeExtendedState = multiTarget || Boolean(params.branchId);
    const state: DeliverToRouteState = {
      ...(includeExtendedState && { branchId: branch.id, deliveries }),
      channelId: first.target.channelId,
      ...(first.outcome.messageId && { messageId: first.outcome.messageId }),
      result: aggregateResult,
      routeId: branch.id,
      threadId: first.target.threadId ?? null,
    };

    if (anyPosted) {
      const failedTargets = outcomes.filter(({ outcome }) => outcome.result !== 'posted');
      const summary = outcomes
        .filter(({ outcome }) => outcome.result === 'posted')
        .map(
          ({ target }) =>
            `Channel ${target.channelId}${target.threadId ? ` (Thread ${target.threadId})` : ''}`,
        )
        .join(', ');
      const partialNote = failedTargets.length
        ? ` (${failedTargets.length} target(s) unavailable: ${failedTargets.map(({ target }) => target.channelId).join(', ')})`
        : '';
      return {
        content: `Delivered branch ${branch.id} to ${summary}${partialNote}.`,
        state,
        success: true,
      };
    }

    if (allSilent)
      return {
        content: 'Nothing was posted: provide non-empty content or draw an A2UI card first.',
        error: { message: 'Empty delivery', type: 'empty_delivery' },
        state,
        success: false,
      };

    const firstUnavailable = outcomes.find(({ outcome }) => outcome.result === 'unavailable');
    return {
      content:
        firstUnavailable?.outcome.error?.message ||
        `Target Channel ${first.target.channelId} is unavailable for this Agent.`,
      error: {
        message: firstUnavailable?.outcome.error?.message || 'Channel unavailable',
        type: 'channel_unavailable',
      },
      state,
      success: false,
    };
  };

  /**
   * Preserve pre-deployment flat-route execution for operations already running at deployment
   * whose persisted grant lacks `orderedBranches` and stores individual flat `webhookRouteDigest`s.
   */
  private deliverLegacyFlatRoute = async (
    params: DeliverToRouteParams,
    input: {
      grant: WebhookRouteGrant;
      routeId: string;
      row: {
        agentId: string;
        config: GenericWebhookConfig;
        id: string;
        userId: string;
        workspaceId: string | null;
      };
      topicId?: string | null;
    },
  ): Promise<BuiltinServerRuntimeOutput> => {
    const { agentId, db, operationId, toolCallId, userId } = this.ctx;
    const { grant, routeId, row, topicId } = input;
    const routes =
      row.config.branches !== undefined
        ? flattenWebhookBranchesToRoutes(normalizeGenericWebhookBranches(row.config)).filter(
            (r) => r.enabled !== false,
          )
        : activeWebhookRoutes({
            routes: normalizeGenericWebhookRoutes(row.config),
          });
    const route = routes.find((r) => r.id === routeId);
    if (!route || !grant.routeDigests.includes(webhookRouteDigest(route)))
      return errorResult(
        'route_not_allowed',
        `Route "${routeId}" was not granted to this run or has since changed.`,
      );

    if (
      route.fallback &&
      (!grant.hasFallback ||
        routes.length !== grant.routeDigests.length ||
        routes.some((entry) => !grant.routeDigests.includes(webhookRouteDigest(entry))))
    )
      return errorResult(
        'route_not_allowed',
        'Webhook routes changed since this event was evaluated.',
      );

    const eventId = grant.hasFallback ? z.uuid().safeParse(params.eventId).data : undefined;
    if (grant.hasFallback) {
      if (!eventId) return errorResult('bad_request', 'Pass the id of the <event> as eventId.');
      if (typeof db.update === 'function') {
        const mode = webhookRouteMode(route);
        const claimed = sql`${signals.metadata} #>> '{extra,webhookBranch}'`;
        const [accepted] = await db
          .update(signals)
          .set({
            metadata:
              mode === 'always'
                ? signals.metadata
                : sql`jsonb_set(${signals.metadata}, '{extra,webhookBranch}', to_jsonb(${mode}::text))`,
          })
          .where(
            and(
              eq(signals.id, eventId),
              eq(signals.userId, userId),
              eq(signals.agentId, agentId),
              eq(signals.source, 'webhook'),
              eq(signals.scopeKey, `inbound-webhook:${row.id}`),
              mode === 'always' ? undefined : sql`(${claimed} is null or ${claimed} = ${mode})`,
              or(
                sql`${signals.metadata} #>> '{extra,inboundWebhookWake,steer,operationId}' = ${operationId}`,
                exists(
                  db
                    .select({ id: signalDecisions.id })
                    .from(signalDecisions)
                    .where(
                      and(
                        eq(signalDecisions.signalId, signals.id),
                        eq(signalDecisions.operationId, operationId),
                        eq(signalDecisions.outcome, 'wake'),
                      ),
                    ),
                ),
              ),
            ),
          )
          .returning({ id: signals.id });
        if (!accepted)
          return errorResult(
            'route_not_allowed',
            'This event is outside the run or already took the other branch.',
          );
      }
    }

    const requestKey = `inbound-webhook-route:${operationId}:${eventId ? `${eventId}:${route.id}` : toolCallId || route.id}`;
    const outcome = await deliverWebhookRouteToChannel(db, {
      agentId: row.agentId,
      content: params.content ?? '',
      includeCards: params.includeCards,
      operationId,
      requestKey,
      route,
      scope: { userId: row.userId, workspaceId: row.workspaceId ?? undefined },
      surfaceIds: params.surfaceIds,
      topicId: topicId ?? undefined,
      webhookId: row.id,
    });

    const state: DeliverToRouteState = {
      channelId: route.channelId,
      ...(outcome.messageId && { messageId: outcome.messageId }),
      result: outcome.result,
      routeId: route.id,
      threadId: route.threadId ?? null,
    };

    if (outcome.result === 'posted') {
      if (eventId && outcome.messageId && typeof db.update === 'function') {
        await db
          .update(signals)
          .set({
            metadata: sql`jsonb_set(${signals.metadata}, '{extra,webhookPostIds}', coalesce(${signals.metadata} #> '{extra,webhookPostIds}', '[]'::jsonb) || jsonb_build_array(${outcome.messageId}::text))`,
          })
          .where(and(eq(signals.id, eventId), eq(signals.userId, userId)))
          .catch((error) => console.error('[webhookDelivery] Recording post failed', error));
      }
      return {
        content: `Delivered to route ${route.id} (Channel ${route.channelId}${route.threadId ? `, Thread ${route.threadId}` : ''}).`,
        state,
        success: true,
      };
    }

    if (outcome.result === 'silent')
      return {
        content: 'Nothing was posted: provide non-empty content or draw an A2UI card first.',
        error: { message: 'Empty delivery', type: 'empty_delivery' },
        state,
        success: false,
      };

    return {
      content:
        outcome.error?.message ||
        `Target Channel ${route.channelId} is unavailable for this Agent.`,
      error: {
        message: outcome.error?.message || 'Channel unavailable',
        type: 'channel_unavailable',
      },
      state,
      success: false,
    };
  };
}

export const webhookDeliveryRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    const { agentId, agentShareVisitor, operationId, serverDB: db, toolCallId, userId } = context;
    if (!db || !userId || !agentId || !operationId || agentShareVisitor)
      throw new Error('Webhook delivery requires an authenticated server webhook operation');
    return new WebhookDeliveryServerRuntime({
      agentId,
      db,
      operationId,
      toolCallId,
      userId,
      workspaceId: context.workspaceId,
    });
  },
  identifier: WebhookDeliveryIdentifier,
};
