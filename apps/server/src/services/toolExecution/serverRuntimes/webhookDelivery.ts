import {
  type DeliverToRouteParams,
  type DeliverToRouteState,
  WebhookDeliveryIdentifier,
} from '@lobechat/builtin-tool-webhook';
import type { BuiltinServerRuntimeOutput } from '@lobechat/types';
import { activeWebhookRoutes, isInboundWebhookOfKind, RequestTrigger } from '@lobechat/types';

import { deliverWebhookRouteToChannel } from '@/business/server/channel/runDelivery';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { InboundWebhookModel } from '@/database/models/inboundWebhook';
import { MessageModel } from '@/database/models/message';
import type { LobeChatDatabase } from '@/database/type';

import type { ServerRuntimeRegistration } from './types';

interface WebhookDeliveryContext {
  agentId?: string;
  db: LobeChatDatabase;
  operationId: string;
  toolCallId?: string;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

const errorResult = (code: string, message: string): BuiltinServerRuntimeOutput => ({
  content: message,
  error: { message, type: code },
  success: false,
});

/**
 * Runtime-injected delivery tool for Layer 2 routed webhook runs (`lobe-webhook-delivery`).
 *
 * Security invariants enforced on every call:
 * 1. Only runs inside a real `RequestTrigger.Webhook` operation.
 * 2. Derives `webhookId` strictly from the server-recorded `operation.appContext.sourceMessageId`
 *    -> `message.metadata.externalOrigin`, never from model arguments.
 * 3. Only delivers to an active route whitelisted on that webhook's `config.routes`.
 * 4. Idempotent per `(operationId, toolCallId)` via `requestKey`.
 */
export class WebhookDeliveryServerRuntime {
  constructor(private readonly ctx: WebhookDeliveryContext) {}

  deliverToRoute = async (params: DeliverToRouteParams): Promise<BuiltinServerRuntimeOutput> => {
    const routeId = params.routeId?.trim();
    if (!routeId) return errorResult('bad_request', 'routeId is required.');

    const { db, operationId, toolCallId, topicId, userId, workspaceId } = this.ctx;
    const operation = await new AgentOperationModel(db, userId, workspaceId).findById(operationId);
    if (!operation || operation.trigger !== RequestTrigger.Webhook)
      return errorResult(
        'forbidden',
        'deliverToRoute is only available inside a webhook-triggered run.',
      );

    const sourceMessageId =
      typeof operation.appContext?.sourceMessageId === 'string'
        ? operation.appContext.sourceMessageId
        : undefined;
    const sourceMessage = sourceMessageId
      ? await new MessageModel(db, userId, workspaceId).findById(sourceMessageId)
      : undefined;
    const origin = sourceMessage?.metadata?.externalOrigin;
    const webhookId =
      origin?.provider === 'webhook' && typeof origin.resourceId === 'string'
        ? origin.resourceId
        : undefined;
    if (!webhookId)
      return errorResult('forbidden', 'Could not verify the webhook source of this run.');

    const model = new InboundWebhookModel(db, userId, workspaceId);
    const row = await model.findById(webhookId);
    if (
      !row ||
      !isInboundWebhookOfKind(row, 'generic') ||
      row.status === 'paused' ||
      row.status === 'deleting'
    )
      return errorResult('not_found', 'Webhook is no longer active.');
    if (operation.agentId && row.agentId !== operation.agentId)
      return errorResult('forbidden', 'Webhook does not belong to this agent.');

    const route = activeWebhookRoutes(row.config).find((r) => r.id === routeId);
    if (!route)
      return errorResult(
        'route_not_allowed',
        `Route "${routeId}" is not an active route on this webhook. Only routeIds listed in <webhookRoutes> are allowed.`,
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
      topicId: operation.topicId ?? topicId,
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
      if (row.lastError === 'channel_unavailable') await model.update(row.id, { lastError: null });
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
    const {
      agentId,
      agentShareVisitor,
      operationId,
      serverDB: db,
      toolCallId,
      topicId,
      userId,
    } = context;
    if (!db || !userId || !operationId || agentShareVisitor)
      throw new Error('Webhook delivery requires an authenticated server webhook operation');
    return new WebhookDeliveryServerRuntime({
      agentId,
      db,
      operationId,
      toolCallId,
      topicId,
      userId,
      workspaceId: context.workspaceId,
    });
  },
  identifier: WebhookDeliveryIdentifier,
};
