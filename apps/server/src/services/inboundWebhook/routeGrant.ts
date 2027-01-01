import { createHash } from 'node:crypto';

import type { InboundWebhookBranch, InboundWebhookChannelRoute } from '@lobechat/types';
import { z } from 'zod';

/** The waker's internal exec parameter cannot be supplied by a JSON caller. */
export const webhookRouteGrantKey = Symbol('webhookRouteGrant');

export const webhookOperationGrantSchema = z.object({
  agentId: z.string().min(1),
  hasFallback: z.boolean().optional(),
  operationId: z.string().min(1),
  /** True when `routeDigests` records an ordered `if / else-if / else` branch chain. */
  orderedBranches: z.boolean().optional(),
  /** True when per-event `eventId` is required to isolate competing branches or silent drops. */
  requiresEventId: z.boolean().optional(),
  routeDigests: z.array(z.string()).min(1),
  userId: z.string().min(1),
  webhookId: z.string().min(1),
  workspaceId: z.string().nullable(),
});

export type WebhookRouteGrant = Omit<z.infer<typeof webhookOperationGrantSchema>, 'operationId'>;

/** Keep the exact destination and criteria without duplicating private route instructions on the operation. */
export const webhookRouteDigest = (route: InboundWebhookChannelRoute): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        route.id,
        route.channelId,
        route.threadId,
        route.instructions?.trim() ?? '',
        route.enabled !== false,
        // Preserve digests for runs started before fallback routes existed.
        ...(route.fallback ? ['fallback'] : []),
      ]),
    )
    .digest('hex');

/** Digest of one ordered `if / else-if / else` branch and all of its parallel Channel targets. */
export const webhookBranchDigest = (branch: InboundWebhookBranch): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        branch.id,
        !!branch.fallback,
        branch.condition?.trim() ?? '',
        branch.enabled !== false,
        branch.targets
          .filter((target) => target.enabled !== false)
          .map((target) => [
            target.id,
            target.channelId,
            target.threadId ?? null,
            target.instructions?.trim() ?? '',
          ]),
      ]),
    )
    .digest('hex');

export const WEBHOOK_ROUTE_TOOL_UNAVAILABLE =
  'Routed webhook delivery requires a run that can call deliverToRoute.';
