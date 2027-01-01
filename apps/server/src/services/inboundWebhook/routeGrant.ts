import { createHash } from 'node:crypto';

import type { InboundWebhookChannelRoute } from '@lobechat/types';
import { z } from 'zod';

/** The waker's internal exec parameter cannot be supplied by a JSON caller. */
export const webhookRouteGrantKey = Symbol('webhookRouteGrant');

export const webhookOperationGrantSchema = z.object({
  agentId: z.string().min(1),
  hasFallback: z.boolean().optional(),
  operationId: z.string().min(1),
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

export const WEBHOOK_ROUTE_TOOL_UNAVAILABLE =
  'Routed webhook delivery requires a run that can call deliverToRoute.';
