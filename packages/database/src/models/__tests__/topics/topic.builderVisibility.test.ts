import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import { TopicRepository } from '../../../repositories/topic';
import {
  agents,
  chatGroups,
  chatGroupsAgents,
  messages,
  topics,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import {
  listUnstampedPrivateBuilderTopics,
  stampPrivateBuilderTopics,
} from '../../../utils/builderTopicVisibility';
import { AgentModel } from '../../agent';
import { ChatGroupModel } from '../../chatGroup';
import { TopicModel } from '../../topic';

const ownerId = 'builder-visibility-owner';
const memberId = 'builder-visibility-member';
const workspaceId = 'builder-visibility-workspace';
const serverDB: LobeChatDatabase = await getTestDB();

const owner = new TopicModel(serverDB, ownerId, workspaceId);
const member = new TopicModel(serverDB, memberId, workspaceId);

const visibilityOf = async (id: string) =>
  (await serverDB.select().from(topics).where(eq(topics.id, id)))[0]?.visibility;
const listed = async (model: TopicModel, agentId = 'bv-builder') =>
  (await model.query({ agentId })).items.map((item) => (item as { id: string }).id).toSorted();

/** Every member shares the builder agent, so its topics are listed to all of them by default. */
describe('builder conversations about a private agent or group', () => {
  beforeEach(async () => {
    await deleteTestUsers(serverDB);
    await serverDB.insert(users).values([{ id: ownerId }, { id: memberId }]);
    await serverDB
      .insert(workspaces)
      .values({ id: workspaceId, name: workspaceId, primaryOwnerId: ownerId, slug: workspaceId });
    const scope = { userId: ownerId, workspaceId };
    await serverDB.insert(agents).values([
      { ...scope, id: 'bv-builder', slug: 'agent-builder', virtual: true },
      { ...scope, id: 'bv-group-builder', slug: 'group-agent-builder', virtual: true },
      { ...scope, id: 'bv-private', visibility: 'private' },
      { ...scope, id: 'bv-shared', visibility: 'public' },
      // A private group's generated member stays public itself.
      { ...scope, id: 'bv-virtual', virtual: true, visibility: 'public' },
    ]);
    await serverDB.insert(chatGroups).values([
      { ...scope, id: 'bv-private-group', visibility: 'private' },
      { ...scope, id: 'bv-shared-group', visibility: 'public' },
    ]);
    await serverDB
      .insert(chatGroupsAgents)
      .values({ ...scope, agentId: 'bv-virtual', chatGroupId: 'bv-private-group' });
  });

  afterEach(async () => {
    await deleteTestUsers(serverDB);
  });

  it('are created private, and only their author lists them', async () => {
    const agentId = 'bv-builder';
    await owner.create({ agentId, metadata: { editingAgentId: 'bv-private' }, title: 'a' }, 't-a');
    await owner.create({ agentId, metadata: { editingAgentId: 'bv-virtual' }, title: 'v' }, 't-v');
    await owner.create({ agentId, metadata: { editingAgentId: 'bv-shared' }, title: 's' }, 't-s');
    await owner.create(
      {
        agentId: 'bv-group-builder',
        metadata: { editingGroupId: 'bv-private-group' },
        title: 'g',
      },
      't-g',
    );

    expect(await listed(owner)).toEqual(['t-a', 't-s', 't-v']);
    expect(await listed(member)).toEqual(['t-s']);
    expect(await listed(owner, 'bv-group-builder')).toEqual(['t-g']);
    expect(await listed(member, 'bv-group-builder')).toEqual([]);
    expect(await member.findById('t-a')).toBeUndefined();
    expect(await visibilityOf('t-s')).toBeNull();
  });

  it('stay unset in personal mode', async () => {
    const personal = new TopicModel(serverDB, ownerId);
    const topic = await personal.create({ metadata: { editingAgentId: 'bv-private' } });

    expect(topic.visibility).toBeNull();
  });

  it('turn private with the agent, and stay so when it is shared again', async () => {
    const agentId = 'bv-builder';
    const metadata = { editingAgentId: 'bv-shared' };
    await owner.create({ agentId, metadata }, 't-owner');
    await member.create({ agentId, metadata }, 't-member');
    await owner.create({ agentId: 'bv-shared' }, 't-chat');
    const updatedAt = new Date('2026-01-01T00:00:00Z');
    await serverDB.update(topics).set({ updatedAt });
    const model = new AgentModel(serverDB, ownerId, workspaceId);

    await model.setVisibility('bv-shared', 'private');

    expect(await listed(owner)).toEqual(['t-owner']);
    expect(await listed(member)).toEqual(['t-member']);
    // The agent's own conversations keep following it.
    expect(await visibilityOf('t-chat')).toBeNull();
    const [row] = await serverDB.select().from(topics).where(eq(topics.id, 't-owner'));
    expect(row.updatedAt).toEqual(updatedAt);

    await model.setVisibility('bv-shared', 'public');
    expect(await listed(member)).toEqual(['t-member']);
  });

  it('turn private with the group', async () => {
    await owner.create(
      { agentId: 'bv-group-builder', metadata: { editingGroupId: 'bv-shared-group' } },
      't-group',
    );

    await new ChatGroupModel(serverDB, ownerId, workspaceId).setVisibility(
      'bv-shared-group',
      'private',
    );

    expect(await visibilityOf('t-group')).toBe('private');
  });

  it('are found and stamped by the backfill, once', async () => {
    const scope = { userId: ownerId, workspaceId };
    await serverDB.insert(topics).values([
      { ...scope, agentId: 'bv-builder', id: 'old-1', metadata: { editingAgentId: 'bv-private' } },
      { ...scope, agentId: 'bv-builder', id: 'old-2', metadata: { editingAgentId: 'bv-shared' } },
      { ...scope, agentId: 'bv-builder', id: 'old-3' },
      {
        ...scope,
        agentId: 'bv-group-builder',
        id: 'old-4',
        metadata: { editingGroupId: 'bv-private-group' },
      },
    ]);

    const ids = await listUnstampedPrivateBuilderTopics(serverDB);
    expect(ids).toEqual(['old-1', 'old-4']);
    expect(await stampPrivateBuilderTopics(serverDB, { ids })).toBe(2);
    expect(await listUnstampedPrivateBuilderTopics(serverDB)).toEqual([]);
    expect(await listed(member)).toEqual(['old-2', 'old-3']);
  });

  it('keep their visibility when copied or branched', async () => {
    await owner.create(
      { agentId: 'bv-builder', metadata: { editingAgentId: 'bv-private' }, title: 'a' },
      't-a',
    );
    await serverDB.insert(messages).values({
      content: 'hi',
      id: 'bv-msg',
      role: 'user',
      topicId: 't-a',
      userId: ownerId,
      workspaceId,
    });

    const repo = new TopicRepository(serverDB, ownerId, workspaceId);

    expect((await repo.duplicate('t-a')).topic.visibility).toBe('private');
    // A branch drops the record of what was configured, so only the copied value can protect it.
    const branch = await repo.branchAtMessage('t-a', 'bv-msg', { content: 'hello', title: 'b' });
    expect(branch!.topic.visibility).toBe('private');
  });
});
