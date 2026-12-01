// @vitest-environment node
import { DEFAULT_INBOX_TITLE, INBOX_SESSION_ID } from '@lobechat/const';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents, channelMembers } from '../../../schemas';
import { ChannelExecutionRepository, ChannelRepository } from '..';
import { createChannelFixture, jobsOf, lease } from './testUtils';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-agent-member');
beforeEach(fixture.setup);
afterEach(fixture.cleanup);

describe('adding an Agent to a Channel', () => {
  it.each(['empty', 'missing', 'private', 'trashed', 'personal', 'other workspace'])(
    'rejects an %s or inaccessible reference without creating a member',
    async (reason) => {
      const team = await fixture.createTeamChannel();
      const [agent] = await db
        .insert(agents)
        .values({
          userId: fixture.memberId,
          workspaceId: reason === 'personal' ? null : fixture.workspaceId,
          visibility: reason === 'private' ? 'private' : 'public',
          isDeleted: reason === 'trashed',
        })
        .returning();
      const repository =
        reason === 'other workspace' ? new ChannelRepository(db, fixture.ownerId) : team.asOwner;
      const channel =
        reason === 'other workspace'
          ? (await repository.create({ title: 'Personal' })).channel
          : team.channel;
      const agentId = reason === 'empty' ? ' ' : reason === 'missing' ? 'missing' : agent.id;
      await expect(repository.addAgent(channel.id, { agentId })).rejects.toMatchObject({
        code: reason === 'empty' ? 'BAD_REQUEST' : 'NOT_FOUND',
      });
      expect(
        await db
          .select()
          .from(channelMembers)
          .where(
            and(eq(channelMembers.channelId, channel.id), eq(channelMembers.actorType, 'agent')),
          ),
      ).toHaveLength(0);
    },
  );

  it('lets an admin add another workspace member’s public Agent', async () => {
    const team = await fixture.createTeamChannel();
    const [agent] = await db
      .insert(agents)
      .values({
        name: 'Current Agent name',
        userId: fixture.memberId,
        workspaceId: fixture.workspaceId,
      })
      .returning();
    const added = await team.asOwner.addAgent(team.channel.id, { agentId: agent.id });
    expect(added).toMatchObject({ agentId: agent.id, config: {}, name: 'Current Agent name' });
  });

  describe('a plain member', () => {
    const publicAgent = async (userId: string, workspaceId: string | null) => {
      const [agent] = await db
        .insert(agents)
        .values({ name: `${userId} agent`, userId, workspaceId })
        .returning();
      return agent.id;
    };

    it('adds their own Agent to a workspace group, but not a colleague’s', async () => {
      const team = await fixture.createTeamChannel();
      const own = await publicAgent(fixture.memberId, fixture.workspaceId);
      const colleagues = await publicAgent(fixture.ownerId, fixture.workspaceId);

      const added = await team.asMember.addAgent(team.channel.id, { agentId: own });
      expect(added).toMatchObject({ agentId: own, metadata: { invitedBy: team.member.id } });
      await expect(
        team.asMember.addAgent(team.channel.id, { agentId: colleagues }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('adds their own Agent to a personal group they were invited into', async () => {
      const asOwner = new ChannelRepository(db, fixture.ownerId);
      const { channel } = await asOwner.create({ title: 'Friends' });
      const person = await fixture.addPerson(channel.id, fixture.memberId, 'member');
      const own = await publicAgent(fixture.memberId, null);

      const added = await new ChannelRepository(db, fixture.memberId).addAgent(channel.id, {
        agentId: own,
      });
      expect(added).toMatchObject({ agentId: own, metadata: { invitedBy: person.id } });
      // The owner's personal Agents are not the member's to use, let alone add.
      await expect(
        new ChannelRepository(db, fixture.memberId).addAgent(channel.id, {
          agentId: await publicAgent(fixture.ownerId, null),
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('removes and moves only the Agents they added', async () => {
      const team = await fixture.createTeamChannel();
      const own = await team.asMember.addAgent(team.channel.id, {
        agentId: await publicAgent(fixture.memberId, fixture.workspaceId),
      });
      const owners = await fixture.addAgent(team.channel.id, 'Owner agent');

      await expect(team.asMember.agentEnvironment(team.channel.id, own.id)).resolves.toMatchObject({
        agentId: own.agentId,
      });
      await expect(
        team.asMember.updateAgentEnvironment(team.channel.id, own.id, {}),
      ).resolves.toMatchObject({ id: own.id });
      for (const call of [
        () => team.asMember.agentEnvironment(team.channel.id, owners.id),
        () => team.asMember.updateAgentEnvironment(team.channel.id, owners.id, {}),
        () => team.asMember.removeMember(team.channel.id, owners.id),
        () => team.asMember.removeMember(team.channel.id, team.owner.id),
      ])
        await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN' });

      await team.asMember.removeMember(team.channel.id, own.id);
      const [removed] = await db
        .select({ status: channelMembers.status })
        .from(channelMembers)
        .where(eq(channelMembers.id, own.id));
      expect(removed.status).toBe('removed');
      // An admin still manages an Agent a member added.
      const again = await team.asMember.addAgent(team.channel.id, { agentId: own.agentId! });
      await expect(team.asOwner.removeMember(team.channel.id, again.id)).resolves.toEqual([]);
    });
  });

  describe('the caller’s own private Agent in a workspace', () => {
    const privateAgent = async (userId = fixture.ownerId) => {
      const [agent] = await db
        .insert(agents)
        .values({ userId, visibility: 'private', workspaceId: fixture.workspaceId })
        .returning();
      return agent.id;
    };
    const agentMembers = (channelId: string) =>
      db
        .select()
        .from(channelMembers)
        .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.actorType, 'agent')));

    it('cannot join a group, where every member would see it', async () => {
      const team = await fixture.createTeamChannel();
      const agentId = await privateAgent();
      await expect(team.asOwner.addAgent(team.channel.id, { agentId })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(await agentMembers(team.channel.id)).toHaveLength(0);
    });

    it('cannot start a group, from scratch or from its direct conversation', async () => {
      const agentId = await privateAgent();
      const repository = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
      await expect(
        repository.create({ agents: [{ agentId }], title: 'Group' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      const direct = await repository.create({ agentId, title: 'Direct' });
      await expect(
        repository.createGroupFromDirect(direct.channel.id, {
          title: 'Group',
          userIds: [fixture.memberId],
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('still holds its direct conversation and conversations between the owner’s Agents', async () => {
      const agentId = await privateAgent();
      const other = await privateAgent();
      const repository = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
      const direct = await repository.create({ agentId, title: 'Direct' });
      expect(await agentMembers(direct.channel.id)).toHaveLength(1);
      const pair = await repository.openAgentPair({
        agents: [{ agentId }, { agentId: other }],
        title: 'Pair',
      });
      expect(pair.agents).toHaveLength(2);
    });
  });

  it('labels LobeAI by its product name, not the generic fallback', async () => {
    const team = await fixture.createTeamChannel();
    const [inbox] = await db
      .insert(agents)
      .values({ slug: INBOX_SESSION_ID, userId: fixture.ownerId, workspaceId: fixture.workspaceId })
      .returning();
    const added = await team.asOwner.addAgent(team.channel.id, { agentId: inbox.id });
    expect(added.name).toBe(DEFAULT_INBOX_TITLE);
  });

  // Retrying a batch that partly succeeded resubmits the members that already joined.
  it('returns the existing member when the same Agent is added again', async () => {
    const team = await fixture.createTeamChannel();
    const [agent] = await db
      .insert(agents)
      .values({ userId: fixture.ownerId, workspaceId: fixture.workspaceId })
      .returning();
    const first = await team.asOwner.addAgent(team.channel.id, { agentId: agent.id });
    const retried = await team.asOwner.addAgent(team.channel.id, { agentId: agent.id });

    expect(retried.id).toBe(first.id);
    expect(
      await db
        .select()
        .from(channelMembers)
        .where(
          and(eq(channelMembers.channelId, team.channel.id), eq(channelMembers.agentId, agent.id)),
        ),
    ).toHaveLength(1);
  });

  // Groups no longer take a private Agent, but ones that joined before still hold their members.
  it('checks the actual requester at claim for a private Agent a group already holds', async () => {
    const team = await fixture.createTeamChannel();
    const [agent] = await db
      .insert(agents)
      .values({
        userId: fixture.ownerId,
        workspaceId: fixture.workspaceId,
        visibility: 'private',
      })
      .returning();
    const [added] = await db
      .insert(channelMembers)
      .values({
        actorType: 'agent',
        agentId: agent.id,
        channelId: team.channel.id,
        config: {},
        name: 'Private',
      })
      .returning();
    const message = await team.asMember.send(team.channel.id, {
      content: 'Request',
      mentions: [added.id],
      requestKey: 'request',
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, message.id);
    expect(
      await new ChannelExecutionRepository(db).claim(team.channel.id, job.id, lease),
    ).toBeNull();
  });

  it('keeps the member reference and public history after Agent deletion', async () => {
    const team = await fixture.createTeamChannel();
    const added = await fixture.addAgent(team.channel.id, 'Historical name');
    const message = await team.asMember.send(team.channel.id, {
      content: 'Request',
      mentions: [added.id],
      requestKey: 'request',
      routing: 'fallback',
    });
    await db.delete(agents).where(eq(agents.id, added.agentId!));
    const [retained] = await db
      .select()
      .from(channelMembers)
      .where(eq(channelMembers.id, added.id));
    expect(retained).toMatchObject({ agentId: null, name: 'Historical name' });
    const [job] = await jobsOf(db, message.id);
    expect(job.messageId).toBe(message.id);
    expect(
      await new ChannelExecutionRepository(db).claim(team.channel.id, job.id, lease),
    ).toBeNull();
  });
});
