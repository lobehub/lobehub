// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { and, eq, isNotNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChannelExecutionRepository, ChannelRepository } from '@/database/repositories/channel';
import {
  createChannelFixture,
  jobsOf,
  lease,
} from '@/database/repositories/channel/__tests__/testUtils';
import {
  agentOperations,
  agents,
  agentShares,
  channelAgentGrants,
  channelJobs,
  channelMessages,
  channels,
  workspaceMembers,
} from '@/database/schemas';

import { ChannelPostService } from './ChannelPostService';

/**
 * An Agent asked by its owner to tell someone something posts in that person's direct
 * conversation with it, opened for them, and their reply there runs as their own request. Real:
 * the Channel repositories on PGlite. Faked: the gateway nudge and the feature gate.
 */

vi.mock('./queue', () => ({ registerLocalChannelAdvance: vi.fn(), wakeChannel: vi.fn() }));
vi.mock('./notify', () => ({ notifyChannel: vi.fn() }));
vi.mock('./featureGate', () => ({ assertChannelEnabled: vi.fn() }));

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-agent-post-person');
const execution = new ChannelExecutionRepository(db);
beforeEach(async () => {
  await fixture.setup();
  await db.insert(workspaceMembers).values([
    { workspaceId: fixture.workspaceId, userId: fixture.ownerId },
    { workspaceId: fixture.workspaceId, userId: fixture.memberId },
  ]);
});
afterEach(fixture.cleanup);

/** Claims the job a message woke and marks its run live; returns the claimed job. */
const claimRun = async (channelId: string, messageId: string) => {
  const [job] = await jobsOf(db, messageId);
  const claim = (await execution.claim(channelId, job.id, lease))!;
  await db
    .update(agentOperations)
    .set({ status: 'running' })
    .where(eq(agentOperations.id, claim.job.operationId!));
  return claim.job;
};

/**
 * The owner (Olivia) asks the Researcher in her direct conversation with it; it is a workspace
 * Agent, which every member can use. Mia, a fellow member, shares no Channel with it.
 */
const setup = async () => {
  const asOwner = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
  const [researcher] = await db
    .insert(agents)
    .values({
      model: 'gpt-4o-mini',
      provider: 'openai',
      title: 'Researcher',
      userId: fixture.ownerId,
      workspaceId: fixture.workspaceId,
    })
    .returning();
  const { channel: ownerDm } = await asOwner.create({
    agentConfig: {},
    agentId: researcher.id,
    title: 'Researcher',
  });
  const request = await asOwner.send(ownerDm.id, {
    content: 'Tell Mia the findings',
    requestKey: 'owner-request',
    routing: 'fallback',
  });
  const job = await claimRun(ownerDm.id, request.id);
  return {
    agentId: researcher.id,
    ownerDm,
    service: new ChannelPostService(db, fixture.ownerId, job.operationId!, fixture.workspaceId),
  };
};

const directOf = (userId: string, agentId: string) =>
  new ChannelRepository(db, userId, fixture.workspaceId).findDirectAccess(agentId);

const stored = async (messageId: string) =>
  (await db.select().from(channelMessages).where(eq(channelMessages.id, messageId)))[0];

describe('ChannelPostService.postMessage to a person', () => {
  it('opens their direct conversation with the Agent and names who asked', async () => {
    const { agentId, service } = await setup();

    const posted = await service.postMessage(
      { content: 'Olivia asked me to share the findings.', userId: fixture.memberId },
      'call-1',
    );
    const dm = await directOf(fixture.memberId, agentId);
    expect(dm).toBeDefined();
    expect(dm!.channel).toMatchObject({ agentId, userId: fixture.memberId });
    expect(posted).toMatchObject({ channelId: dm!.channel.id, person: 'mia', threadId: null });
    // Only Mia opens her conversation; the owner gets no link to it.
    expect(posted.url).toBeUndefined();
    expect(await stored(posted.messageId)).toMatchObject({
      agentId,
      content: 'Olivia asked me to share the findings.',
      metadata: expect.objectContaining({
        postedFor: { name: 'Olivia Owner', userId: fixture.ownerId },
        source: 'agent-post',
      }),
      userId: null,
    });
    // It wakes no one, and the owner is not added to Mia's conversation.
    expect(
      await db.select().from(channelJobs).where(eq(channelJobs.messageId, posted.messageId)),
    ).toEqual([]);
    expect(await new ChannelRepository(db, fixture.ownerId).findAccess(dm!.channel.id)).toBe(
      undefined,
    );

    // A second post reuses the conversation.
    const again = await service.postMessage(
      { content: 'One more thing.', userId: fixture.memberId },
      'call-2',
    );
    expect(again.channelId).toBe(dm!.channel.id);
  });

  it('runs their reply as their own request, with the post marked for the owner', async () => {
    const { agentId, service } = await setup();
    const posted = await service.postMessage(
      { content: 'Findings attached.', userId: fixture.memberId },
      'call-1',
    );

    const reply = await new ChannelRepository(db, fixture.memberId, fixture.workspaceId).send(
      posted.channelId,
      {
        content: 'Thanks, please tell Olivia I agree',
        requestKey: 'mia-reply',
        routing: 'fallback',
      },
    );
    const job = await claimRun(posted.channelId, reply.id);
    const [operation] = await db
      .select({ userId: agentOperations.userId })
      .from(agentOperations)
      .where(eq(agentOperations.id, job.operationId!));
    // Mia's own run of a workspace Agent: no share, executed as her.
    expect(operation.userId).toBe(fixture.memberId);
    expect(job.executionConfig?.share).toBeUndefined();

    const { messages } = await execution.recentContext(posted.channelId, job.id);
    expect(messages.find(({ id }) => id === posted.messageId)).toMatchObject({
      author: { id: agentId, type: 'agent' },
      postedFor: { name: 'Olivia Owner', userId: fixture.ownerId },
    });

    // Passing her answer back reaches the owner's own conversation with the Agent, naming Mia.
    const back = await new ChannelPostService(
      db,
      fixture.memberId,
      job.operationId!,
      fixture.workspaceId,
    ).postMessage({ content: 'Mia agrees.', userId: fixture.ownerId }, 'call-back');
    expect((await directOf(fixture.ownerId, agentId))!.channel.id).toBe(back.channelId);
    expect((await stored(back.messageId)).metadata).toMatchObject({
      postedFor: { name: 'mia', userId: fixture.memberId },
    });
  });

  it('refuses posting to the requester where it is answering them', async () => {
    const { agentId, ownerDm, service } = await setup();
    // The run answers in the owner's conversation, so a post to her lands there: refused.
    await expect(
      service.postMessage({ content: 'Hi', userId: fixture.ownerId }, 'call-self'),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect((await directOf(fixture.ownerId, agentId))!.channel.id).toBe(ownerDm.id);
  });

  it('reaches someone who cannot use the private Agent, holding their reply for the owner', async () => {
    const { agentId, service } = await setup();
    await db.update(agents).set({ visibility: 'private' }).where(eq(agents.id, agentId));

    const posted = await service.postMessage(
      { content: 'Olivia asked me to say hi.', userId: fixture.memberId },
      'call-1',
    );
    expect(posted.awaitingApproval).toBe(true);
    const dm = await directOf(fixture.memberId, agentId);
    expect(dm!.channel).toMatchObject({ agentId, id: posted.channelId, userId: fixture.memberId });

    // Mia's reply does not run on the owner's Agent: it waits for her approval.
    const reply = await new ChannelRepository(db, fixture.memberId, fixture.workspaceId).send(
      posted.channelId,
      { content: 'Hi back', requestKey: 'mia-reply', routing: 'fallback' },
    );
    const [job] = await jobsOf(db, reply.id);
    expect(await execution.claim(posted.channelId, job.id, lease)).toBeNull();
    const [blocked] = await db.select().from(channelJobs).where(eq(channelJobs.id, job.id));
    expect(blocked).toMatchObject({ blockedCode: 'access_request_pending', operationId: null });
    const [grant] = await db
      .select()
      .from(channelAgentGrants)
      .where(eq(channelAgentGrants.channelId, posted.channelId));
    expect(grant).toMatchObject({ ownerId: fixture.ownerId, status: 'pending' });
  });

  it('refuses an Agent the person cannot use when its owner did not ask, opening nothing', async () => {
    const { agentId } = await setup();
    await db.update(agents).set({ visibility: 'private' }).where(eq(agents.id, agentId));

    // Without the owner, opening Mia's conversation with the private Agent stays refused.
    await expect(
      new ChannelRepository(db, fixture.memberId, fixture.workspaceId).create({
        agentConfig: {},
        agentId,
        openedByOwnerId: fixture.memberId,
        title: 'Researcher',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await directOf(fixture.memberId, agentId)).toBeUndefined();
  });

  it('reaches a private Agent’s person through its live share', async () => {
    const { agentId, service } = await setup();
    await db.update(agents).set({ visibility: 'private' }).where(eq(agents.id, agentId));
    await db.insert(agentShares).values({ agentId, shareConfig: {}, visibility: 'link' });

    const posted = await service.postMessage({ content: 'Hi', userId: fixture.memberId }, 'call-1');
    expect((await directOf(fixture.memberId, agentId))!.channel.id).toBe(posted.channelId);
  });

  it('refuses someone the requester cannot message one-on-one', async () => {
    const { agentId, service } = await setup();
    await db
      .delete(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, fixture.workspaceId),
          eq(workspaceMembers.userId, fixture.memberId),
        ),
      );

    await expect(
      service.postMessage({ content: 'Hi', userId: fixture.memberId }, 'call-1'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await directOf(fixture.memberId, agentId)).toBeUndefined();
  });

  it('refuses a conversation the person moved to the trash', async () => {
    const { agentId, service } = await setup();
    const first = await service.postMessage({ content: 'Hi', userId: fixture.memberId }, 'c1');
    await db.update(channels).set({ isDeleted: true }).where(eq(channels.id, first.channelId));

    await expect(
      service.postMessage({ content: 'Hi again', userId: fixture.memberId }, 'c2'),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(
      await db
        .select({ id: channels.id })
        .from(channels)
        .where(and(eq(channels.agentId, agentId), isNotNull(channels.userId))),
    ).toHaveLength(2);
  });

  it('takes a person or a Channel, not both, and checks the message first', async () => {
    const { agentId, ownerDm, service } = await setup();

    await expect(
      service.postMessage({ channelId: ownerDm.id, content: 'Hi', userId: fixture.memberId }, 'c1'),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      service.postMessage({ content: ' ', userId: fixture.memberId }, 'c2'),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await directOf(fixture.memberId, agentId)).toBeUndefined();
  });
});
