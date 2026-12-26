import { WebhookDeliveryApiName, WebhookDeliveryIdentifier } from '@lobechat/builtin-tool-webhook';
import { ToolNameResolver } from '@lobechat/context-engine';
import { RequestTrigger } from '@lobechat/types';

import type { OperationToolSet } from '../agentRuntime/types';
import { WEBHOOK_ROUTE_TOOL_UNAVAILABLE, type WebhookRouteGrant } from './routeGrant';

/**
 * A wake that must report through its routes only starts when the assembled
 * operation can really call the delivery tool, as the operation's own owner.
 */
export const assertRouteDelivery = (
  grant: WebhookRouteGrant,
  run: {
    agentId?: string | null;
    shared: boolean;
    toolSet: OperationToolSet;
    trigger?: string | null;
    userId?: string;
    workspaceId?: string | null;
  },
) => {
  const { toolSet } = run;
  if (
    run.trigger !== RequestTrigger.Webhook ||
    run.shared ||
    grant.agentId !== run.agentId ||
    grant.userId !== run.userId ||
    grant.workspaceId !== (run.workspaceId ?? null)
  )
    throw new Error('Webhook route grant does not match this operation');

  // Check the assembled operation, not the plugin IDs requested before model,
  // mode, opt-out, and tool-discovery rules ran. A discoverable manifest alone is not callable.
  const id = WebhookDeliveryIdentifier;
  const api = WebhookDeliveryApiName.deliverToRoute;
  const name = new ToolNameResolver().generate(id, api);
  if (
    !toolSet.enabledToolIds?.includes(id) ||
    !toolSet.manifestMap[id]?.api.some((entry) => entry.name === api) ||
    !toolSet.tools?.some((tool) => tool.function?.name === name) ||
    (toolSet.sourceMap?.[id] ?? 'builtin') !== 'builtin' ||
    toolSet.executorMap?.[id] === 'client'
  )
    throw new Error(WEBHOOK_ROUTE_TOOL_UNAVAILABLE);
};
