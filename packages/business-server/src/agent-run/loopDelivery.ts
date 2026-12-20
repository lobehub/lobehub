import type { LobeChatDatabase } from '@lobechat/database';
import type { InboundWebhookChannelDelivery, WebhookChannelReportResult } from '@lobechat/types';

import type { HeteroTurnUsage } from './heteroTurnUsage';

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

export type LoopUsageConsumer = (
  turn: HeteroTurnUsage,
  // Only the durable cleanup consumer sets retired after permanent operation deletion.
  observation: { occurredAt: Date; sourceSeq: number; retired?: true },
) => Promise<void>;

/** No external metering in the standalone build. Existing unacknowledged
 * deliveries remain pending if the deployment loses its consumer. */
export const deliverHeteroTurnUsage: LoopUsageConsumer | undefined = undefined;
