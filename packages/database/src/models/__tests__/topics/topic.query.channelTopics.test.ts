// @vitest-environment node
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agents,
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  messages,
  topics,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';
import { TopicModel } from '../../topic';

const ownerId = 'topic-channel-list-owner';
const memberId = 'topic-channel-list-member';
const outsiderId = 'topic-channel-list-outsider';
const workspaceId = 'topic-channel-list-workspace';
const agentId = 'topic-channel-list-agent';
const channelId = 'chn_topic_channel_list';
const serverDB: LobeChatDatabase = await getTestDB();

const at = (day: number) => new Date(Date.UTC(2026, 0, day));

const list = (userId: string, params: Parameters<TopicModel['query']>[0] = {}) =>
  new TopicModel(serverDB, userId, workspaceId).query({
    agentId,
    includeChannelTopics: true,
    ...params,
  });

const ids = (result: { items: unknown[] }) =>
  result.items.map((item) => (item as { id: string }).id);

const memberIds: Record<string, string> = {};
let sequence = 0;

/** A run topic with the job that ties it to the Channel. */
const addRun = async (values: { day: number; id: string; senderId?: string; userId: string }) => {
  const { day, ...topic } = values;
  await serverDB.insert(topics).values({
    ...topic,
    agentId,
    title: topic.id,
    trigger: 'channel',
    updatedAt: at(day),
    workspaceId,
  });
  sequence += 1;
  const [message] = await serverDB
    .insert(channelMessages)
    .values({
      channelId,
      content: topic.id,
      requestKey: topic.id,
      routingStatus: 'assigned',
      sequence,
      userId: topic.senderId ?? topic.userId,
    })
    .returning();
  await serverDB.insert(channelJobs).values({
    channelId,
    memberId: memberIds.agent,
    messageId: message.id,
    requesterMemberId: memberIds[topic.senderId ?? topic.userId],
    topicId: topic.id,
  });
};

const leave = (userId: string) =>
  serverDB
    .update(channelMembers)
    .set({ status: 'left' })
    .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.userId, userId)));

describe('TopicModel.query with Channel topics', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.insert(users).values([{ id: ownerId }, { id: memberId }, { id: outsiderId }]);
    await serverDB
      .insert(workspaces)
      .values({ id: workspaceId, name: 'List', primaryOwnerId: ownerId, slug: workspaceId });
    await serverDB
      .insert(agents)
      .values({ id: agentId, userId: ownerId, visibility: 'public', workspaceId });
    await serverDB
      .insert(channels)
      .values({ id: channelId, title: 'general', userId: ownerId, workspaceId });
    const members = await serverDB
      .insert(channelMembers)
      .values([
        { actorType: 'user', channelId, role: 'owner', userId: ownerId },
        { actorType: 'user', channelId, role: 'member', userId: memberId },
        { actorType: 'user', channelId, role: 'member', userId: outsiderId },
        { actorType: 'agent', agentId, channelId, config: {}, name: 'Agent' },
      ])
      .returning();
    for (const member of members) memberIds[member.userId ?? 'agent'] = member.id;

    await serverDB.insert(topics).values([
      { agentId, id: 'own-1', updatedAt: at(1), userId: ownerId, workspaceId },
      { agentId, id: 'own-4', updatedAt: at(4), userId: ownerId, workspaceId },
    ]);
    await addRun({ day: 3, id: 'run-owner', userId: ownerId });
    await addRun({ day: 5, id: 'run-member', userId: memberId });
  });

  afterEach(async () => {
    await serverDB.delete(users);
  });

  it('orders Channel runs among the other topics and counts them in the total', async () => {
    const result = await list(ownerId);

    expect(ids(result)).toEqual(['run-member', 'own-4', 'run-owner', 'own-1']);
    expect(result.total).toBe(4);
  });

  it('pages them together, with the same total on every page', async () => {
    const first = await list(ownerId, { pageSize: 3 });
    const second = await list(ownerId, { current: 1, pageSize: 3 });

    expect(ids(first)).toEqual(['run-member', 'own-4', 'run-owner']);
    expect(ids(second)).toEqual(['own-1']);
    expect([first.total, second.total]).toEqual([4, 4]);
  });

  it('leaves them out of rows and total unless asked', async () => {
    const result = await list(ownerId, { includeChannelTopics: undefined });

    expect(ids(result)).toEqual(['own-4', 'own-1']);
    expect(result.total).toBe(2);
  });

  it('applies the list filters to them', async () => {
    await serverDB
      .update(topics)
      .set({ status: 'completed', updatedAt: at(3) })
      .where(eq(topics.id, 'run-owner'));

    const open = await list(ownerId, { excludeStatuses: ['completed'] });
    expect(ids(open)).toEqual(['run-member', 'own-4', 'own-1']);

    const onlyRuns = await list(ownerId, { includeTriggers: ['channel'] });
    expect(ids(onlyRuns)).toEqual(['run-member', 'run-owner']);
    expect(onlyRuns.total).toBe(2);

    expect(ids(await list(ownerId, { onlyMine: true }))).toEqual(['own-4', 'run-owner', 'own-1']);
  });

  it('orders a run by its own activity time, not by its messages', async () => {
    await serverDB.insert(messages).values({
      agentId,
      content: 'late',
      role: 'assistant',
      topicId: 'run-owner',
      updatedAt: at(9),
      userId: ownerId,
      workspaceId,
    });

    expect(ids(await list(ownerId))[0]).toBe('run-member');
  });

  it('shows a requester their own run and nobody else’s', async () => {
    expect(ids(await list(memberId, { includeTriggers: ['channel'] }))).toEqual(['run-member']);
    await leave(memberId);
    expect(ids(await list(memberId, { includeTriggers: ['channel'] }))).toEqual(['run-member']);

    // A Channel member who neither asked nor owns the Agent.
    const outsider = await list(outsiderId, { includeTriggers: ['channel'] });
    expect(outsider).toEqual({ items: [], total: 0 });
  });

  it("shows the Agent's owner every member's run after leaving, but a guest's only while in the Channel", async () => {
    await addRun({ day: 6, id: 'run-guest', senderId: memberId, userId: ownerId });
    expect(ids(await list(ownerId, { includeTriggers: ['channel'] }))).toEqual([
      'run-guest',
      'run-member',
      'run-owner',
    ]);

    await leave(ownerId);
    expect(ids(await list(ownerId, { includeTriggers: ['channel'] }))).toEqual([
      'run-member',
      'run-owner',
    ]);
  });

  it("opens a guest's run and its messages for whoever sees it listed", async () => {
    await addRun({ day: 6, id: 'run-guest', senderId: memberId, userId: ownerId });
    await serverDB.insert(messages).values({
      agentId,
      content: 'answer',
      id: 'msg-guest',
      reasoning: { content: 'thinking' },
      role: 'assistant',
      topicId: 'run-guest',
      userId: ownerId,
      workspaceId,
    });
    const topicOf = (userId: string, id = 'run-guest') =>
      new TopicModel(serverDB, userId, workspaceId).findReadableGuestRun(id);
    const messagesOf = (userId: string) =>
      new MessageModel(serverDB, userId, workspaceId).findReadableGuestRunMessageIds(['msg-guest']);

    expect((await topicOf(ownerId))?.id).toBe('run-guest');
    expect(await messagesOf(ownerId)).toEqual(['msg-guest']);
    expect(
      await new MessageModel(serverDB, ownerId, workspaceId).findReadableGuestRunMessageIds([]),
    ).toEqual([]);
    const page = await new MessageModel(serverDB, ownerId, workspaceId, undefined, {
      includeShareVisitor: true,
    }).queryTopicMessagesByCursor({ topicId: 'run-guest' });
    expect(page.messages.map(({ id }) => id)).toEqual(['msg-guest']);

    // An ordinary run is not a guest's, and another Channel member reads neither.
    expect(await topicOf(ownerId, 'run-member')).toBeUndefined();
    expect(await topicOf(outsiderId)).toBeUndefined();
    expect(await messagesOf(outsiderId)).toEqual([]);

    await leave(ownerId);
    expect(await topicOf(ownerId)).toBeUndefined();
    expect(await messagesOf(ownerId)).toEqual([]);
  });

  it('drops trashed runs, runs of a trashed Channel, and runs of another workspace', async () => {
    const personal = new TopicModel(serverDB, ownerId);
    expect(
      await personal.query({ agentId, includeChannelTopics: true, includeTriggers: ['channel'] }),
    ).toEqual({ items: [], total: 0 });

    const trashed = { deletedAt: new Date(), isDeleted: true };
    await serverDB.update(topics).set(trashed).where(eq(topics.id, 'run-owner'));
    expect(ids(await list(ownerId, { includeTriggers: ['channel'] }))).toEqual(['run-member']);

    await serverDB.update(channels).set(trashed).where(eq(channels.id, channelId));
    expect(ids(await list(ownerId))).toEqual(['own-4', 'own-1']);
  });
});
