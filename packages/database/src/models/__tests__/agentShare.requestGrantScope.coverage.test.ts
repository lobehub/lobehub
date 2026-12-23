// @vitest-environment node
import type {
  AgentShareAuthorizationChange,
  AgentShareAuthorizationChangeSet,
  AgentShareAuthorizationObserver,
} from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, agentShareGrants, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentShareModel } from '../agentShare';

const serverDB: LobeChatDatabase = await getTestDB();

const ownerId = 'asreqscope-cov-owner';
const visitorId = 'asreqscope-cov-visitor';
const agentId = 'asreqscope-cov-agent';

let reported: AgentShareAuthorizationChangeSet[];
const observer: AgentShareAuthorizationObserver = async (changeSet) => {
  reported.push(changeSet);
};
const personGrantChanges = () =>
  reported
    .flatMap(({ changes }) => changes)
    .filter((change: AgentShareAuthorizationChange) => change.kind === 'agent_share.person_grant');

const cleanup = async () => {
  // agents / agent_shares / agent_share_grants cascade from the owning user.
  await serverDB.delete(users).where(inArray(users.id, [ownerId, visitorId]));
};

const liveGrant = async (shareId: string) => {
  const [row] = await serverDB
    .select()
    .from(agentShareGrants)
    .where(eq(agentShareGrants.shareId, shareId));
  return row;
};

beforeEach(async () => {
  reported = [];
  await cleanup();
  await serverDB.insert(users).values([{ id: ownerId }, { id: visitorId }]);
  await serverDB
    .insert(agents)
    .values({ id: agentId, slug: 'asreqscope-cov-agent', title: 'Scoped agent', userId: ownerId });
});

afterEach(async () => {
  await cleanup();
});

describe('grantByRequest widening a live grant to every channel', () => {
  it('turns a live card grant into an all-channel request grant and reports it', async () => {
    const share = await new AgentShareModel(serverDB, ownerId).create(agentId, 'card');
    await AgentShareModel.grant(serverDB, {
      issuedAt: new Date(),
      shareId: share!.id,
      source: { channelId: 'channel', messageId: 'message', type: 'card' },
      userId: visitorId,
    });

    await expect(
      AgentShareModel.grantByRequest(
        serverDB,
        {
          allChannels: true,
          channelId: 'channel',
          grantId: 'grant-widen-card',
          shareId: share!.id,
          userId: visitorId,
        },
        { actorUserId: ownerId, onAuthorizationChange: observer },
      ),
    ).resolves.toEqual({ widened: true });

    expect(await liveGrant(share!.id)).toMatchObject({
      revokedAt: null,
      source: {
        allChannels: true,
        // The card it took over is kept, so withdrawing the approval gives it back.
        card: { messageId: 'message', type: 'card' },
        grantId: 'grant-widen-card',
        type: 'request',
      },
      userId: visitorId,
    });
    expect(personGrantChanges()).toMatchObject([
      {
        after: { shareId: share!.id, source: 'request', userId: visitorId },
        before: { shareId: share!.id, source: 'card', userId: visitorId },
      },
    ]);
  });

  it('widens a single-channel request grant without reporting a source change', async () => {
    const share = await new AgentShareModel(serverDB, ownerId).create(agentId, 'card');
    const approval = { channelId: 'channel', shareId: share!.id, userId: visitorId };
    await AgentShareModel.grantByRequest(
      serverDB,
      { ...approval, grantId: 'grant-one-channel' },
      { actorUserId: ownerId },
    );

    await expect(
      AgentShareModel.grantByRequest(
        serverDB,
        { ...approval, allChannels: true, grantId: 'grant-all-channels' },
        { actorUserId: ownerId, onAuthorizationChange: observer },
      ),
    ).resolves.toEqual({ widened: true });

    expect(await liveGrant(share!.id)).toMatchObject({
      revokedAt: null,
      source: { allChannels: true, grantId: 'grant-all-channels', type: 'request' },
    });
    // Still a request grant: the person reaches nothing new outside the address book.
    expect(personGrantChanges()).toEqual([]);
  });

  it('reports no widening when the live grant already covers every channel', async () => {
    const share = await new AgentShareModel(serverDB, ownerId).create(agentId, 'card');
    const approval = {
      allChannels: true,
      channelId: 'channel',
      shareId: share!.id,
      userId: visitorId,
    };
    await AgentShareModel.grantByRequest(
      serverDB,
      { ...approval, grantId: 'grant-all-first' },
      { actorUserId: ownerId },
    );

    await expect(
      AgentShareModel.grantByRequest(
        serverDB,
        { ...approval, grantId: 'grant-all-second' },
        { actorUserId: ownerId },
      ),
    ).resolves.toEqual({ widened: false });

    expect(await liveGrant(share!.id)).toMatchObject({
      revokedAt: null,
      source: { allChannels: true, type: 'request' },
    });
  });
});

describe('revokeRequestGrant outside the caller scope', () => {
  it('returns false and leaves the grant live when the caller cannot lock the agent', async () => {
    const share = await new AgentShareModel(serverDB, ownerId).create(agentId, 'card');
    await AgentShareModel.grantByRequest(
      serverDB,
      { channelId: 'channel', grantId: 'grant-foreign', shareId: share!.id, userId: visitorId },
      { actorUserId: ownerId },
    );

    // The visitor does not own the agent, so the scoped agent lock finds no row.
    await expect(
      new AgentShareModel(serverDB, visitorId).revokeRequestGrant(
        agentId,
        visitorId,
        'grant-foreign',
      ),
    ).resolves.toBe(false);

    expect(await liveGrant(share!.id)).toMatchObject({
      revokedAt: null,
      source: { grantId: 'grant-foreign', type: 'request' },
    });
  });

  it('returns false for an agent that is in the recycle bin', async () => {
    const ownerShares = new AgentShareModel(serverDB, ownerId);
    const share = await ownerShares.create(agentId, 'card');
    await AgentShareModel.grantByRequest(
      serverDB,
      { channelId: 'channel', grantId: 'grant-trashed', shareId: share!.id, userId: visitorId },
      { actorUserId: ownerId },
    );
    await serverDB
      .update(agents)
      .set({ deletedAt: new Date(), isDeleted: true })
      .where(eq(agents.id, agentId));

    await expect(ownerShares.revokeRequestGrant(agentId, visitorId, 'grant-trashed')).resolves.toBe(
      false,
    );

    expect((await liveGrant(share!.id))?.revokedAt).toBeNull();
  });
});
