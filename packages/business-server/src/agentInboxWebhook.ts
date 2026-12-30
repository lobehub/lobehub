import type {
  AgentInboxSourceContext,
  AgentInboxWebhook,
  AgentInboxWebhookInput,
} from '@/server/services/agentInbox/types';
import { AgentInboxError } from '@/server/services/agentInbox/types';

const unsupported = () =>
  new AgentInboxError(501, 'Webhook delivery is not available on this server');

/**
 * The endpoint a hosted agent registers to be woken when a run is queued for it, instead of
 * polling its inbox. The open-source build never pushes, so it stores none and says so; a
 * deployment maps its own `@/business/server/agentInboxWebhook` that stores the endpoint and
 * delivers to it (see `agentInboxQueued`).
 */
export const getAgentInboxWebhook = async (
  _ctx: AgentInboxSourceContext,
): Promise<AgentInboxWebhook | null> => null;

export const setAgentInboxWebhook = async (
  _ctx: AgentInboxSourceContext,
  _input: AgentInboxWebhookInput,
): Promise<AgentInboxWebhook> => {
  throw unsupported();
};

export const removeAgentInboxWebhook = async (_ctx: AgentInboxSourceContext): Promise<void> => {};
