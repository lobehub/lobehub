import type { LobeChatDatabase } from '@/database/type';
import { requireGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { issueGatewayTicket } from '@/server/modules/GoAgentRuntime/tickets';

import { isEnded } from './host/operation';
import { findTurn, turnNotFound, visitorOf } from './turn/access';

/** How long a visitor may still read the end of a turn. */
const readableAfterMs = 5 * 60_000;

/**
 * A ticket for one turn and what a visitor may see of it. The caller has
 * checked that the share is still open. The visitor never learns who its
 * creator is, nor its tools and upstream.
 */
export async function issueVisitorTicket(
  db: LobeChatDatabase,
  request: {
    agentId: string;
    operationId: string;
    shareId: string;
    topicId?: string;
    visitorUserId: string;
  },
  deployment = requireGoAgentRuntimeDeployment(),
) {
  const { operationId, shareId, visitorUserId, topicId, agentId } = request;
  const operation = await findTurn(db, operationId);
  const visitor = visitorOf(operation);
  if (
    visitor?.shareId !== shareId ||
    visitor.visitorUserId !== visitorUserId ||
    operation.agentId !== agentId ||
    (topicId && topicId !== operation.topicId) ||
    (isEnded(operation) && operation.updatedAt.getTime() < Date.now() - readableAfterMs)
  )
    throw turnNotFound();
  return {
    engine: 'go-v1' as const,
    gatewayUrl: deployment.AGENT_RUNTIME_GATEWAY_URL,
    operationId,
    scope: 'visitor' as const,
    token: await issueGatewayTicket(visitorUserId, { operationId, scope: 'visitor' }),
  };
}
