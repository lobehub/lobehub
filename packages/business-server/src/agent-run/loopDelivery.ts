import type { LobeChatDatabase } from '@lobechat/database';
import type { InboundWebhookChannelDelivery, WebhookChannelReportResult } from '@lobechat/types';

/** Durable effects must not fall back to best-effort callbacks from an older host.
 * A replayed webhook must still check the original actor and destination. */
export type LoopWebhookReport = {
  operationId: string;
  webhookId: string;
  expected: {
    agentId: string;
    userId: string;
    workspaceId?: string | null;
    delivery: InboundWebhookChannelDelivery;
    trigger: string;
  };
};

export const reportLoopWebhookToChannel = async (
  _db: LobeChatDatabase,
  _params: LoopWebhookReport,
): Promise<WebhookChannelReportResult> => {
  throw new Error('This host cannot deliver scoped channel reports');
};
