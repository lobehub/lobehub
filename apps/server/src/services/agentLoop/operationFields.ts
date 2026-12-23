import { WebhookDeliveryApiName, WebhookDeliveryIdentifier } from '@lobechat/builtin-tool-webhook';
import { RequestTrigger } from '@lobechat/types';

import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';

import type { InternalExecAgentParams } from '../aiAgent/types';
import { WEBHOOK_ROUTE_TOOL_UNAVAILABLE, webhookRouteGrantKey } from '../inboundWebhook/routeGrant';

/** The business fields of a request that readers of `agent_operations` look up. */
export function requestFields(
  params: InternalExecAgentParams,
  operationId: string,
  topicEditingGroupId?: string,
) {
  const { appContext } = params;
  const grant = params[webhookRouteGrantKey];
  return {
    appContext: {
      defaultTaskAssigneeAgentId: appContext?.defaultTaskAssigneeAgentId,
      documentId: appContext?.documentId,
      editingAgentId: appContext?.scope === 'agent_builder' ? appContext.editingAgentId : undefined,
      // A builder topic continued from another surface arrives without its group.
      editingGroupId:
        (appContext?.scope === 'group_agent_builder' ? appContext.editingGroupId : undefined) ||
        topicEditingGroupId,
      groupId: appContext?.groupId,
      scope: appContext?.scope,
      sessionId: appContext?.sessionId,
    },
    maxSteps: params.maxSteps,
    metadata: {
      ...(params.apiKeyId && { apiKeyId: params.apiKeyId }),
      ...(params.oauthClientId && { clientId: params.oauthClientId }),
      ...(appContext?.agentSignal && { agentSignal: appContext.agentSignal }),
      ...(grant && { webhookRouteGrant: { ...grant, operationId } }),
    },
  };
}

/** A wake that must report through its routes only starts when the assembled
 * turn can really call the delivery tool, as the operation's own owner. */
export function assertRouteDelivery(
  params: InternalExecAgentParams,
  owner: { agentId: string; userId: string; workspaceId?: string },
  plan: Pick<Plan, 'tools'>,
) {
  const grant = params[webhookRouteGrantKey];
  if (!grant) return;
  if (
    params.trigger !== RequestTrigger.Webhook ||
    params.shareGate ||
    grant.agentId !== owner.agentId ||
    grant.userId !== owner.userId ||
    grant.workspaceId !== (owner.workspaceId ?? null)
  )
    throw new Error('Webhook route grant does not match this operation');
  if (
    !plan.tools.some(
      (tool) =>
        tool.namespace === WebhookDeliveryIdentifier &&
        tool.apiName === WebhookDeliveryApiName.deliverToRoute &&
        tool.executor === 'adapter' &&
        tool.scopes[0] === 'builtin',
    )
  )
    throw new Error(WEBHOOK_ROUTE_TOOL_UNAVAILABLE);
}
