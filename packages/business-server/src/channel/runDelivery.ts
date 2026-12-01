import type { LobeChatDatabase } from '@lobechat/database';
import type {
  ChannelMessageMetadata,
  InboundWebhookChannelDelivery,
  RunChannelPostResult,
  WebhookChannelReportResult,
} from '@lobechat/types';

import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';
import {
  assertChannelDelivery as assertDelivery,
  CHANNEL_DELIVERY_INSTRUCTION as DELIVERY_INSTRUCTION,
  channelOriginOfRun as originOfRun,
  createWebhookChannelReportHook as createReportHook,
  postRunAnswerToChannel as postAnswer,
  reportWebhookRunToChannel as reportWebhookRun,
} from '@/server/services/inboundWebhook/channelDelivery';

export { ChannelDeliveryError } from '@/server/services/inboundWebhook/reportRun';

export interface ChannelDeliveryScope {
  userId: string;
  workspaceId?: string;
}

/**
 * Told to a run whose final answer is posted to a conversation from outside it. Empty when no such
 * delivery exists.
 */
export const CHANNEL_DELIVERY_INSTRUCTION: string = DELIVERY_INSTRUCTION;

/**
 * Checks a delivery target as its configurer and returns it normalized. Throws
 * `ChannelDeliveryError` for a target that cannot be used.
 */
export const assertChannelDelivery = (
  db: LobeChatDatabase,
  scope: ChannelDeliveryScope,
  agentId: string,
  delivery: InboundWebhookChannelDelivery,
): Promise<InboundWebhookChannelDelivery> => assertDelivery(db, scope, agentId, delivery);

/** Where a run is answering, when it runs for a conversation. */
export const channelOriginOfRun = (
  db: LobeChatDatabase,
  operationId: string,
): Promise<{ channelId: string; threadId: string | null } | undefined> =>
  originOfRun(db, operationId);

/** Posts what a finished run concluded to the conversation it delivers to. */
export const postRunAnswerToChannel = (
  db: LobeChatDatabase,
  params: {
    agentId?: string;
    delivery: InboundWebhookChannelDelivery;
    metadata: ChannelMessageMetadata;
    operationId: string;
    requestKey: string;
    scope: ChannelDeliveryScope;
    trigger?: string;
  },
): Promise<{ error?: Error; result: RunChannelPostResult; topicId?: string }> =>
  postAnswer(db, params);

/** Posts what a webhook-woken run concluded to the conversation the webhook delivers to. */
export const reportWebhookRunToChannel = (
  db: LobeChatDatabase,
  params: { operationId: string; webhookId: string },
): Promise<WebhookChannelReportResult> => reportWebhookRun(db, params);

/** The completion hook a webhook-woken run with a delivery carries; none when nothing is posted. */
export const createWebhookChannelReportHook = (
  db: LobeChatDatabase,
  webhookId: string,
): AgentHook | undefined => createReportHook(db, webhookId);
