import type { InboundWebhookItem } from '@lobechat/types';

/** Whether a webhook has anything for the unified webhook panel to show. */
export const hasWebhookDetails = (
  item: InboundWebhookItem,
  options?: { agentId?: string; channelsEnabled?: boolean },
) => {
  const channelsEnabled = options?.channelsEnabled ?? true;
  const hasAgent = !!(options?.agentId || item.agent?.id);
  return (
    !!item.endpoint ||
    !!item.instructions ||
    item.canManage ||
    (channelsEnabled &&
      ((item.branches?.length ?? 0) > 0 ||
        (item.routes?.length ?? 0) > 0 ||
        (item.source.kind === 'generic' && item.canConfigure && hasAgent)))
  );
};
