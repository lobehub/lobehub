/**
 * How many inbound webhooks (custom webhooks and MCP Events subscriptions count
 * together) may exist. The open-source build sets no limit; a deployment that
 * needs one overrides this module through its own `@/business/server/...` mapping.
 */
import type { InboundWebhookLimits } from '@/database/models/inboundWebhook';

/** Where the webhook is created. */
export interface InboundWebhookLimitScope {
  userId: string;
  /** Set for a workspace; absent for the user's personal space. */
  workspaceId?: string;
}

/** The limits a new webhook is checked against; `null` = no limit. */
export const getInboundWebhookLimits = async (
  _scope: InboundWebhookLimitScope,
): Promise<InboundWebhookLimits | null> => null;
