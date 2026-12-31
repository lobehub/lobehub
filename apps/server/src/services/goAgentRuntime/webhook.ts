import { RequestTrigger, resolveWebhookDeliveryPlan } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import { ConnectorModel } from '@/database/models/connector';
import { InboundWebhookModel, type InboundWebhookView } from '@/database/models/inboundWebhook';
import { inboundWebhooks, userConnectors } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { canPerformResourceAction, getResourceMeta } from '@/server/services/resourcePermission';

import type { InternalExecAgentParams } from '../aiAgent/types';
import { webhookRouteGrantKey } from '../inboundWebhook/routeGrant';
import type { WebhookSignalClaim } from '../inboundWebhook/wakeClaim';
import { sha256 } from './host/seal';
import { revoked, type Scope } from './scope';

/**
 * Whether the webhook's owner may still run its agent, checked at every wake rather than once at
 * creation: a member removed from the workspace, or one whose access to the agent was taken away,
 * keeps the rows they created, and a call must not run the agent as them. Personal agents have no
 * one else to answer to.
 */
export const webhookOwnerMayRun = async (db: LobeChatDatabase, row: InboundWebhookView) => {
  if (!row.workspaceId) return true;
  const meta = await getResourceMeta(db, 'agent', row.agentId);
  if (!meta) return false;
  return canPerformResourceAction({
    action: 'use',
    db,
    meta,
    resourceId: row.agentId,
    resourceType: 'agent',
    userId: row.userId,
    workspaceId: row.workspaceId,
  });
};

/** What the wake was granted by its webhook, as it was when the events were claimed. */
interface Binding {
  /** Its result is reported to a Channel. */
  channel: boolean;
  id: string;
  revision: string;
  /** One of its events ends the subscription. */
  termination: boolean;
}
const issuer = Symbol('inbound webhook wake');
type ScopeWithAgent = Scope & { agentId: string; topicId?: string | null };

export interface WebhookSource {
  readonly accept: (
    db: LobeChatDatabase,
    operationId: string,
    scope: ScopeWithAgent,
  ) => Promise<void>;
  readonly grant: Binding;
  readonly [issuer]: true;
  readonly kind: 'webhook';
  readonly routed: boolean;
  readonly sourceId: string;
  readonly trigger: RequestTrigger;
}

/** Only the claim holder issues this object. Neither signal bodies nor the
 * renewable lease token belong in a command, trace or operation. */
export function webhookSource(
  claim: WebhookSignalClaim,
  routed: boolean,
  settle: (db: LobeChatDatabase, operationId: string, topicId: string) => Promise<void>,
): WebhookSource {
  const { row } = claim;
  const deliveryPlan = resolveWebhookDeliveryPlan(row);
  const grant: Binding = {
    id: row.id,
    revision: revision(row),
    channel: !routed && deliveryPlan.kind === 'direct',
    termination:
      row.kind === 'mcp_events' &&
      claim.batch.some((item) => item.metadata.extra?.control === 'terminated'),
  };
  return {
    [issuer]: true,
    kind: 'webhook',
    routed,
    grant,
    trigger: row.kind === 'mcp_events' ? RequestTrigger.McpEvent : RequestTrigger.Webhook,
    sourceId: sha256(JSON.stringify([row.kind, row.id, claim.batch.map((item) => item.id).sort()])),
    async accept(db, operationId, scope) {
      if (!scope.topicId || !(await isCurrent(db, scope, grant))) revoked();
      await settle(db, operationId, scope.topicId);
    },
  };
}

export function requireWakeSource(source: WebhookSource, params: InternalExecAgentParams) {
  if (
    !source[issuer] ||
    source.routed !== !!params[webhookRouteGrantKey] ||
    source.trigger !== params.trigger ||
    params.externalOrigin?.resourceId !== source.grant.id ||
    (params.trigger === RequestTrigger.McpEvent
      ? params.externalOrigin.provider !== 'mcp-events' || !params.appContext?.topicId
      : params.trigger !== RequestTrigger.Webhook ||
        params.externalOrigin.provider !== 'webhook') ||
    (source.grant.channel
      ? params.hooks?.length !== 1 ||
        params.hooks[0].id !== 'inbound-webhook-report:' + source.grant.id ||
        params.hooks[0].type !== 'onComplete'
      : !!params.hooks?.length)
  )
    revoked();
}

const canonical = (value: unknown) =>
  JSON.stringify(value, (_, item) =>
    !item || typeof item !== 'object' || Array.isArray(item)
      ? item
      : Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        ),
  );

function revision(row: InboundWebhookView) {
  // Cursor advancement, wake counters and lease renewal are unrelated
  // writes. The target, installation and authorized task are not.
  return sha256(
    canonical([
      row.id,
      row.userId,
      row.workspaceId,
      row.kind,
      row.agentId,
      row.topicId,
      row.connectorId,
      row.config,
      row.instructions,
      row.verification,
    ]),
  );
}

/** Reads the webhook again, and holds it until the turn is written. */
async function isCurrent(db: LobeChatDatabase, scope: ScopeWithAgent, grant: Binding) {
  await db
    .select({ id: inboundWebhooks.id })
    .from(inboundWebhooks)
    .where(and(eq(inboundWebhooks.id, grant.id), eq(inboundWebhooks.userId, scope.userId)))
    .for('share');
  const item = await new InboundWebhookModel(
    db,
    scope.userId,
    scope.workspaceId ?? undefined,
  ).findById(grant.id);
  if (
    !item ||
    item.agentId !== scope.agentId ||
    item.userId !== scope.userId ||
    (item.workspaceId ?? null) !== (scope.workspaceId ?? null) ||
    revision(item) !== grant.revision ||
    !(
      item.status === 'active' ||
      item.status === 'error' ||
      (grant.termination && item.status === 'terminated')
    ) ||
    !(await webhookOwnerMayRun(db, item))
  )
    return false;
  if (item.kind !== 'mcp_events') return true;

  if (!item.connectorId || !item.topicId || item.topicId !== scope.topicId) return false;
  await db
    .select({ id: userConnectors.id })
    .from(userConnectors)
    .where(eq(userConnectors.id, item.connectorId))
    .for('share');
  const connector = await new ConnectorModel(
    db,
    scope.userId,
    scope.workspaceId ?? undefined,
  ).findPublicById(item.connectorId);
  return !!connector?.isEnabled && connector.status !== 'disconnected';
}
