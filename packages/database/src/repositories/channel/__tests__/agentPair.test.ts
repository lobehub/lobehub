// @vitest-environment node
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agentOperations,
  agents,
  channelMembers,
  channelMessages,
  channels,
  workspaceMembers,
} from '../../../schemas';
import {
  ChannelError,
  ChannelExecutionRepository,
  ChannelHistoryRepository,
  ChannelRepository,
} from '..';
import { readManifestMessages } from '../manifest';
import { createChannelFixture, jobsOf, lease, nativeConfig } from './testUtils';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-agent-pair');
const execution = new ChannelExecutionRepository(db);
beforeEach(async () => {
  await fixture.setup();
  await db
    .insert(workspaceMembers)
    .values({ workspaceId: fixture.workspaceId, userId: fixture.ownerId });
});
afterEach(fixture.cleanup);

const origin = { channelId: 'channel-origin', threadId: null };

const setup = async () => {
  const [asker, answerer] = await db
    .insert(agents)
    .values(
      ['Asker', 'Answerer'].map((name) => ({
        model: nativeConfig.model,
        name,
        provider: nativeConfig.provider,
        userId: fixture.ownerId,
        workspaceId: fixture.workspaceId,
      })),
    )
    .returning();
  const repository = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
  const open = (first = asker.id, second = answerer.id) =>
    repository.openAgentPair({
      agents: [
        { agentId: first, config: {}, name: first === asker.id ? 'Asker' : 'Answerer' },
        { agentId: second, config: {}, name: second === asker.id ? 'Asker' : 'Answerer' },
      ],
      title: 'Asker · Answerer',
    });
  const pair = await open();
  const memberOf = (agentId: string) => pair.agents.find((agent) => agent.agentId === agentId)!;

  /** The Asker's request to the Answerer, as `sendMessage` writes it. */
  const ask = (content: string, hops = 1) =>
    repository.send(pair.channel.id, {
      authorAgentMemberId: memberOf(asker.id).id,
      content: `@Answerer ${content}`,
      mentions: [memberOf(answerer.id).id],
      metadata: { exchange: { hops, origin } },
      requestKey: `ask:${content}`,
      routing: 'fallback',
    });

  /** Runs the one job queued for a message and publishes `content` as its reply. */
  const answer = async (
    messageId: string,
    content: string,
    whileRunning?: (operationId: string) => Promise<void>,
  ) => {
    const [job] = await jobsOf(db, messageId);
    const claim = (await execution.claim(pair.channel.id, job.id, lease))!;
    await whileRunning?.(claim.job.operationId!);
    await execution.accepted(pair.channel.id, job.id);
    await execution.saveDraft(pair.channel.id, job.id, content);
    const replyId = await execution.publish(pair.channel.id, job.id);
    await execution.releaseWriter(pair.channel.id, job.id);
    return { claim, job, replyId };
  };

  return { answer, answerer, ask, asker, memberOf, open, pair, repository };
};

describe('A conversation between Agents', () => {
  // An Agent's request is not the person reading: their unseen answers stay unread.
  it('leaves the person’s unread count alone when an Agent asks', async () => {
    const { answer, ask, pair } = await setup();
    const first = await ask('First?');
    await answer(first.id, 'First answer');
    await ask('Second?');

    const [row] = await db
      .select({ lastRead: channelMembers.lastReadSequence, sequence: channels.sequence })
      .from(channelMembers)
      .innerJoin(channels, eq(channels.id, channelMembers.channelId))
      .where(
        and(
          eq(channelMembers.channelId, pair.channel.id),
          eq(channelMembers.userId, fixture.ownerId),
        ),
      );
    expect(row.sequence - (row.lastRead ?? 0)).toBe(3);
  });

  // It opens from the report where the asking began, never as a row of its own.
  it("stays out of the person's list but still opens by id", async () => {
    const { pair, repository } = await setup();

    expect((await repository.list()).some((item) => item.id === pair.channel.id)).toBe(false);
    const detail = await repository.detail(pair.channel.id);
    expect(detail?.channel.agentPairKey).toBeTruthy();
  });

  it('is one per pair, whichever Agent opens it', async () => {
    const { answerer, asker, open, pair } = await setup();

    expect(pair.channel).toMatchObject({
      agentId: null,
      agentPairKey: [asker.id, answerer.id].sort().join(':'),
      userId: fixture.ownerId,
      visibility: 'private',
    });
    expect(pair.member).toMatchObject({ role: 'owner', userId: fixture.ownerId });
    expect(pair.agents.map((agent) => agent.agentId).sort()).toEqual(
      [asker.id, answerer.id].sort(),
    );

    const reopened = await open(answerer.id, asker.id);
    expect(reopened.channel.id).toBe(pair.channel.id);
    expect(reopened.agents).toHaveLength(2);
  });

  it("writes an Agent's request as that Agent while its person stays the requester", async () => {
    const { answerer, ask, asker, memberOf, pair, repository } = await setup();
    const request = await ask('is T-1 fixed?');

    expect(request).toMatchObject({
      agentId: asker.id,
      routingStatus: 'directed',
      userId: null,
    });
    const [job] = await jobsOf(db, request.id);
    expect(job).toMatchObject({
      memberId: memberOf(answerer.id).id,
      requesterMemberId: pair.member.id,
    });

    const view = await repository.detail(pair.channel.id);
    const shown = view.messages.find((message) => message.id === request.id);
    expect(shown?.author).toMatchObject({ id: asker.id, name: 'Asker', type: 'agent' });
    expect(shown?.via).toBeNull();

    const claim = (await execution.claim(pair.channel.id, job.id, lease))!;
    const [context] = await readManifestMessages(db, pair.channel.id, claim.job.manifest!, {
      messageId: request.id,
    });
    expect(context.author).toEqual({ id: asker.id, name: 'Asker', type: 'agent' });
  });

  it('retries an Agent request idempotently', async () => {
    const { ask } = await setup();
    const first = await ask('is T-1 fixed?');
    const again = await ask('is T-1 fixed?');
    expect(again.id).toBe(first.id);
  });

  it('refuses an Agent request anywhere else', async () => {
    const team = await fixture.createTeamChannel();
    const reviewer = await fixture.addAgent(team.channel.id, 'Reviewer');
    const other = await fixture.addAgent(team.channel.id, 'Other');

    await expect(
      team.asOwner.send(team.channel.id, {
        authorAgentMemberId: reviewer.id,
        content: '@Other hi',
        mentions: [other.id],
        requestKey: 'agent-in-group',
        routing: 'fallback',
      }),
    ).rejects.toBeInstanceOf(ChannelError);
  });

  it('wakes the asking Agent with the answer, and ends the exchange at its reply', async () => {
    const { answer, ask, asker, memberOf, pair } = await setup();
    const request = await ask('is T-1 fixed?');
    const { replyId } = await answer(request.id, 'Not yet, no PR');

    expect(await execution.deliverAnswerToAsker(pair.channel.id, replyId)).toBe(true);
    // Idempotent: the answer queues one job.
    expect(await execution.deliverAnswerToAsker(pair.channel.id, replyId)).toBe(false);
    const [woken] = await jobsOf(db, replyId);
    expect(woken).toMatchObject({
      memberId: memberOf(asker.id).id,
      requesterMemberId: pair.member.id,
    });

    const { replyId: conclusionId } = await answer(
      replyId,
      'Tell Arvin: not fixed',
      async (operationId) => {
        await db
          .update(agentOperations)
          .set({ status: 'running' })
          .where(eq(agentOperations.id, operationId));
        const run = await new ChannelHistoryRepository(
          db,
          fixture.ownerId,
          fixture.workspaceId,
        ).currentRun(operationId);
        expect(run.exchange).toEqual({ hops: 1, origin });
        expect(run.requestVia).toBeUndefined();
      },
    );

    // The asking Agent's own reply answers an answer: it wakes no one.
    expect(await execution.deliverAnswerToAsker(pair.channel.id, conclusionId)).toBe(false);
    expect(await jobsOf(db, conclusionId)).toEqual([]);
  });

  it("does not wake anyone for an answer to the person's own request", async () => {
    const { answer, answerer, memberOf, pair, repository } = await setup();
    const request = await repository.send(pair.channel.id, {
      content: '@Answerer status?',
      mentions: [memberOf(answerer.id).id],
      requestKey: 'person',
      routing: 'fallback',
    });
    const { replyId } = await answer(request.id, 'All good');

    expect(await execution.deliverAnswerToAsker(pair.channel.id, replyId)).toBe(false);
    const [reply] = await db.select().from(channelMessages).where(eq(channelMessages.id, replyId));
    expect(reply.routingStatus).toBe('reply');
  });

  it("keeps a report from the person's own conversation closed to the rest of the group", async () => {
    const { pair } = await setup();
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: fixture.workspaceId, userId: fixture.memberId });
    const team = await fixture.createTeamChannel();
    const reporter = await fixture.addAgent(team.channel.id, 'Asker');
    const receipt = {
      channelId: pair.channel.id,
      channelTitle: pair.channel.title,
      messageId: 'reply-1',
    };
    const report = await team.asOwner.postAgentMessage(team.channel.id, {
      agentId: reporter.agentId!,
      content: 'The Answerer says it is fixed',
      metadata: { receipt },
      requestKey: 'agent-exchange:reply-1',
    });

    const read = async (repository: ChannelRepository) =>
      (await repository.detail(team.channel.id)).messages.find((entry) => entry.id === report.id)
        ?.receipt;
    // The owner asked, so the conversation is theirs to open.
    expect(await read(team.asOwner)).toEqual({
      ...receipt,
      canOpen: true,
      requesterUserId: fixture.ownerId,
    });
    // Asked from elsewhere, so another member of this group sees whose it is, without a way in.
    expect(await read(team.asMember)).toEqual({
      ...receipt,
      canOpen: false,
      requesterUserId: fixture.ownerId,
    });
  });

  describe('asked from a group', () => {
    const groupPair = async () => {
      const { asker, answerer, pair: own, repository } = await setup();
      await db
        .insert(workspaceMembers)
        .values({ workspaceId: fixture.workspaceId, userId: fixture.memberId });
      const team = await fixture.createTeamChannel();
      const pair = await repository.openAgentPair({
        agents: [
          { agentId: asker.id, config: {}, name: 'Asker' },
          { agentId: answerer.id, config: {}, name: 'Answerer' },
        ],
        originChannelId: team.channel.id,
        title: 'Asker · Answerer',
      });
      await repository.send(pair.channel.id, {
        authorAgentMemberId: pair.agents.find((agent) => agent.agentId === asker.id)!.id,
        content: '@Answerer Is the tokenizer fixed?',
        mentions: [pair.agents.find((agent) => agent.agentId === answerer.id)!.id],
        metadata: { exchange: { hops: 1, origin: { channelId: team.channel.id, threadId: null } } },
        requestKey: 'ask:group',
        routing: 'fallback',
      });
      return { asker, answerer, own, pair, repository, team };
    };

    it("gets the group its own conversation, apart from the person's own", async () => {
      const { asker, answerer, own, pair, repository, team } = await groupPair();
      expect(pair.channel.id).not.toBe(own.channel.id);
      expect(pair.channel.agentPairOriginId).toBe(team.channel.id);
      // Asked from the same group again, by either Agent, it is the same conversation.
      const again = await repository.openAgentPair({
        agents: [
          { agentId: answerer.id, config: {}, name: 'Answerer' },
          { agentId: asker.id, config: {}, name: 'Asker' },
        ],
        originChannelId: team.channel.id,
        title: 'Answerer · Asker',
      });
      expect(again.channel.id).toBe(pair.channel.id);
    });

    it('lets every member of the group read it without joining it', async () => {
      const { pair, team } = await groupPair();
      const view = await team.asMember.detail(pair.channel.id);
      expect(view.joined).toBe(false);
      expect(view.channel.canDelete).toBe(false);
      expect(view.messages.map((message) => message.content)).toEqual([
        '@Answerer Is the tokenizer fixed?',
      ]);
      const found = await team.asMember.searchMessages(pair.channel.id, { query: 'tokenizer' });
      expect(found.messages).toHaveLength(1);
      // Reading is all: it never shows in their list, and they cannot write there.
      expect((await team.asMember.list()).some((channel) => channel.id === pair.channel.id)).toBe(
        false,
      );
      await expect(team.asMember.markRead(pair.channel.id, 1)).rejects.toThrow(ChannelError);
    });

    it('closes it to people outside the group and to those who left it', async () => {
      const { pair, team } = await groupPair();
      const outsider = new ChannelRepository(
        db,
        'channel-agent-pair-outsider',
        fixture.workspaceId,
      );
      await expect(outsider.detail(pair.channel.id)).rejects.toThrow(ChannelError);

      await db
        .update(channelMembers)
        .set({ status: 'left' })
        .where(
          and(
            eq(channelMembers.channelId, team.channel.id),
            eq(channelMembers.userId, fixture.memberId),
          ),
        );
      await expect(team.asMember.detail(pair.channel.id)).rejects.toThrow(ChannelError);
    });

    it("opens the group's report onto it for every member", async () => {
      const { pair, team } = await groupPair();
      const reporter = await fixture.addAgent(team.channel.id, 'Reporter');
      const receipt = {
        channelId: pair.channel.id,
        channelTitle: pair.channel.title,
        messageId: 'reply-group',
      };
      const report = await team.asOwner.postAgentMessage(team.channel.id, {
        agentId: reporter.agentId!,
        content: 'Fixed, says the Answerer',
        metadata: { receipt },
        requestKey: 'agent-exchange:reply-group',
      });
      const message = (await team.asMember.detail(team.channel.id)).messages.find(
        (entry) => entry.id === report.id,
      );
      expect(message?.receipt).toEqual({
        ...receipt,
        canOpen: true,
        requesterUserId: fixture.ownerId,
      });
    });

    it('keeps asking from anywhere but a group private', async () => {
      const { asker, answerer, pair: own, repository } = await setup();
      // Another conversation between Agents is no group: the person's own conversation opens.
      const pair = await repository.openAgentPair({
        agents: [
          { agentId: asker.id, config: {}, name: 'Asker' },
          { agentId: answerer.id, config: {}, name: 'Answerer' },
        ],
        originChannelId: own.channel.id,
        title: 'Asker · Answerer',
      });
      expect(pair.channel.id).toBe(own.channel.id);
      expect(pair.channel.agentPairOriginId).toBeNull();
    });
  });
});
