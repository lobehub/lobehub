import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { TopicModel } from '../../../models/topic';
import { agents, chatGroups, messages, topics, users, workspaces } from '../../../schemas';
import { registerGoEngine } from '../../../utils/agentEngine';
import { HeteroSessionImporterRepo } from '../../heteroSessionImporter';
import { TopicImporterRepo } from '../../topicImporter';
import { TopicRepository } from '../index';

const db = await getTestDB();
const userId = 'topic-creation-user';
const member = 'topic-creation-member';
const workspaceId = 'topic-creation-team';
const agentId = 'topic-creation-go';
const legacy = 'topic-creation-legacy';
const go = { newTopicHarness: 'go-v1' as const };

const topicMetadata = async (id: string) =>
  (await db.select({ metadata: topics.metadata }).from(topics).where(eq(topics.id, id)))[0]
    .metadata;

describe('Creation-time topic harness', () => {
  beforeEach(async () => {
    registerGoEngine(() => true);
    await db.insert(users).values([{ id: userId }, { id: member }]);
    await db.insert(agents).values([
      { id: agentId, chatConfig: go, userId },
      { id: legacy, userId },
    ]);
  });
  afterEach(async () => {
    registerGoEngine();
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    await db.delete(users);
  });

  it('pins the Agent default on a new pre-created topic without losing its directory', async () => {
    const model = new TopicModel(db, userId);
    const item = await model.create({
      agentId,
      followAgentEngine: true,
      title: 'Project',
      metadata: { workingDirectory: '/project' },
    });
    await db
      .update(agents)
      .set({ chatConfig: { newTopicHarness: 'legacy' } })
      .where(eq(agents.id, agentId));
    expect(await topicMetadata(item.id)).toMatchObject({
      harness: 'go-v1',
      workingDirectory: '/project',
    });
    const later = await model.create({ agentId, followAgentEngine: true, title: 'Document' });
    expect(later.metadata?.harness).toBeUndefined();
  });

  it('binds a topic only for a caller that can run it there, and never one of a group', async () => {
    await db.insert(chatGroups).values({ id: 'topic-creation-group', userId });
    const model = new TopicModel(db, userId);
    const repo = new TopicRepository(db, userId);
    const plain = await model.create({ agentId, title: 'Plain' });
    const group = await model.create({
      agentId,
      followAgentEngine: true,
      groupId: 'topic-creation-group',
      title: 'Group',
    });
    const copies = await Promise.all(
      [plain, group].flatMap(({ id }) => [
        repo.duplicate(id),
        repo.duplicate(id, undefined, { followAgentEngine: true }),
      ]),
    );
    expect([plain, group].map((topic) => topic.metadata?.harness)).toEqual([undefined, undefined]);
    expect(copies.map(({ topic }) => topic.metadata?.harness)).toEqual([
      undefined,
      'go-v1',
      undefined,
      undefined,
    ]);
    // The caller has chosen the engine of its turn already.
    const chosen = await model.create({ agentId: legacy, metadata: { harness: 'go-v1' } });
    expect(chosen.metadata?.harness).toBe('go-v1');
    // A copy of a bound topic is bound, whoever makes it.
    expect((await repo.duplicate(chosen.id)).topic.metadata?.harness).toBe('go-v1');
  });

  // A preference can outlive the deployment, or be written where there never was one.
  it('leaves every new topic to the previous engine where the Go engine is not deployed', async () => {
    registerGoEngine();
    const model = new TopicModel(db, userId);
    const item = await model.create({ agentId, followAgentEngine: true, title: 'Plain' });
    const placed = await model.create({
      agentId,
      followAgentEngine: true,
      metadata: { workingDirectory: '/project' },
      title: 'Placed',
    });
    const repository = new TopicRepository(db, userId);
    const [batched] = await repository.batchCreate([
      { agentId, followAgentEngine: true, title: 'Batch' },
    ]);
    const { topic: copy } = await repository.duplicate(item.id, undefined, {
      followAgentEngine: true,
    });
    expect(await topicMetadata(item.id)).toBeNull();
    expect(await topicMetadata(placed.id)).toEqual({ workingDirectory: '/project' });
    expect(await topicMetadata(batched.id)).toBeNull();
    expect((await topicMetadata(copy.id))?.harness).toBeUndefined();

    // A conversation of the Go engine stays one, and so does its copy.
    const bound = await model.create({ agentId, metadata: { harness: 'go-v1' }, title: 'Bound' });
    expect((await repository.duplicate(bound.id)).topic.metadata?.harness).toBe('go-v1');
  });

  it('leaves the topics of an external agent on the previous engine', async () => {
    await db.insert(agents).values([
      {
        agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
        chatConfig: go,
        id: 'external-provider',
        userId,
      },
      { chatConfig: go, id: 'external-model', model: 'codex', userId },
      { chatConfig: go, id: 'ordinary-model', model: 'gpt-5', userId },
    ]);
    const rows = await new TopicRepository(db, userId).batchCreate([
      { agentId: 'external-provider', followAgentEngine: true, title: 'Provider' },
      { agentId: 'external-model', followAgentEngine: true, title: 'Model' },
      { agentId: 'ordinary-model', followAgentEngine: true, title: 'Ordinary' },
    ]);
    expect(rows.map((t) => t.metadata?.harness)).toEqual([undefined, undefined, 'go-v1']);
    const source = await new TopicModel(db, userId).create({
      agentId: 'external-provider',
      title: 'Source',
    });
    const { topic } = await new TopicRepository(db, userId).duplicate(source.id, undefined, {
      followAgentEngine: true,
    });
    expect(topic.metadata?.harness).toBeUndefined();
  });

  it('shows an external run in a bound topic and never revives a sealed one', async () => {
    const model = new TopicModel(db, userId);
    const running = { assistantMessageId: 'm', operationId: 'op_external' };
    const bound = (id: string) => ({ agentId: id, metadata: { harness: 'go-v1' as const } });
    const status = async (id: string, runOperationId?: string) => {
      await model.update(id, { status: 'running' }, { runOperationId });
      return (await model.findById(id))?.status;
    };
    const live = await model.create({ ...bound(agentId), title: 'Live' });
    expect(await status(live.id, running.operationId)).not.toBe('running');
    await model.updateMetadata(live.id, { runningOperation: running });
    expect(await status(live.id, 'op_other')).not.toBe('running');
    expect(await status(live.id, running.operationId)).toBe('running');
    // A desktop CLI leaves no pointer.
    await db.insert(agents).values({ id: 'desktop-cli', model: 'claude-code', userId });
    const local = await model.create({ ...bound('desktop-cli'), title: 'Local' });
    expect(await status(local.id)).toBe('running');
  });

  it('selects each batch row independently, including a shared Agent owned by a different member', async () => {
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Team', primaryOwnerId: member, slug: workspaceId });
    await db.insert(agents).values([
      { id: 'shared-agent', userId: member, visibility: 'public', chatConfig: go, workspaceId },
      { id: 'private-agent', userId: member, visibility: 'private', chatConfig: go, workspaceId },
    ]);
    const personal = new TopicRepository(db, userId);
    const team = new TopicRepository(db, userId, workspaceId);
    const personalRows = await personal.batchCreate([
      { agentId, followAgentEngine: true, title: 'New' },
      { agentId: legacy, followAgentEngine: true, title: 'Old' },
      { followAgentEngine: true, title: 'No agent' },
    ]);
    expect(personalRows.map((t) => t.metadata?.harness)).toEqual(['go-v1', undefined, undefined]);
    // Cross-scope callers are rejected by the router. Never leak another
    // Agent's setting through the low-level insert either.
    const teamRows = await team.batchCreate([
      { agentId: 'shared-agent', followAgentEngine: true, title: 'Shared' },
      { agentId: 'private-agent', followAgentEngine: true, title: 'Private' },
      { agentId, followAgentEngine: true, title: 'Personal' },
    ]);
    expect(teamRows.map((t) => t.metadata?.harness)).toEqual(['go-v1', undefined, undefined]);
  });

  it('imports the metadata of a message without what belongs to the Go engine', async () => {
    const repo = new TopicImporterRepo(db, userId);
    for (const id of [agentId, legacy]) {
      const result = await repo.importTopic({
        agentId: id,
        followAgentEngine: true,
        data: JSON.stringify({
          version: '1.0',
          title: 'Imported',
          metadata: {
            harness: id === legacy ? 'go-v1' : 'legacy',
            runningOperation: { operationId: 'foreign' },
          },
          messages: [
            {
              role: 'assistant',
              content: 'Imported text',
              metadata: {
                agentSender: { agentId: 'sender' },
                operationId: 'op_foreign',
                loopRoute: { model: 'external' },
                displayModel: 'preserved',
              },
            },
          ],
        }),
      });
      expect((await topicMetadata(result.topicId))?.harness).toBe(
        id === agentId ? 'go-v1' : undefined,
      );
      const [row] = await db
        .select({ metadata: messages.metadata })
        .from(messages)
        .where(eq(messages.topicId, result.topicId));
      expect(row.metadata).toEqual({
        agentSender: { agentId: 'sender' },
        displayModel: 'preserved',
        operationId: 'op_foreign',
      });
    }
  });

  it('syncs a CLI session into the topic the workspace already has for it', async () => {
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Shared', primaryOwnerId: userId, slug: workspaceId });
    await db.insert(agents).values([
      { id: 'shared-transcript-agent', userId, visibility: 'public', workspaceId },
      { id: 'other-transcript-agent', userId, visibility: 'public', workspaceId },
    ]);
    const session = {
      messages: [],
      sessionId: 'same',
      source: 'codex' as const,
      topicClientId: 'codex-session-same',
    };
    const [first] = await new HeteroSessionImporterRepo(db, userId, workspaceId).importSessions({
      agentId: 'shared-transcript-agent',
      sessions: [session],
    });
    const [second] = await new HeteroSessionImporterRepo(db, member, workspaceId).importSessions({
      agentId: 'other-transcript-agent',
      sessions: [{ ...session, workingDirectory: '/member' }],
    });

    expect(second).toMatchObject({ created: false, topicId: first.topicId });
    expect(await topicMetadata(first.topicId)).toEqual({ workingDirectory: '/member' });
  });

  it('keeps the metadata of an imported CLI session, and lets the agent pick the engine', async () => {
    const repo = new HeteroSessionImporterRepo(db, userId);
    for (const id of [agentId, legacy]) {
      const session = {
        messages: [
          {
            clientId: 'prompt-' + id,
            content: 'Imported',
            createdAt: '2026-10-01T12:00:00Z',
            metadata: {
              heteroSessionId: id,
              loopLink: { from: 'foreign' },
              operationId: 'op_foreign',
            },
            role: 'user' as const,
          },
        ],
        metadata: {
          boundDeviceId: 'device',
          harness: id === legacy ? 'go-v1' : 'legacy',
          heteroSessionId: 'recorded',
        },
        sessionId: id,
        source: 'codex' as const,
        topicClientId: 'codex-session-' + id,
        workingDirectory: '/repo',
      };
      const [created] = await repo.importSessions({
        agentId: id,
        followAgentEngine: true,
        sessions: [session],
      });
      const expected = {
        ...(id === agentId ? { harness: 'go-v1' } : {}),
        boundDeviceId: 'device',
        heteroSessionId: 'recorded',
        workingDirectory: '/repo',
      };
      expect(await topicMetadata(created.topicId)).toEqual(expected);
      const [row] = await db
        .select({ metadata: messages.metadata })
        .from(messages)
        .where(eq(messages.topicId, created.topicId));
      expect(row.metadata).toEqual({ heteroSessionId: id, operationId: 'op_foreign' });
      await db
        .update(agents)
        .set({ chatConfig: id === agentId ? { newTopicHarness: 'legacy' } : go })
        .where(eq(agents.id, id));
      const [updated] = await repo.importSessions({
        agentId: id,
        sessions: [{ ...session, sourceEndAt: '2026-10-04T05:00:00Z' }],
      });
      expect(updated.created).toBe(false);
      expect(await topicMetadata(updated.topicId)).toEqual({
        ...expected,
        heteroSourceEndAt: '2026-10-04T05:00:00Z',
      });
    }
  });
});
