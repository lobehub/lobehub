// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentOperations, agents, channels, messages, workspaceMembers } from '../../../schemas';
import { ChannelExecutionRepository, ChannelHistoryRepository, ChannelRepository } from '..';
import { createChannelFixture, jobsOf, lease, nativeConfig } from './testUtils';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-history-pair');
const execution = new ChannelExecutionRepository(db);
beforeEach(async () => {
  await fixture.setup();
  await db.insert(workspaceMembers).values(
    [fixture.ownerId, fixture.memberId].map((userId) => ({
      userId,
      workspaceId: fixture.workspaceId,
    })),
  );
});
afterEach(fixture.cleanup);

/**
 * A team where the owner asks their Agent `Asker`, which asked their other Agent `Answerer` in the
 * conversation between the two; `run` claims a request to Asker in the team.
 */
const setup = async () => {
  const team = await fixture.createTeamChannel();
  const askerMember = await fixture.addAgent(team.channel.id, 'Asker');
  const [answerer] = await db
    .insert(agents)
    .values({
      model: nativeConfig.model,
      name: 'Answerer',
      provider: nativeConfig.provider,
      userId: fixture.ownerId,
      workspaceId: fixture.workspaceId,
    })
    .returning();
  const asOwner = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
  const pair = await asOwner.openAgentPair({
    agents: [
      { agentId: askerMember.agentId!, config: {}, name: 'Asker' },
      { agentId: answerer.id, config: {}, name: 'Answerer' },
    ],
    title: 'Asker · Answerer',
  });
  const memberOf = (agentId: string) => pair.agents.find((agent) => agent.agentId === agentId)!;
  const question = await asOwner.send(pair.channel.id, {
    authorAgentMemberId: memberOf(askerMember.agentId!).id,
    content: '@Answerer send me the three drafts',
    mentions: [memberOf(answerer.id).id],
    metadata: { exchange: { hops: 1, origin: { channelId: team.channel.id, threadId: null } } },
    requestKey: 'ask:drafts',
    routing: 'fallback',
  });
  const [answerJob] = await jobsOf(db, question.id);
  const answerClaim = (await execution.claim(pair.channel.id, answerJob.id, lease))!;
  await execution.accepted(pair.channel.id, answerJob.id);
  await execution.saveDraft(pair.channel.id, answerJob.id, 'Drafts: A, B, C');
  const answerId = await execution.publish(pair.channel.id, answerJob.id);
  await execution.releaseWriter(pair.channel.id, answerJob.id);
  await db.insert(messages).values({
    content: 'PRIVATE transcript',
    role: 'assistant',
    topicId: answerClaim.topic.id,
    userId: fixture.ownerId,
  });

  let key = 0;
  const run = async (repository = team.asOwner) => {
    const request = await repository.send(team.channel.id, {
      content: '@Asker where are the drafts?',
      mentions: [askerMember.id],
      requestKey: `run-${++key}`,
      routing: 'decision',
    });
    const [job] = await jobsOf(db, request.id);
    const claim = (await execution.claim(team.channel.id, job.id, lease))!;
    await db
      .update(agentOperations)
      .set({ status: 'running' })
      .where(eq(agentOperations.id, claim.job.operationId!));
    return claim.job.operationId!;
  };
  return { answerId, pair, question, run, team };
};

describe('Channel history of a conversation between Agents', () => {
  it("reads the run's Agent's exchange live, without internal transcripts", async () => {
    const { answerId, pair, question, run } = await setup();
    const operationId = await run();
    const history = new ChannelHistoryRepository(db, fixture.ownerId, fixture.workspaceId);

    const page = await history.readMessages(operationId, { channelId: pair.channel.id });
    expect(page.messages.map((message) => message.id)).toEqual([question.id, answerId]);
    expect(page.messages[1]).toMatchObject({
      author: { name: 'Answerer', type: 'agent' },
      content: 'Drafts: A, B, C',
    });
    expect(page.cutoffSequence).toBe(page.messages[1].sequence);
    expect(JSON.stringify(page)).not.toMatch(/PRIVATE/);

    const detail = await history.readMessage(operationId, {
      channelId: pair.channel.id,
      messageId: answerId,
    });
    expect(detail.message.content).toBe('Drafts: A, B, C');
  });

  it("keeps the run's own Channel when channelId names it", async () => {
    const { run, team } = await setup();
    const operationId = await run();
    const history = new ChannelHistoryRepository(db, fixture.ownerId, fixture.workspaceId);
    const own = await history.readMessages(operationId);
    expect(await history.readMessages(operationId, { channelId: team.channel.id })).toEqual(own);
  });

  it('refuses a person who is not the conversation’s person', async () => {
    const { pair, run, team } = await setup();
    const operationId = await run(team.asMember);
    const history = new ChannelHistoryRepository(db, fixture.memberId, fixture.workspaceId);
    await expect(
      history.readMessages(operationId, { channelId: pair.channel.id }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses an Agent that is not in the conversation, and Channels that are not one', async () => {
    const { pair, team } = await setup();
    const other = await fixture.addAgent(team.channel.id, 'Bystander');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Bystander hi',
      mentions: [other.id],
      requestKey: 'bystander',
      routing: 'decision',
    });
    const [job] = await jobsOf(db, request.id);
    const claim = (await execution.claim(team.channel.id, job.id, lease))!;
    await db
      .update(agentOperations)
      .set({ status: 'running' })
      .where(eq(agentOperations.id, claim.job.operationId!));
    const history = new ChannelHistoryRepository(db, fixture.ownerId, fixture.workspaceId);
    await expect(
      history.readMessages(claim.job.operationId!, { channelId: pair.channel.id }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // A group the person owns is not a conversation between Agents.
    const group = await fixture.createTeamChannel('Elsewhere');
    await expect(
      history.readMessages(claim.job.operationId!, { channelId: group.channel.id }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses a trashed conversation', async () => {
    const { pair, run } = await setup();
    const operationId = await run();
    await db.update(channels).set({ isDeleted: true }).where(eq(channels.id, pair.channel.id));
    const history = new ChannelHistoryRepository(db, fixture.ownerId, fixture.workspaceId);
    await expect(
      history.readMessage(operationId, { channelId: pair.channel.id, messageId: pair.channel.id }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
