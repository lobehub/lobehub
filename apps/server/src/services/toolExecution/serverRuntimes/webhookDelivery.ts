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
} from '@lobechat/types';

import { deliverWebhookRouteToChannel } from '@/business/server/channel/runDelivery';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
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
 * 4. Idempotent per `(operationId, toolCallId)` via `requestKey`.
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

    const route = activeWebhookRoutes({
      routes: normalizeGenericWebhookRoutes(row.config),
    }).find((r) => r.id === routeId);
    if (!route || !grant.routeDigests.includes(webhookRouteDigest(route)))
      return errorResult(
        'route_not_allowed',
        `Route "${routeId}" was not granted to this run or has since changed.`,
      );

    const requestKey = `inbound-webhook-route:${operationId}:${toolCallId || route.id}`;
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

    if (outcome.result === 'posted')
      return {
        content: `Delivered to route ${route.id} (Channel ${route.channelId}${route.threadId ? `, Thread ${route.threadId}` : ''}).`,
        state,
        success: true,
      };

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
