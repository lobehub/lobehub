import {
  type DeliverToRouteParams,
  type DeliverToRouteState,
  WebhookDeliveryIdentifier,
} from '@lobechat/builtin-tool-webhook';
import type { BuiltinServerRuntimeOutput } from '@lobechat/types';
import {
  activeWebhookRoutes,
  isInboundWebhookOfKind,
  normalizeGenericWebhookRoutes,
  RequestTrigger,
  webhookRouteMode,
} from '@lobechat/types';
import { and, eq, exists, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { deliverWebhookRouteToChannel } from '@/business/server/channel/runDelivery';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import { signalDecisions, signals } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  webhookOperationGrantSchema,
  webhookRouteDigest,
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

/**
 * Runtime-injected delivery tool for Layer 2 routed webhook runs (`builtin-webhook-delivery`).
 *
 * Security invariants enforced on every call:
 * 1. The waker granted this running operation its routes, not a message or trigger label.
 * 2. Operation, caller, grant, and current webhook must agree on the actor, agent and workspace.
 * 3. Only routes that are still active and unchanged since this wake may be used.
 * 4. An event can take multiple matching routes or the fallback routes, never both.
 * 5. Idempotent per event and route for fallback runs, otherwise per tool call.
 */
export class WebhookDeliveryServerRuntime {
  constructor(private readonly ctx: WebhookDeliveryContext) {}

  deliverToRoute = async (params: DeliverToRouteParams): Promise<BuiltinServerRuntimeOutput> => {
    const routeId = params.routeId?.trim();
    if (!routeId) return errorResult('bad_request', 'routeId is required.');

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

    const routes = activeWebhookRoutes({
      routes: normalizeGenericWebhookRoutes(row.config),
    });
    const route = routes.find((r) => r.id === routeId);
    if (!route || !grant.routeDigests.includes(webhookRouteDigest(route)))
      return errorResult(
        'route_not_allowed',
        `Route "${routeId}" was not granted to this run or has since changed.`,
      );

    // A fallback depends on the other rules too. Never act on an obsolete set of conditions.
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
      const mode = webhookRouteMode(route);
      // Decide before posting. Concurrent calls compete on the same event row; a failed post
      // cannot turn a match into a miss. Always routes neither set nor depend on this choice.
      const branch = sql`${signals.metadata} #>> '{extra,webhookBranch}'`;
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
            mode === 'always' ? undefined : sql`(${branch} is null or ${branch} = ${mode})`,
            // A follow-up can reach the running agent before its wake decision is settled.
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
      topicId: operation.topicId ?? undefined,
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
      if (eventId && outcome.messageId) {
        // Different events in this run can reach different Channels. Keep their receipts apart.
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
