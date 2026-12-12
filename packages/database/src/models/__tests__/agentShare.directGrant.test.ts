// @vitest-environment node
import type {
  AgentShareAuthorizationChangeSet,
  AgentShareAuthorizationObserver,
} from '@lobechat/types';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, agentShareGrants, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentShareModel } from '../agentShare';

const serverDB: LobeChatDatabase = await getTestDB();

const ownerId = 'direct-grant-owner';
const strangerId = 'direct-grant-stranger';
const aliceId = 'direct-grant-alice';
const bobId = 'direct-grant-bob';
const agentId = 'direct-grant-agent';

let reported: AgentShareAuthorizationChangeSet[];
const observer: AgentShareAuthorizationObserver = async (changeSet) => {
  reported.push(changeSet);
};

const ownerShares = new AgentShareModel(serverDB, ownerId, undefined, {
  onAuthorizationChange: observer,
});

const grantRow = async (shareId: string, userId: string) => {
  const [row] = await serverDB
    .select()
    .from(agentShareGrants)
    .where(and(eq(agentShareGrants.shareId, shareId), eq(agentShareGrants.userId, userId)));
  return row;
};

describe('AgentShareModel.grantDirect', () => {
  beforeEach(async () => {
    reported = [];
    await serverDB.delete(users);
    await serverDB
      .insert(users)
      .values([
        { id: ownerId },
        { id: strangerId },
        { fullName: 'Alice', id: aliceId },
        { fullName: 'Bob', id: bobId },
      ]);
    await serverDB.insert(agents).values({ id: agentId, userId: ownerId });
  });

  afterEach(async () => {
    await serverDB.delete(users);
  });

  it('inserts direct grants, reports them, and lists them with their source', async () => {
    const share = await ownerShares.create(agentId, 'card');
    reported = [];

    const granted = await ownerShares.grantDirect(agentId, [aliceId, bobId, aliceId]);

    expect(granted.sort()).toEqual([aliceId, bobId]);
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatchObject({ actorUserId: ownerId, agentId, workspaceId: null });
    expect(reported[0].changes).toEqual(
      expect.arrayContaining(
        [aliceId, bobId].map((userId) => ({
          after: { shareId: share.id, source: 'direct', userId },
          before: null,
          kind: 'agent_share.person_grant',
        })),
      ),
    );

    const grants = await ownerShares.listGrants(agentId);
    expect(grants.map((grant) => grant.user.id).sort()).toEqual([aliceId, bobId]);
    for (const grant of grants)
      expect(grant.source).toEqual({ grantedBy: ownerId, type: 'direct' });
  });

  it('leaves a live grant and its source untouched', async () => {
    const share = await ownerShares.create(agentId, 'card');
    const cardSource = { channelId: 'chn_1', messageId: 'msg_1', type: 'card' as const };
    await AgentShareModel.grant(serverDB, {
      issuedAt: new Date(),
      shareId: share.id,
      source: cardSource,
      userId: aliceId,
    });
    reported = [];

    const granted = await ownerShares.grantDirect(agentId, [aliceId, bobId]);

    expect(granted).toEqual([bobId]);
    expect((await grantRow(share.id, aliceId)).source).toEqual(cardSource);
    expect(reported.flatMap((set) => set.changes)).toHaveLength(1);

    // Granting the same people again admits nobody new and reports nothing.
    reported = [];
    await expect(ownerShares.grantDirect(agentId, [aliceId, bobId])).resolves.toEqual([]);
    expect(reported).toEqual([]);
  });

  // Regression: a revoke keeps the row (so older cards cannot restore it), but the owner granting
  // the person again by hand is newer than that revoke and must bring the grant back.
  it('restores a revoked grant as a direct grant', async () => {
    const share = await ownerShares.create(agentId, 'card');
    await ownerShares.grantDirect(agentId, [aliceId]);
    await expect(ownerShares.revokeGrant(agentId, aliceId)).resolves.toBe(true);
    expect(await ownerShares.listGrants(agentId)).toEqual([]);
    expect(
      await AgentShareModel.admitsVisitor(
        serverDB,
        { shareId: share.id, visibility: 'card' },
        aliceId,
      ),
    ).toBe(false);
    reported = [];

    await expect(ownerShares.grantDirect(agentId, [aliceId])).resolves.toEqual([aliceId]);

    const row = await grantRow(share.id, aliceId);
    expect(row.revokedAt).toBeNull();
    expect(row.source).toEqual({ grantedBy: ownerId, type: 'direct' });
    expect(
      await AgentShareModel.admitsVisitor(
        serverDB,
        { shareId: share.id, visibility: 'card' },
        aliceId,
      ),
    ).toBe(true);
    expect(reported.flatMap((set) => set.changes)).toEqual([
      {
        after: { shareId: share.id, source: 'direct', userId: aliceId },
        before: null,
        kind: 'agent_share.person_grant',
      },
    ]);
  });

  it('grants nothing when the Agent has no share or is not the caller’s', async () => {
    await expect(ownerShares.grantDirect(agentId, [aliceId])).resolves.toEqual([]);

    await ownerShares.create(agentId, 'card');
    const strangerShares = new AgentShareModel(serverDB, strangerId);
    await expect(strangerShares.grantDirect(agentId, [aliceId])).resolves.toEqual([]);
    expect(await ownerShares.listGrants(agentId)).toEqual([]);
  });

  it('grants nothing for an empty list', async () => {
    await ownerShares.create(agentId, 'card');
    await expect(ownerShares.grantDirect(agentId, [])).resolves.toEqual([]);
  });
});
