import type { InboundWebhookDeliveryTargets } from '@lobechat/types';
import { createReplica } from 'local-replica/react';

import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { defineReplica, replicaSWRDriver } from '@/libs/replica';
import { inboundWebhookService } from '@/services/inboundWebhook';

/**
 * Available Channel and Thread delivery targets for an agent's webhooks. Shared between the
 * webhook editor and the route editor so opening either reuses the same cached target list.
 */
export const webhookDeliveryTargets = createReplica(
  defineReplica<string, InboundWebhookDeliveryTargets>({
    fetcher: inboundWebhookService.getDeliveryTargets,
    key: (agentId) => agentId,
    name: 'agent-webhook-delivery-targets',
    storage: 'memory',
    version: 1,
  }),
  { driver: replicaSWRDriver },
);

/**
 * Read delivery targets only when the build ships Channels and the user has them enabled.
 * In OSS builds (`channelsAvailable === false`) this skips the TRPC call completely.
 */
export const useWebhookDeliveryTargets = (agentId: string) => {
  const channelsEnabled = useChannelsEnabled();
  const targets = webhookDeliveryTargets.useReplica(channelsEnabled ? agentId : null, {
    revalidateOnMount: true,
  });
  return { channelsEnabled, targets };
};
