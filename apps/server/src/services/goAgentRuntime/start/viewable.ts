import type { AgentState } from '@lobechat/agent-runtime';
import { contextReplayMessageIds } from '@lobechat/context-engine';
import { TRPCError } from '@trpc/server';

import { assertCanViewMessageTargets } from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import type { ExecAgentTurnDeps } from '@/server/services/aiAgent/pipeline/execTurn';

/**
 * Whether the user may see the agents and groups behind every message of the conversation. A request
 * that uses the snapshot of an answer needs that for this answer. Only the Go engine knows which
 * have one, and it does not check. So with a single message that fails, this server builds the
 * first request and decides as it always did.
 */
export async function mayViewAnswers(
  { db, userId, workspaceId }: Pick<ExecAgentTurnDeps, 'db' | 'userId' | 'workspaceId'>,
  { messages }: Pick<AgentState, 'messages'>,
): Promise<boolean> {
  try {
    await assertCanViewMessageTargets(
      { db, userId, workspaceId },
      contextReplayMessageIds(messages),
    );
    return true;
  } catch (error) {
    if (error instanceof TRPCError) return false;
    throw error;
  }
}
