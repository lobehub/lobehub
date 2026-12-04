import type { LobeChatDatabase } from '@lobechat/database';
import type {
  ChannelMessageMetadata,
  InboundWebhookChannelDelivery,
  InboundWebhookChannelRoute,
  RunChannelPostResult,
  WebhookChannelReportResult,
} from '@lobechat/types';

import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';
import { ChannelDeliveryError } from '@/server/services/inboundWebhook/reportRun';

export { ChannelDeliveryError } from '@/server/services/inboundWebhook/reportRun';

export interface ChannelDeliveryScope {
  userId: string;
  workspaceId?: string;
}

/**
 * Told to a run whose final answer is posted to a conversation from outside it. Empty when no such
 * delivery exists.
 */
export const CHANNEL_DELIVERY_INSTRUCTION: string = '';

/**
 * Checks a delivery target as its configurer and returns it normalized. Throws
 * `ChannelDeliveryError` for a target that cannot be used; the default has no usable target.
 */
export const assertChannelDelivery = async (
  _db: LobeChatDatabase,
  _scope: ChannelDeliveryScope,
  _agentId: string,
  _delivery: InboundWebhookChannelDelivery,
): Promise<InboundWebhookChannelDelivery> => {
  throw new ChannelDeliveryError('Channels are not available on this server');
};

/** The creator's default direct delivery, when the deployment supports it. */
export const resolveDefaultChannelDelivery = async (
  _db: LobeChatDatabase,
  _scope: ChannelDeliveryScope,
  _agentId: string,
): Promise<InboundWebhookChannelDelivery | undefined> => undefined;

/** Where a run is answering, when it runs for a conversation. The default knows none. */
export const channelOriginOfRun = async (
  _db: LobeChatDatabase,
  _operationId: string,
): Promise<{ channelId: string; threadId: string | null } | undefined> => undefined;

/**
 * Posts what a finished run concluded to the conversation it delivers to. The default has nowhere
 * to post.
 */
export const postRunAnswerToChannel = async (
  _db: LobeChatDatabase,
  _params: {
    agentId?: string;
    delivery: InboundWebhookChannelDelivery;
    metadata: ChannelMessageMetadata;
    operationId: string;
    requestKey: string;
    scope: ChannelDeliveryScope;
    trigger?: string;
  },
): Promise<{ error?: Error; result: RunChannelPostResult; topicId?: string }> => ({
  result: 'unavailable',
});

/**
 * Posts what a webhook-woken run concluded to the conversation the webhook delivers to. The
 * default has nowhere to post.
 */
export const reportWebhookRunToChannel = async (
  _db: LobeChatDatabase,
  _params: { operationId: string; webhookId: string },
): Promise<WebhookChannelReportResult> => 'unavailable';

/** The completion hook a webhook-woken run with a delivery carries; none when nothing is posted. */
export const createWebhookChannelReportHook = (
  _db: LobeChatDatabase,
  _webhookId: string,
): AgentHook | undefined => undefined;

/** Whether this server deployment has a Channel delivery implementation (false in OSS stub). */
export const isChannelDeliveryAvailable = (): boolean => false;

export interface WebhookRouteDeliveryParams {
  agentId: string;
  content: string;
  includeCards?: boolean;
  operationId: string;
  requestKey: string;
  route: InboundWebhookChannelRoute;
  scope: ChannelDeliveryScope;
  surfaceIds?: string[];
  topicId?: string;
  webhookId: string;
}

export interface WebhookRouteDeliveryResult {
  error?: Error;
  messageId?: string;
  result: 'posted' | 'silent' | 'unavailable';
}

/**
 * Posts one routed message (and optional A2UI cards) to a Layer 2 webhook route's Channel or
 * Thread as the webhook's Agent. The OSS default has nowhere to post.
 */
export const deliverWebhookRouteToChannel = async (
  _db: LobeChatDatabase,
  _params: WebhookRouteDeliveryParams,
): Promise<WebhookRouteDeliveryResult> => ({ result: 'unavailable' });
