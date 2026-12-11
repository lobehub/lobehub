import type {
  AgentShareAuthorizationObserver,
  AgentShareGrantSource,
  AgentSharePersonGrantAuthorizationSnapshot,
} from '@lobechat/types';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';

import { agents, agentShareGrants, agentShares } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { takeOverGrantSource } from './requestGrantSource';

type PersonGrantChange = {
  after: AgentSharePersonGrantAuthorizationSnapshot | null;
  before: AgentSharePersonGrantAuthorizationSnapshot | null;
};

/** Report people admitted to (`after`) or removed from (`before`) a share, in one change set. */
export const reportPersonGrants = async (
  tx: LobeChatDatabase,
  observer: AgentShareAuthorizationObserver | undefined,
  params: { actorUserId: string; changes: PersonGrantChange[]; shareId: string },
) => {
  if (!observer || params.changes.length === 0) return;
  const [share] = await tx
    .select({ agentId: agentShares.agentId, workspaceId: agents.workspaceId })
    .from(agentShares)
    .innerJoin(agents, eq(agents.id, agentShares.agentId))
    .where(eq(agentShares.id, params.shareId))
    .limit(1);
  if (!share) return;

  await observer({
    actorUserId: params.actorUserId,
    agentId: share.agentId,
    changes: params.changes.map((change) => ({ ...change, kind: 'agent_share.person_grant' })),
    workspaceId: share.workspaceId,
  });
};

/** Report one person admitted to (`after`) or removed from (`before`) a share. */
export const reportPersonGrant = (
  tx: LobeChatDatabase,
  observer: AgentShareAuthorizationObserver | undefined,
  params: { actorUserId: string; shareId: string } & PersonGrantChange,
) =>
  reportPersonGrants(tx, observer, {
    actorUserId: params.actorUserId,
    changes: [{ after: params.after, before: params.before }],
    shareId: params.shareId,
  });

/**
 * Admit a person because the share's owner approved their request to use the Agent
 * (`channel_agent_grants`). The owner's decision is newer than any earlier withdrawal, so it
 * restores a revoked grant, and it takes over the source of a live one: a request grant is also
 * what lets `resolveShareVisitorDeviceAccess` admit the person to the device without being
 * in the owner's address book. Idempotent.
 *
 * `allChannels` records an approval for every Channel (`AgentShareGrantSource`). An approval for
 * one Channel never narrows a live one for every Channel: the person is already admitted
 * everywhere, and revoking that broader request is what takes it back.
 *
 * Admitting someone not already admitted, or turning their card grant into a request grant, is
 * an `agent_share.person_grant` change by `options.actorUserId`, reported to
 * `options.onAuthorizationChange` in the same transaction.
 *
 * Returns `widened`: whether this call made the person's grant one for every Channel where it
 * was not, so the caller can record that even when the request's own status did not change.
 */
export const grantByRequest = async (
  db: LobeChatDatabase,
  params: {
    allChannels?: boolean;
    channelId: string;
    grantId: string;
    shareId: string;
    userId: string;
  },
  options: { actorUserId: string; onAuthorizationChange?: AgentShareAuthorizationObserver },
): Promise<{ widened: boolean }> => {
  const source: Extract<AgentShareGrantSource, { type: 'request' }> = {
    ...(params.allChannels ? { allChannels: true as const } : {}),
    channelId: params.channelId,
    grantId: params.grantId,
    type: 'request',
  };
  const person = and(
    eq(agentShareGrants.shareId, params.shareId),
    eq(agentShareGrants.userId, params.userId),
  );
  return db.transaction(async (transaction) => {
    const tx = transaction as LobeChatDatabase;
    // Returns a row only when this statement admitted the person (inserted or restored a
    // revoked grant). A concurrent approval waits on the same row and then finds it live, so
    // a double click or a retried request reports one admission, not two. A read before the
    // write could not tell: `FOR UPDATE` locks nothing while the grant does not exist yet.
    const [admitted] = await tx
      .insert(agentShareGrants)
      .values({ shareId: params.shareId, source, userId: params.userId })
      .onConflictDoUpdate({
        set: { revokedAt: null, source },
        setWhere: isNotNull(agentShareGrants.revokedAt),
        target: [agentShareGrants.shareId, agentShareGrants.userId],
      })
      .returning({ id: agentShareGrants.id });

    const after = { shareId: params.shareId, source: source.type, userId: params.userId };
    if (admitted) {
      await reportPersonGrant(tx, options.onAuthorizationChange, {
        actorUserId: options.actorUserId,
        after,
        before: null,
        shareId: params.shareId,
      });
      return { widened: !!source.allChannels };
    }

    // Already admitted, and the upsert keeps the conflicting row locked, so no revoke slips in
    // between: the approval takes over the live grant's source. Turning a card grant into a
    // request grant is reported as well, since a request grant also admits the person to the
    // device outside the address book.
    const [live] = await tx
      .select({ source: agentShareGrants.source })
      .from(agentShareGrants)
      .where(and(person, isNull(agentShareGrants.revokedAt)))
      .limit(1);
    const wasAllChannels = live?.source.type === 'request' && !!live.source.allChannels;
    if (!source.allChannels && wasAllChannels) return { widened: false };
    await tx
      .update(agentShareGrants)
      .set({ source: takeOverGrantSource(source, live?.source) })
      .where(and(person, isNull(agentShareGrants.revokedAt)));
    const widened = !!source.allChannels && !wasAllChannels;
    if (!live || live.source.type === source.type) return { widened };
    await reportPersonGrant(tx, options.onAuthorizationChange, {
      actorUserId: options.actorUserId,
      after,
      before: { ...after, source: live.source.type },
      shareId: params.shareId,
    });
    return { widened };
  });
};

/**
 * Admit people the share's owner picked directly (`direct` source), inside the caller's
 * transaction, which must hold the Agent row lock. The owner's pick is newer than any earlier
 * withdrawal, so it restores a revoked grant; a live grant keeps its source (card, request or an
 * earlier pick) untouched. Each person admitted is an `agent_share.person_grant` change by
 * `actorUserId`, reported together to `observer`. Returns the people this call admitted.
 */
export const grantDirect = async (
  tx: LobeChatDatabase,
  observer: AgentShareAuthorizationObserver | undefined,
  params: { actorUserId: string; shareId: string; userIds: string[] },
): Promise<string[]> => {
  const userIds = [...new Set(params.userIds)];
  if (userIds.length === 0) return [];
  const source: AgentShareGrantSource = { grantedBy: params.actorUserId, type: 'direct' };

  // Returns only the rows this statement admitted: inserted, or restored from revoked. A live
  // grant conflicts without matching `setWhere`, so it is neither rewritten nor returned.
  const admitted = await tx
    .insert(agentShareGrants)
    .values(userIds.map((userId) => ({ shareId: params.shareId, source, userId })))
    .onConflictDoUpdate({
      set: { createdAt: sql`now()`, revokedAt: null, source },
      setWhere: isNotNull(agentShareGrants.revokedAt),
      target: [agentShareGrants.shareId, agentShareGrants.userId],
    })
    .returning({ userId: agentShareGrants.userId });

  const granted = admitted.map((row) => row.userId);
  await reportPersonGrants(tx, observer, {
    actorUserId: params.actorUserId,
    changes: granted.map((userId) => ({
      after: { shareId: params.shareId, source: source.type, userId },
      before: null,
    })),
    shareId: params.shareId,
  });
  return granted;
};
