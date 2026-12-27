import { agentInboxScope } from '@lobechat/const/apiKeyScope';
import type { LobeChatDatabase } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';

import { ApiKeyModel } from '@/database/models/apiKey';
import { agents } from '@/database/schemas';

import { isInboxAgent } from './entry';

/** Default and longest lifetime of an inbox key, in days. */
export const AGENT_INBOX_KEY_DEFAULT_DAYS = 30;
export const AGENT_INBOX_KEY_MAX_DAYS = 365;

/**
 * Mint an inbox key for a hosted External Agent the caller owns. The key holds only the agent's
 * inbox scope, expires, and is listed and revoked with the caller's other API keys.
 */
export const createAgentInboxKey = async (
  db: LobeChatDatabase,
  params: { agentId: string; expiresInDays?: number; userId: string; workspaceId?: string },
) => {
  const { agentId, userId, workspaceId } = params;
  const [row] = await db
    .select({
      agencyConfig: agents.agencyConfig,
      title: agents.title,
      userId: agents.userId,
      workspaceId: agents.workspaceId,
    })
    .from(agents)
    .where(eq(agents.id, agentId))
    .limit(1);
  if (!row || row.userId !== userId || (row.workspaceId ?? undefined) !== workspaceId) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Agent not found' });
  }
  if (!isInboxAgent(row)) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'Only a hosted External Agent has an inbox',
    });
  }

  const days = Math.min(
    Math.max(params.expiresInDays ?? AGENT_INBOX_KEY_DEFAULT_DAYS, 1),
    AGENT_INBOX_KEY_MAX_DAYS,
  );
  const created = await new ApiKeyModel(db, userId, workspaceId).createWithPlaintext({
    expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000),
    name: `${row.title || 'Agent'} inbox`,
    scopes: [agentInboxScope(agentId)],
  });

  return { expiresAt: created.expiresAt, id: created.id, key: created.key, name: created.name };
};
