import type {
  GenericWebhookTopicMode,
  InboundWebhookBranchInput,
  InboundWebhookChannelRouteInput,
  InboundWebhookDeliverySelection,
  InboundWebhookKind,
} from '@lobechat/types';

import { lambdaClient } from '@/libs/trpc/client';

export interface GenericWebhookSettings {
  autoApprove?: boolean;
  /** Ordered `if / else-if / else` delivery branches when creating a webhook. */
  branches?: InboundWebhookBranchInput[];
  delivery?: InboundWebhookDeliverySelection;
  instructions?: string | null;
  name?: string | null;
  /** Legacy initial Channel targets when creating a webhook. */
  routes?: InboundWebhookChannelRouteInput[];
  /** `reuse` only: an existing topic of the agent to continue; null clears it. */
  topicId?: string | null;
  topicMode?: GenericWebhookTopicMode;
}

/**
 * Renderer-side data layer for inbound webhooks — the automations that run an
 * agent without the user present: MCP event subscriptions, which agents create
 * in conversation, and generic webhooks, which a member creates on the agent's
 * Webhook page. Personal or workspace scope comes from the active workspace the
 * TRPC client already sends.
 */
class InboundWebhookService {
  /**
   * One kind in the active scope — custom webhooks (`generic`) or automations (`mcp_events`),
   * which are shown apart — optionally narrowed to one agent.
   */
  list = async (kind: InboundWebhookKind, agentId?: string) =>
    lambdaClient.inboundWebhook.list.query({ kind, ...(agentId && { agentId }) });

  /**
   * Asks the source server whether the subscription still delivers, resuming
   * paused delivery as a side effect. Returns the refreshed row; a problem the
   * check found comes back as the row's status, not as a thrown error.
   */
  /** One automation, as the list shows it. */
  get = async (id: string) => lambdaClient.inboundWebhook.get.query({ id });

  check = async (id: string) => lambdaClient.inboundWebhook.check.mutate({ id });

  delete = async (id: string) => lambdaClient.inboundWebhook.delete.mutate({ id });

  /** What the plan holds against creating another webhook here; null when nothing. */
  getPlanLimit = async () => lambdaClient.inboundWebhook.planLimit.query();

  getDeliveryTargets = async (agentId: string) =>
    lambdaClient.inboundWebhook.deliveryTargets.query({ agentId });

  /** A generic webhook for the agent, with its key: the one time the key is returned. */
  create = async (agentId: string, settings: GenericWebhookSettings) =>
    lambdaClient.inboundWebhook.create.mutate({ agentId, ...settings });

  update = async (id: string, changes: GenericWebhookSettings & { paused?: boolean }) =>
    lambdaClient.inboundWebhook.update.mutate({ id, ...changes });

  /**
   * A new key, returned this once; the old one stops working at once. The URL stays, but a caller
   * that sends the key as `?key=` needs the new key in its URL.
   */
  rotateToken = async (id: string) => lambdaClient.inboundWebhook.rotateToken.mutate({ id });

  /** A sample call through the real receiver: it wakes the agent like any caller would. */
  sendTest = async (id: string) => lambdaClient.inboundWebhook.sendTest.mutate({ id });

  listDeliveries = async (id: string, cursor?: { createdAt: string; id: string }) =>
    lambdaClient.inboundWebhook.listDeliveries.query({ cursor, id });

  /** Add or update an ordered `if / else-if / else` delivery branch on a webhook. */
  upsertBranch = async (id: string, branch: InboundWebhookBranchInput) =>
    lambdaClient.inboundWebhook.upsertBranch.mutate({ branch, id });

  /** Remove a conditional branch (or clear targets on the trailing `else` branch). */
  removeBranch = async (id: string, branchId: string) =>
    lambdaClient.inboundWebhook.removeBranch.mutate({ branchId, id });

  /** Reorder the conditional `if / else-if` branches on a webhook. */
  reorderBranches = async (id: string, branchIds: string[]) =>
    lambdaClient.inboundWebhook.reorderBranches.mutate({ branchIds, id });

  /** Add a Channel route to a webhook, or change one (`route.id`). */
  upsertRoute = async (id: string, route: InboundWebhookChannelRouteInput) =>
    lambdaClient.inboundWebhook.upsertRoute.mutate({ id, route });

  /** Remove one Channel route; returns the webhook without it. */
  removeRoute = async (id: string, routeId: string) =>
    lambdaClient.inboundWebhook.removeRoute.mutate({ id, routeId });
}

export const inboundWebhookService = new InboundWebhookService();
