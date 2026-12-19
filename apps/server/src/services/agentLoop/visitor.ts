import { TRPCError } from '@trpc/server';

import type { LobeChatDatabase } from '@/database/type';
import {
  issueLoopGatewayTicket,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';

import { assertStillAuthorized, readTurn } from './transaction';

/**
 * A visitor ticket is deliberately bound to a single run and projection.
 * Check the stored share instance and sender again on every reconnect. The
 * caller never receives the creator's subject, upstream config or tools.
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
  deployment = requireLoopDeployment(),
) {
  const { operationId, shareId, visitorUserId, topicId, agentId } = request;
  const rejected = () => new TRPCError({ code: 'NOT_FOUND', message: 'No matching shared turn' });
  try {
    const turn = await readTurn(db, deployment, operationId);
    const visitor = turn.state.agentShare;
    if (
      !visitor ||
      visitor.shareId !== shareId ||
      visitor.visitorUserId !== visitorUserId ||
      visitor.agentId !== agentId ||
      (topicId && topicId !== turn.row.topicId) ||
      (turn.state.phase === 'committed' && turn.row.updatedAt.getTime() < Date.now() - 300_000)
    )
      throw rejected();
    await assertStillAuthorized(turn);
  } catch {
    throw rejected();
  }
  return {
    engine: 'go-v1' as const,
    gatewayUrl: deployment.LOOP_GATEWAY_URL,
    operationId,
    scope: 'visitor' as const,
    token: await issueLoopGatewayTicket(visitorUserId, deployment, {
      operationId,
      scope: 'visitor',
    }),
  };
}
