import type { InternalExecAgentParams } from '../aiAgent/types';
import { webhookRouteGrantKey } from '../inboundWebhook/routeGrant';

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
      ...(params.maxLlmCalls && { maxLlmCalls: params.maxLlmCalls }),
      ...(params.apiKeyId && { apiKeyId: params.apiKeyId }),
      ...(params.oauthClientId && { clientId: params.oauthClientId }),
      ...(appContext?.agentSignal && { agentSignal: appContext.agentSignal }),
      ...(grant && { webhookRouteGrant: { ...grant, operationId } }),
    },
  };
}
