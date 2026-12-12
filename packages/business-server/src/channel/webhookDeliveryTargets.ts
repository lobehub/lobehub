import type { LobeChatDatabase } from '@lobechat/database';
import type { InboundWebhookChannelDelivery, InboundWebhookDeliveryTargets } from '@lobechat/types';

import type { ChannelDeliveryScope } from './runDelivery';

/** The creator's default direct delivery, when the deployment supports it. */
export const resolveDefaultChannelDelivery = async (
  _db: LobeChatDatabase,
  _scope: ChannelDeliveryScope,
  _agentId: string,
): Promise<InboundWebhookChannelDelivery | undefined> => undefined;

/** The caller's available delivery targets for this Agent. */
export const listAgentDeliveryTargets = async (
  _db: LobeChatDatabase,
  _scope: ChannelDeliveryScope,
  _agentId: string,
): Promise<InboundWebhookDeliveryTargets> => ({
  available: false,
  channels: [],
  directChannel: null,
});
