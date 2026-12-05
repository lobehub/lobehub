import type { InboundWebhookItem } from '@lobechat/types';

import { useClientDataSWR } from '@/libs/swr';
import { inboundWebhookService } from '@/services/inboundWebhook';

/** SWR key; `useClientDataSWR` adds the active workspace, so each scope keeps its own list. */
export const TRIGGERS_SWR_KEY = 'inbound-triggers';

/**
 * Unified list of inbound triggers (connector app events + custom webhooks) in the active scope,
 * optionally narrowed to one agent. In-place mutations patch the cached list so rows don't jump.
 */
export const useTriggers = (agentId?: string) => {
  const { data, error, isLoading, mutate } = useClientDataSWR<InboundWebhookItem[]>(
    agentId ? [TRIGGERS_SWR_KEY, agentId] : [TRIGGERS_SWR_KEY],
    () => inboundWebhookService.list(undefined, agentId),
  );

  const addRow = (item: InboundWebhookItem) =>
    mutate((rows) => [item, ...(rows ?? []).filter((row) => row.id !== item.id)], {
      revalidate: false,
    });

  const replaceRow = (next: InboundWebhookItem) =>
    mutate((rows) => rows?.map((row) => (row.id === next.id ? next : row)), {
      revalidate: false,
    });

  const removeRow = (id: string) =>
    mutate((rows) => rows?.filter((row) => row.id !== id), { revalidate: false });

  return { addRow, data, error, isLoading, reload: () => mutate(), removeRow, replaceRow };
};
