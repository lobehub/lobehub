import { eq } from 'drizzle-orm';

import type * as shareRuntime from '@/business/server/agent-share/runtime';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { agentShares } from '@/database/schemas';

const visitors = { includeShareVisitor: true };

/**
 * Stand-in for the `@/business/server/agent-share/runtime` slot: every share admits its visitor and
 * grants what its row says. The real rules are tested by the deployment that owns them.
 */
export const shareRuntimeSlot = (): typeof shareRuntime => ({
  isShareRunStillAuthorized: async () => true,
  readLiveShareGate: async ({ visitorUserId, ...visitor }, { db }) => {
    const [share] = await db
      .select({ shareConfig: agentShares.shareConfig })
      .from(agentShares)
      .where(eq(agentShares.id, visitor.shareId));
    if (!share) throw new Error('The share is gone');
    const shareConfig = share.shareConfig ?? {};
    return { ...visitor, canUseDevice: false, shareConfig, visitorUserId };
  },
  reserveShareVisitorTopic: ({ db, ownerId, workspaceId }, params, id) =>
    new TopicModel(db, ownerId, workspaceId, undefined, visitors).create(params, id),
  reserveShareVisitorTurn: ({ db, ownerId, workspaceId }, params, id) =>
    new MessageModel(db, ownerId, workspaceId, undefined, visitors).create(params, id),
  resolveShareAutoAgentGrants: async (gate) => gate,
  restoreShareGate: async () => {
    throw new Error('Only the previous engine restores a share this way');
  },
});
