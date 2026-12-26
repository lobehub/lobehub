import {
  AGENT_EMAIL_OUTBOUND_AUDIT,
  createAgentEmailOutboundAudit,
} from '@lobechat/builtin-tool-agent-email';
import { DASHBOARD_DRY_RUN_AUDIT } from '@lobechat/builtin-tool-dashboard';
import { dynamicInterventionAudits } from '@lobechat/builtin-tools/dynamicInterventionAudits';
import { RequestTrigger } from '@lobechat/types';
import debug from 'debug';

import { AgentInboxModel } from '@/database/models/agentInbox';
import type { LobeChatDatabase } from '@/database/type';
import { createWidgetDryRunAudit } from '@/server/services/widget/dryRunAudit';

const log = debug('lobe-server:agent-runtime-service');
interface AuditScope {
  db: LobeChatDatabase;
  topicId?: string | null;
  trigger?: string;
  userId: string;
  workspaceId?: string | null;
}

/**
 * Whether a run may be acting on mail from outside: an inbound message started it, or it runs in
 * a topic that holds one. The second covers every later turn there — a background sub-agent's
 * continuation, the owner chatting on — whatever trigger it carries. Fails closed: a lookup that
 * errors holds the send.
 */
export const holdsMailFromOutside = async (
  origin: Pick<AuditScope, 'db' | 'topicId' | 'trigger'>,
): Promise<boolean> => {
  if (origin.trigger === RequestTrigger.Inbox) return true;
  if (!origin.topicId) return false;

  try {
    return await AgentInboxModel.isInboxTopic(origin.db, origin.topicId);
  } catch (error) {
    log('inbox topic lookup failed for %s; holding the send: %O', origin.topicId, error);
    return true;
  }
};

export const serverInterventionAudits = (scope: AuditScope) => ({
  ...dynamicInterventionAudits,
  [AGENT_EMAIL_OUTBOUND_AUDIT]: createAgentEmailOutboundAudit({
    holdEverySend: () => holdsMailFromOutside(scope),
  }),
  [DASHBOARD_DRY_RUN_AUDIT]: createWidgetDryRunAudit(
    scope.db,
    scope.userId,
    scope.workspaceId ?? undefined,
  ),
});
