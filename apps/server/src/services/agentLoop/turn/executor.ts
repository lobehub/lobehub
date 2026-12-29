import type { AgentRunLlmExecutor } from '@lobechat/agent-runtime';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

/** The client that runs the models of a turn that only a device of its user reaches. */
export async function executorOfTurn(
  db: LobeChatDatabase,
  turnId: string,
  { userId, workspaceId }: { userId: string; workspaceId?: string },
): Promise<AgentRunLlmExecutor | undefined> {
  const [row] = await db
    .select({
      executor: sql<AgentRunLlmExecutor | null>`${agentOperations.metadata} #> '{loop,followUpSettings,llmExecutor}'`,
    })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.id, turnId),
        eq(agentOperations.userId, userId),
        workspaceId
          ? eq(agentOperations.workspaceId, workspaceId)
          : isNull(agentOperations.workspaceId),
      ),
    );
  return row?.executor ?? undefined;
}
