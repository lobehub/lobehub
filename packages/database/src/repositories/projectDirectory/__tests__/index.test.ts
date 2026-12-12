import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { EnvironmentModel } from '../../../models/environment';
import { ProjectWorkingDirectoryModel } from '../../../models/projectWorkingDirectory';
import { TopicModel } from '../../../models/topic';
import {
  agents,
  devices,
  environmentInstances,
  environments,
  projectEnvironments,
  projects,
  projectWorkingDirectories,
  topics,
  users,
  workspaces,
} from '../../../schemas';
import { ProjectEnvironmentRepository } from '../../projectEnvironment';
import { ProjectDirectoryRepository } from '../index';

const db = await getTestDB();
const userId = 'directory-repo-user';
const otherUserId = 'other-directory-repo-user';
const repo = new ProjectDirectoryRepository(db, userId);
const otherRepo = new ProjectDirectoryRepository(db, otherUserId);
const directoryModel = new ProjectWorkingDirectoryModel(db, userId);
const base = {
  deviceId: 'repo-device',
  name: 'Repo',
  path: '/work/repo',
  projectId: 'repo-project',
};

beforeEach(async () => {
  await db.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await db.insert(agents).values([
    { id: 'repo-agent', userId },
    { id: 'repo-coordinator', userId },
  ]);
  await db.insert(projects).values({
    coordinatorAgentId: 'repo-coordinator',
    id: base.projectId,
    identifier: 'REP',
    name: 'Repository project',
    userId,
  });
  await db
    .insert(devices)
    .values({ deviceId: base.deviceId, identitySource: 'fallback', platform: 'linux', userId });
});
afterEach(async () => {
  await db.delete(topics);
  await db.delete(projectWorkingDirectories);
  await db.delete(projectEnvironments);
  await db.delete(environmentInstances);
  await db.delete(environments);
  await db.delete(users);
});

describe('ProjectDirectoryRepository.bind', () => {
  it('links an ordinary folder and reuses the instance and project binding', async () => {
    const first = await repo.bind(base);
    const second = await repo.bind({ ...base, path: '/work/repo/' });
    expect(second.id).toBe(first.id);
    expect(await db.select().from(environmentInstances)).toHaveLength(1);
    expect(await db.select().from(environments)).toHaveLength(1);
    expect((await directoryModel.list())[0]).toMatchObject({
      configuration: {},
      path: '/work/repo',
      projectId: base.projectId,
    });
  });

  it('upgrades a legacy directory binding in place', async () => {
    const [device] = await db.select().from(devices);
    const [legacy] = await db
      .insert(projectWorkingDirectories)
      .values({
        projectId: base.projectId,
        deviceId: device.id,
        path: base.path,
        name: base.name,
        addedByUserId: userId,
      })
      .returning();
    const upgraded = await repo.bind(base);
    expect(upgraded.id).toBe(legacy.id);
    expect((await directoryModel.resolve(legacy.id)).instanceId).toBeTruthy();
  });

  it('records GitHub configuration and keeps the instance snapshot stable', async () => {
    const directory = await repo.bind({
      ...base,
      repositoryUrl: 'git@github.com:lobehub/lobehub.git',
    });
    const row = await directoryModel.resolve(directory.id);
    expect(row.configuration).toEqual(
      expect.objectContaining({
        sources: [{ kind: 'git', url: 'https://github.com/lobehub/lobehub' }],
      }),
    );
    await db
      .update(environments)
      .set({ configuration: {} })
      .where(eq(environments.id, row.environmentId));
    const [instance] = await db.select().from(environmentInstances);
    expect(instance.configurationSnapshot).toEqual(row.configuration);
    // Another checkout bound to the project adds its repository to the
    // project's one environment; the folder already built keeps its snapshot.
    await repo.bind({ ...base, repositoryUrl: 'https://github.com/other/repo' });
    const [environment] = await db
      .select()
      .from(environments)
      .where(eq(environments.id, row.environmentId));
    expect(environment.configuration.sources).toEqual([
      { kind: 'git', url: 'https://github.com/other/repo' },
    ]);
    const [unchanged] = await db.select().from(environmentInstances);
    expect(unchanged.configurationSnapshot).toEqual(row.configuration);
  });

  it('isolates devices even when their path matches', async () => {
    await db
      .insert(devices)
      .values({ deviceId: 'second-device', identitySource: 'fallback', userId });
    await repo.bind(base);
    await repo.bind({ ...base, deviceId: 'second-device' });
    expect(await directoryModel.list()).toHaveLength(2);
  });

  it('resolves the instance configuration snapshot, not later environment edits', async () => {
    const directory = await repo.bind({
      ...base,
      repositoryUrl: 'https://github.com/lobehub/lobehub',
    });
    const row = await directoryModel.resolve(directory.id);
    await db
      .update(environments)
      .set({ configuration: { sources: [{ kind: 'git', url: 'https://github.com/other/repo' }] } })
      .where(eq(environments.id, row.environmentId));
    expect((await directoryModel.resolve(directory.id)).configuration).toEqual(
      expect.objectContaining({
        sources: [{ kind: 'git', url: 'https://github.com/lobehub/lobehub' }],
      }),
    );
  });

  it('does not expose or change another user’s project or device', async () => {
    await repo.bind(base);
    await expect(otherRepo.bind(base)).rejects.toThrow('access denied');
    await db.insert(devices).values({
      deviceId: 'private-device',
      identitySource: 'fallback',
      userId: otherUserId,
    });
    await expect(repo.bind({ ...base, deviceId: 'private-device' })).rejects.toThrow();
  });

  it("binds every folder to the project's own environment", async () => {
    const own = await new ProjectEnvironmentRepository(db, userId).get(base.projectId);
    const first = await directoryModel.resolve((await repo.bind(base)).id);
    const second = await directoryModel.resolve(
      (await repo.bind({ ...base, name: 'Other', path: '/work/other' })).id,
    );
    expect(first.environmentId).toBe(own.id);
    expect(second.environmentId).toBe(own.id);
    // A standalone environment the client names is not linked in its place.
    const standalone = await new EnvironmentModel(db, userId).save({ name: 'Standalone' });
    const third = await repo.bind({
      ...base,
      environmentId: standalone.id,
      name: 'Third',
      path: '/work/third',
    });
    expect((await directoryModel.resolve(third.id)).environmentId).toBe(own.id);
    expect(
      await db
        .select()
        .from(projectEnvironments)
        .where(eq(projectEnvironments.projectId, base.projectId)),
    ).toEqual([expect.objectContaining({ environmentId: own.id })]);
  });

  it("refuses a folder another project's environment already built", async () => {
    await repo.bind(base);
    await db.insert(agents).values({ id: 'second-coordinator', userId });
    await db.insert(projects).values({
      coordinatorAgentId: 'second-coordinator',
      id: 'second-project',
      identifier: 'SEC',
      name: 'Second project',
      userId,
    });
    await expect(repo.bind({ ...base, projectId: 'second-project' })).rejects.toThrow(
      'belongs to another environment',
    );
  });

  it('rejects filing conversations for an agent fixed to another execution target', async () => {
    await db
      .update(agents)
      .set({
        agencyConfig: {
          boundDeviceId: 'other-device',
          executionTarget: 'device',
          executionTargetSelectionPolicy: 'fixed',
        },
      })
      .where(eq(agents.id, 'repo-agent'));
    await db.insert(topics).values({
      id: 'fixed-agent-topic',
      agentId: 'repo-agent',
      userId,
      metadata: { workingDirectory: base.path },
    });
    await expect(
      repo.bind({ ...base, agentId: 'repo-agent', topicIds: ['fixed-agent-topic'] }),
    ).rejects.toThrow('execution target');
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'fixed-agent-topic'));
    expect(topic.projectId).toBeNull();
  });

  it('files matching conversations and reports the ones it skips', async () => {
    await db.insert(projects).values({
      coordinatorAgentId: 'repo-coordinator',
      id: 'another-project',
      identifier: 'ANO',
      name: 'Another project',
      userId,
    });
    await db.insert(topics).values([
      { id: 'matching', agentId: 'repo-agent', userId, metadata: { workingDirectory: base.path } },
      { id: 'other-path', agentId: 'repo-agent', userId, metadata: { workingDirectory: '/other' } },
      {
        id: 'filed-elsewhere',
        agentId: 'repo-agent',
        projectId: 'another-project',
        userId,
        metadata: { workingDirectory: base.path },
      },
      {
        id: 'busy',
        agentId: 'repo-agent',
        status: 'running',
        userId,
        metadata: { workingDirectory: base.path },
      },
    ]);
    const directory = await repo.bind({
      ...base,
      agentId: 'repo-agent',
      topicIds: ['matching', 'other-path', 'filed-elsewhere', 'busy', 'missing'],
    });
    expect(directory.skippedTopics).toEqual(
      expect.arrayContaining([
        { id: 'other-path', reason: 'differentLocation' },
        { id: 'filed-elsewhere', reason: 'otherProject' },
        { id: 'busy', reason: 'running' },
        { id: 'missing', reason: 'notFound' },
      ]),
    );
    expect(directory.skippedTopics).toHaveLength(4);
    expect((await directoryModel.listTopics(directory.id)).map((t) => t.id)).toEqual(['matching']);
  });

  it('files every workspace member’s conversations in a shared agent’s directory', async () => {
    const workspaceId = 'bind-topic-ws';
    await db.insert(workspaces).values({
      id: workspaceId,
      name: 'Bind topic workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    await db.insert(agents).values([
      { id: 'ws-bind-coordinator', userId, workspaceId },
      { id: 'ws-shared-agent', userId, workspaceId },
    ]);
    await db.insert(projects).values({
      coordinatorAgentId: 'ws-bind-coordinator',
      id: 'ws-bind-project',
      identifier: 'WSB',
      name: 'Workspace bind project',
      userId: otherUserId,
      workspaceId,
    });
    await db.insert(devices).values({
      deviceId: 'ws-bind-device',
      identitySource: 'fallback',
      platform: 'linux',
      userId,
      visibility: 'public',
      workspaceId,
    });
    // One conversation per member in the same directory of a shared agent.
    await db.insert(topics).values([
      {
        id: 'creator-topic',
        agentId: 'ws-shared-agent',
        metadata: { boundDeviceId: 'ws-bind-device', workingDirectory: '/ws/repo' },
        userId,
        workspaceId,
      },
      {
        id: 'member-topic',
        agentId: 'ws-shared-agent',
        metadata: { workingDirectory: '/ws/repo' },
        userId: otherUserId,
        workspaceId,
      },
      // A share visitor's conversation is hidden from members and must not be filed.
      {
        id: 'visitor-topic',
        agentId: 'ws-shared-agent',
        metadata: { workingDirectory: '/ws/repo' },
        senderId: userId,
        userId,
        workspaceId,
      },
    ]);
    const memberRepo = new ProjectDirectoryRepository(db, otherUserId, workspaceId);
    const directory = await memberRepo.bind({
      agentId: 'ws-shared-agent',
      deviceId: 'ws-bind-device',
      name: 'Repo',
      path: '/ws/repo',
      projectId: 'ws-bind-project',
      topicIds: ['creator-topic', 'member-topic', 'visitor-topic'],
    });
    expect(directory.skippedTopics).toEqual([{ id: 'visitor-topic', reason: 'notFound' }]);
    const filed = await db.select().from(topics).where(eq(topics.projectId, 'ws-bind-project'));
    expect(filed.map((t) => [t.id, t.userId]).sort()).toEqual([
      ['creator-topic', userId],
      ['member-topic', otherUserId],
    ]);
  });
});

describe('ProjectDirectoryRepository.associateTopic', () => {
  it('associates an existing conversation without changing its agent or metadata', async () => {
    await db.insert(topics).values({
      id: 'existing',
      agentId: 'repo-agent',
      userId,
      metadata: { workingDirectory: undefined },
    });
    await repo.associateTopic(base.projectId, 'existing');
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'existing'));
    expect(topic).toMatchObject({
      projectId: base.projectId,
      agentId: 'repo-agent',
      metadata: {},
      projectWorkingDirectoryId: null,
    });
    await expect(otherRepo.associateTopic(base.projectId, 'existing')).rejects.toThrow(
      'access denied',
    );
  });

  it('refuses running topics and mismatched execution locations without partially changing ownership', async () => {
    const directory = await repo.bind(base);
    await db.insert(topics).values([
      { id: 'running', agentId: 'repo-agent', userId, status: 'running' },
      {
        id: 'different-path',
        agentId: 'repo-agent',
        userId,
        metadata: { workingDirectory: '/elsewhere' },
      },
    ]);
    await expect(repo.associateTopic(base.projectId, 'running')).rejects.toThrow('running');
    await expect(
      repo.associateTopic(base.projectId, 'different-path', directory.id),
    ).rejects.toThrow('existing device');
    expect((await db.select().from(topics)).every((t) => t.projectId === null)).toBe(true);
  });

  it('pins the topic to the directory device and path when associating with a directory', async () => {
    const directory = await repo.bind(base);
    await db.insert(topics).values({
      id: 'to-pin',
      agentId: 'repo-agent',
      userId,
      metadata: { workingDirectory: base.path },
    });
    await repo.associateTopic(base.projectId, 'to-pin', directory.id);
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'to-pin'));
    expect(topic).toMatchObject({
      projectId: base.projectId,
      projectWorkingDirectoryId: directory.id,
      metadata: {
        boundDeviceId: base.deviceId,
        workingDirectory: base.path,
        workingDirectoryConfig: { path: base.path },
      },
    });
  });

  it('accepts a non-canonical but equivalent topic path when associating', async () => {
    const directory = await repo.bind(base);
    await db.insert(topics).values({
      id: 'legacy-path',
      agentId: 'repo-agent',
      userId,
      metadata: { workingDirectory: '/work//repo/' },
    });
    await repo.associateTopic(base.projectId, 'legacy-path', directory.id);
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'legacy-path'));
    expect(topic.metadata).toMatchObject({
      boundDeviceId: base.deviceId,
      workingDirectory: base.path,
      workingDirectoryConfig: { path: base.path },
    });
  });
});

describe('ProjectDirectoryRepository.associateTopic in a workspace', () => {
  it('lets a member file a shared topic they did not create', async () => {
    const workspaceId = 'associate-topic-ws';
    await db.insert(workspaces).values({
      id: workspaceId,
      name: 'Associate topic workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    await db.insert(agents).values({ id: 'ws-assoc-coordinator', userId, workspaceId });
    await db.insert(projects).values({
      coordinatorAgentId: 'ws-assoc-coordinator',
      id: 'ws-assoc-project',
      identifier: 'WSA',
      name: 'Workspace associate project',
      userId: otherUserId,
      workspaceId,
    });
    await db.insert(topics).values({ id: 'ws-assoc-topic', userId, workspaceId });
    await new ProjectDirectoryRepository(db, otherUserId, workspaceId).associateTopic(
      'ws-assoc-project',
      'ws-assoc-topic',
    );
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'ws-assoc-topic'));
    expect(topic).toMatchObject({ projectId: 'ws-assoc-project', userId });
  });

  it('does not file a share visitor’s topic', async () => {
    const workspaceId = 'associate-visitor-ws';
    await db.insert(workspaces).values({
      id: workspaceId,
      name: 'Associate visitor workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    await db.insert(agents).values({ id: 'ws-visitor-coordinator', userId, workspaceId });
    await db.insert(projects).values({
      coordinatorAgentId: 'ws-visitor-coordinator',
      id: 'ws-visitor-project',
      identifier: 'WSV',
      name: 'Workspace visitor project',
      userId: otherUserId,
      workspaceId,
    });
    await db
      .insert(topics)
      .values({ id: 'ws-visitor-topic', senderId: userId, userId, workspaceId });
    await expect(
      new ProjectDirectoryRepository(db, otherUserId, workspaceId).associateTopic(
        'ws-visitor-project',
        'ws-visitor-topic',
      ),
    ).rejects.toThrow('not found');
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'ws-visitor-topic'));
    expect(topic.projectId).toBeNull();
  });
});

describe('ProjectDirectoryRepository.moveTopic', () => {
  const second = { ...base, deviceId: 'second-device', path: '/work/second' };
  const pinnedTopic = async (directoryId: string) => {
    await db.insert(topics).values({
      id: 'to-move',
      agentId: 'repo-agent',
      metadata: {
        boundDeviceId: base.deviceId,
        heteroSessionId: 'old-session',
        workingDirectory: base.path,
        workingDirectoryConfig: { path: base.path },
      },
      projectId: base.projectId,
      projectWorkingDirectoryId: directoryId,
      userId,
    });
  };
  beforeEach(async () => {
    await db
      .insert(devices)
      .values({ deviceId: second.deviceId, identitySource: 'fallback', platform: 'linux', userId });
  });

  it("moves a conversation to its project's directory on another device", async () => {
    const first = await repo.bind(base);
    const target = await repo.bind(second);
    await pinnedTopic(first.id);
    await repo.moveTopic('to-move', target.id);
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'to-move'));
    expect(topic.projectWorkingDirectoryId).toBe(target.id);
    expect(topic.metadata).toMatchObject({
      boundDeviceId: second.deviceId,
      workingDirectory: second.path,
      workingDirectoryConfig: { path: second.path },
    });
    // The CLI session lives on the old machine and cannot follow the move.
    expect(topic.metadata?.heteroSessionId).toBeUndefined();
  });

  it("refuses another project's directory and running conversations", async () => {
    const first = await repo.bind(base);
    await db.insert(agents).values({ id: 'other-coordinator', userId });
    await db.insert(projects).values({
      coordinatorAgentId: 'other-coordinator',
      id: 'other-project',
      identifier: 'OTH',
      name: 'Other project',
      userId,
    });
    const foreign = await repo.bind({
      ...second,
      path: '/work/foreign',
      projectId: 'other-project',
    });
    await pinnedTopic(first.id);
    await expect(repo.moveTopic('to-move', foreign.id)).rejects.toThrow();
    await db.update(topics).set({ status: 'running' }).where(eq(topics.id, 'to-move'));
    const target = await repo.bind(second);
    await expect(repo.moveTopic('to-move', target.id)).rejects.toThrow('running');
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'to-move'));
    expect(topic.projectWorkingDirectoryId).toBe(first.id);
  });

  it('refuses to move a topic while a turn holds its start reservation', async () => {
    const first = await repo.bind(base);
    const target = await repo.bind(second);
    await pinnedTopic(first.id);
    // A start reserved the topic but has not published `runningOperation` yet.
    await new TopicModel(db, userId).updateMetadata('to-move', {
      taskCallbackReservation: { messageId: 'msg-1', reservedAt: new Date().toISOString() },
    });
    await expect(repo.moveTopic('to-move', target.id)).rejects.toThrow('running');

    // An expired reservation is abandoned and no longer holds the topic.
    await new TopicModel(db, userId).updateMetadata('to-move', {
      taskCallbackReservation: {
        messageId: 'msg-1',
        reservedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      },
    });
    await repo.moveTopic('to-move', target.id);
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'to-move'));
    expect(topic.projectWorkingDirectoryId).toBe(target.id);
  });

  it('lets another workspace member move a shared topic they did not create', async () => {
    const workspaceId = 'move-topic-ws';
    await db.insert(workspaces).values({
      id: workspaceId,
      name: 'Move topic workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    await db.insert(agents).values({ id: 'ws-coordinator', userId, workspaceId });
    await db.insert(projects).values({
      coordinatorAgentId: 'ws-coordinator',
      id: 'ws-project',
      identifier: 'WSP',
      name: 'Workspace project',
      userId,
      workspaceId,
    });
    await db.insert(devices).values([
      // Workspace devices: the shared pool every member can run on.
      {
        deviceId: 'ws-device-a',
        identitySource: 'fallback',
        platform: 'linux',
        userId,
        visibility: 'public',
        workspaceId,
      },
      {
        deviceId: 'ws-device-b',
        identitySource: 'fallback',
        platform: 'linux',
        userId,
        visibility: 'public',
        workspaceId,
      },
    ]);
    const creatorRepo = new ProjectDirectoryRepository(db, userId, workspaceId);
    const memberRepo = new ProjectDirectoryRepository(db, otherUserId, workspaceId);
    const wsBase = { name: 'Repo', projectId: 'ws-project' };
    const first = await creatorRepo.bind({ ...wsBase, deviceId: 'ws-device-a', path: '/ws/a' });
    const target = await creatorRepo.bind({ ...wsBase, deviceId: 'ws-device-b', path: '/ws/b' });
    // Environments start private; a member reaches the project's directories
    // only once it is shared with the workspace.
    await db.update(environments).set({ visibility: 'public' });
    // Started by the creator; `topics.userId` records them, not an owner.
    await db.insert(topics).values({
      id: 'ws-topic',
      metadata: { boundDeviceId: 'ws-device-a', workingDirectory: '/ws/a' },
      projectId: 'ws-project',
      projectWorkingDirectoryId: first.id,
      userId,
      workspaceId,
    });
    await memberRepo.moveTopic('ws-topic', target.id);
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'ws-topic'));
    expect(topic).toMatchObject({
      metadata: { boundDeviceId: 'ws-device-b', workingDirectory: '/ws/b' },
      projectWorkingDirectoryId: target.id,
      userId,
    });
  });

  it('only moves conversations that run in a project directory', async () => {
    const target = await repo.bind(second);
    await db.insert(topics).values({ id: 'plain', agentId: 'repo-agent', userId });
    await expect(repo.moveTopic('plain', target.id)).rejects.toThrow(
      'not bound to a project directory',
    );
  });
});

describe('ProjectDirectoryRepository pending topic move', () => {
  const second = { ...base, deviceId: 'second-device', path: '/work/second' };
  const topicIn = async (directoryId: string | null, metadata: Record<string, unknown> = {}) => {
    await db.insert(topics).values({
      id: 'switching',
      agentId: 'repo-agent',
      metadata: {
        boundDeviceId: base.deviceId,
        heteroSessionId: 'old-session',
        workingDirectory: base.path,
        ...metadata,
      },
      projectId: base.projectId,
      projectWorkingDirectoryId: directoryId,
      status: 'running',
      userId,
    });
  };
  const read = async () => (await db.select().from(topics).where(eq(topics.id, 'switching')))[0];
  beforeEach(async () => {
    await db
      .insert(devices)
      .values({ deviceId: second.deviceId, identitySource: 'fallback', platform: 'linux', userId });
  });

  it('records the move while the turn that asked for it is still running', async () => {
    const first = await repo.bind(base);
    const target = await repo.bind(second);
    await topicIn(first.id);

    await repo.requestTopicMove('switching', target.id);

    const topic = await read();
    expect(topic.projectWorkingDirectoryId).toBe(first.id);
    expect(topic.metadata?.pendingProjectWorkingDirectoryId).toBe(target.id);
  });

  it('cancels a pending move when the current folder is chosen again', async () => {
    const first = await repo.bind(base);
    const target = await repo.bind(second);
    await topicIn(first.id, { pendingProjectWorkingDirectoryId: target.id });

    await repo.requestTopicMove('switching', first.id);

    expect((await read()).metadata?.pendingProjectWorkingDirectoryId).toBeUndefined();
  });

  it("refuses another project's folder", async () => {
    const first = await repo.bind(base);
    await db.insert(agents).values({ id: 'other-coordinator', userId });
    await db.insert(projects).values({
      coordinatorAgentId: 'other-coordinator',
      id: 'other-project',
      identifier: 'OTH',
      name: 'Other project',
      userId,
    });
    const foreign = await repo.bind({ ...second, projectId: 'other-project' });
    await topicIn(first.id);

    await expect(repo.requestTopicMove('switching', foreign.id)).rejects.toThrow();
    expect((await read()).metadata?.pendingProjectWorkingDirectoryId).toBeUndefined();
  });

  it('moves at the start of the next turn, under that turn’s own reservation', async () => {
    const first = await repo.bind(base);
    const target = await repo.bind(second);
    await topicIn(first.id, {
      pendingProjectWorkingDirectoryId: target.id,
      taskCallbackReservation: { messageId: 'next-turn', reservedAt: new Date().toISOString() },
    });
    await db.update(topics).set({ status: 'active' }).where(eq(topics.id, 'switching'));

    const moved = await repo.applyPendingTopicMove('switching');

    expect(moved?.projectWorkingDirectoryId).toBe(target.id);
    expect(moved?.metadata).toMatchObject({
      boundDeviceId: second.deviceId,
      workingDirectory: second.path,
    });
    expect(moved?.metadata?.pendingProjectWorkingDirectoryId).toBeUndefined();
    expect(moved?.metadata?.heteroSessionId).toBeUndefined();
  });

  it('moves a conversation from the cloud sandbox to a device folder', async () => {
    const target = await repo.bind(second);
    await topicIn(null, { pendingProjectWorkingDirectoryId: target.id });
    await db.update(topics).set({ status: 'active' }).where(eq(topics.id, 'switching'));

    expect((await repo.applyPendingTopicMove('switching'))?.projectWorkingDirectoryId).toBe(
      target.id,
    );
  });

  it('keeps the move pending while a run is still live on the topic', async () => {
    const first = await repo.bind(base);
    const target = await repo.bind(second);
    await topicIn(first.id, { pendingProjectWorkingDirectoryId: target.id });

    await repo.applyPendingTopicMove('switching');

    const topic = await read();
    expect(topic.projectWorkingDirectoryId).toBe(first.id);
    expect(topic.metadata?.pendingProjectWorkingDirectoryId).toBe(target.id);
  });

  it('drops a pending move whose folder was removed', async () => {
    const first = await repo.bind(base);
    const target = await repo.bind(second);
    await topicIn(first.id, { pendingProjectWorkingDirectoryId: target.id });
    await db.update(topics).set({ status: 'active' }).where(eq(topics.id, 'switching'));
    await repo.remove(base.projectId, target.id);

    const topic = await repo.applyPendingTopicMove('switching');

    expect(topic?.projectWorkingDirectoryId).toBe(first.id);
    expect(topic?.metadata?.pendingProjectWorkingDirectoryId).toBeUndefined();
  });

  it('records a personal-device move for the owner, replacing a pending folder move', async () => {
    const first = await repo.bind(base);
    const target = await repo.bind(second);
    await topicIn(first.id, { pendingProjectWorkingDirectoryId: target.id });

    await repo.requestTopicPersonalDeviceMove('switching', {
      deviceId: 'my-mbp',
      path: '/Users/me',
    });

    const topic = await read();
    expect(topic.projectWorkingDirectoryId).toBe(first.id);
    expect(topic.metadata?.pendingProjectWorkingDirectoryId).toBeUndefined();
    expect(topic.metadata?.pendingPersonalDeviceMove).toEqual({
      deviceId: 'my-mbp',
      path: '/Users/me',
      userId,
    });
  });

  it('moves to the personal device as a pinned binding without a project folder', async () => {
    const first = await repo.bind(base);
    await topicIn(first.id, {
      pendingPersonalDeviceMove: { deviceId: 'my-mbp', path: '/Users/me', userId },
    });
    await db.update(topics).set({ status: 'active' }).where(eq(topics.id, 'switching'));

    const moved = await repo.applyPendingTopicMove('switching');

    expect(moved?.projectWorkingDirectoryId).toBeNull();
    expect(moved?.metadata).toMatchObject({
      boundDeviceId: 'my-mbp',
      deviceBindingPinned: true,
      workingDirectory: '/Users/me',
    });
    expect(moved?.metadata?.pendingPersonalDeviceMove).toBeUndefined();
    expect(moved?.metadata?.heteroSessionId).toBeUndefined();
    // The folder is no project runner.
    expect(await directoryModel.list(base.projectId)).toHaveLength(1);
  });

  it("leaves a personal-device move for its owner's own turn", async () => {
    const first = await repo.bind(base);
    await topicIn(first.id, {
      pendingPersonalDeviceMove: { deviceId: 'my-mbp', path: '/Users/me', userId: 'someone-else' },
    });
    await db.update(topics).set({ status: 'active' }).where(eq(topics.id, 'switching'));

    const topic = await repo.applyPendingTopicMove('switching');

    expect(topic?.projectWorkingDirectoryId).toBe(first.id);
    expect(topic?.metadata?.pendingPersonalDeviceMove).toMatchObject({ userId: 'someone-else' });
  });

  it('a later switchRunner replaces a pending personal-device move', async () => {
    const first = await repo.bind(base);
    const target = await repo.bind(second);
    await topicIn(first.id, {
      pendingPersonalDeviceMove: { deviceId: 'my-mbp', path: '/Users/me', userId },
    });

    await repo.requestTopicMove('switching', target.id);

    const topic = await read();
    expect(topic.metadata?.pendingPersonalDeviceMove).toBeUndefined();
    expect(topic.metadata?.pendingProjectWorkingDirectoryId).toBe(target.id);
  });
});

describe('ProjectDirectoryRepository.remove', () => {
  const seedTopic = async (directoryId: string, patch: Partial<typeof topics.$inferInsert> = {}) =>
    db.insert(topics).values({
      id: 'remove-topic',
      projectId: base.projectId,
      projectWorkingDirectoryId: directoryId,
      title: 'Topic',
      userId,
      ...patch,
    });

  it('drops only the project link, keeping its instance and conversations', async () => {
    const directory = await repo.bind(base);
    await seedTopic(directory.id);

    await expect(repo.remove(base.projectId, directory.id)).resolves.toMatchObject({
      id: directory.id,
    });

    expect(await directoryModel.list(base.projectId)).toEqual([]);
    expect(await db.select().from(environmentInstances)).toHaveLength(1);
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'remove-topic'));
    expect(topic).toMatchObject({ projectId: base.projectId, projectWorkingDirectoryId: null });
  });

  it('lets the same location be bound again after removal', async () => {
    const directory = await repo.bind(base);
    await repo.remove(base.projectId, directory.id);

    const rebound = await repo.bind(base);

    expect(rebound.id).not.toBe(directory.id);
    expect(await directoryModel.list(base.projectId)).toHaveLength(1);
  });

  it('refuses while a conversation is running in the directory', async () => {
    const directory = await repo.bind(base);
    await seedTopic(directory.id, { status: 'running' });

    await expect(repo.remove(base.projectId, directory.id)).rejects.toThrow(
      'Wait for the running topics',
    );

    expect(await directoryModel.list(base.projectId)).toHaveLength(1);
  });

  it('refuses a caller who cannot manage the project', async () => {
    const directory = await repo.bind(base);

    await expect(otherRepo.remove(base.projectId, directory.id)).rejects.toThrow(
      'Project not found or access denied',
    );

    expect(await directoryModel.list(base.projectId)).toHaveLength(1);
  });

  it('does not remove a directory through another project', async () => {
    const directory = await repo.bind(base);
    await db.insert(projects).values({
      coordinatorAgentId: 'repo-coordinator',
      id: 'remove-other-project',
      identifier: 'OTH',
      name: 'Other project',
      userId,
    });

    await expect(repo.remove('remove-other-project', directory.id)).rejects.toThrow(
      'Project directory not found',
    );

    expect(await directoryModel.list(base.projectId)).toHaveLength(1);
  });
});

describe('ProjectDirectoryRepository.relocate', () => {
  const otherDevice = 'repo-device-2';
  const seedTopic = async (directoryId: string, patch: Partial<typeof topics.$inferInsert> = {}) =>
    db.insert(topics).values({
      agentId: 'repo-agent',
      id: 'relocate-topic',
      metadata: {
        boundDeviceId: base.deviceId,
        heteroSessionId: 'stale-session',
        workingDirectory: base.path,
      },
      projectId: base.projectId,
      projectWorkingDirectoryId: directoryId,
      title: 'Topic',
      userId,
      ...patch,
    });

  beforeEach(async () => {
    await db
      .insert(devices)
      .values({ deviceId: otherDevice, identitySource: 'fallback', platform: 'linux', userId });
  });

  it('moves the directory and its topics to the new location', async () => {
    const directory = await repo.bind(base);
    await seedTopic(directory.id);

    const moved = await repo.relocate({
      deviceId: otherDevice,
      id: directory.id,
      path: '/work/fixed/',
      projectId: base.projectId,
    });

    const rows = await directoryModel.list(base.projectId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      deviceId: otherDevice,
      environmentId: (await directoryModel.list())[0].environmentId,
      id: moved.id,
      path: '/work/fixed',
    });
    expect(moved.id).not.toBe(directory.id);
    const [topic] = await db.select().from(topics).where(eq(topics.id, 'relocate-topic'));
    expect(topic.projectWorkingDirectoryId).toBe(moved.id);
    expect(topic.metadata).toEqual({
      boundDeviceId: otherDevice,
      workingDirectory: '/work/fixed',
      workingDirectoryConfig: { path: '/work/fixed' },
    });
  });

  it('keeps everything in place when a topic is running there', async () => {
    const directory = await repo.bind(base);
    await seedTopic(directory.id, { status: 'running' });

    await expect(
      repo.relocate({
        deviceId: otherDevice,
        id: directory.id,
        path: '/work/fixed',
        projectId: base.projectId,
      }),
    ).rejects.toThrow('Wait for the running topics');

    expect(await directoryModel.list(base.projectId)).toMatchObject([
      { id: directory.id, path: base.path },
    ]);
  });

  it('refuses a topic bound after the caller was authorized', async () => {
    const directory = await repo.bind(base);
    await seedTopic(directory.id);

    await expect(
      repo.relocate({
        authorizedTopicIds: [],
        deviceId: otherDevice,
        id: directory.id,
        path: '/work/fixed',
        projectId: base.projectId,
      }),
    ).rejects.toThrow('The topics in this directory changed');

    expect(await directoryModel.list(base.projectId)).toMatchObject([{ id: directory.id }]);
  });

  it('refuses a move away from the device a topic agent is fixed to', async () => {
    const directory = await repo.bind(base);
    await db
      .update(agents)
      .set({
        agencyConfig: { boundDeviceId: base.deviceId, executionTargetSelectionPolicy: 'fixed' },
      })
      .where(eq(agents.id, 'repo-agent'));
    await seedTopic(directory.id);

    await expect(
      repo.relocate({
        deviceId: otherDevice,
        id: directory.id,
        path: '/work/fixed',
        projectId: base.projectId,
      }),
    ).rejects.toThrow('Agent cannot use this execution target');

    expect(await directoryModel.list(base.projectId)).toMatchObject([{ id: directory.id }]);
  });

  it('refuses a caller who cannot manage the project', async () => {
    const directory = await repo.bind(base);

    await expect(
      otherRepo.relocate({
        deviceId: otherDevice,
        id: directory.id,
        path: '/work/fixed',
        projectId: base.projectId,
      }),
    ).rejects.toThrow('Project not found or access denied');
  });
});

// The project's execution environments — its device folders and the cloud
// sandbox — in the order a new conversation tries them.
describe('ProjectDirectoryRepository execution order', () => {
  const order = async () => {
    const { sandbox } = await repo.executionOrder(base.projectId);
    const folders = await directoryModel.list(base.projectId);
    return [
      ...folders.map((folder) => ({ id: folder.path, sortOrder: folder.sortOrder })),
      {
        id: 'sandbox',
        sortOrder: sandbox,
      },
    ]
      .sort(
        (a, b) =>
          a.sortOrder - b.sortOrder || Number(a.id === 'sandbox') - Number(b.id === 'sandbox'),
      )
      .map((item) => item.id);
  };

  it('tries folders before the sandbox until anything is reordered', async () => {
    await repo.bind(base);
    await repo.bind({ ...base, path: '/work/second' });

    expect(await order()).toEqual(['/work/repo', '/work/second', 'sandbox']);
  });

  it('stores a reordered priority for folders and the sandbox', async () => {
    const first = await repo.bind(base);
    const second = await repo.bind({ ...base, path: '/work/second' });

    await repo.reorderExecutionEnvironments(base.projectId, ['sandbox', second.id, first.id]);

    expect(await order()).toEqual(['sandbox', '/work/second', '/work/repo']);
  });

  it('places a new folder before the sandbox when the sandbox is last', async () => {
    const first = await repo.bind(base);
    await repo.reorderExecutionEnvironments(base.projectId, [first.id, 'sandbox']);

    await repo.bind({ ...base, path: '/work/second' });

    expect(await order()).toEqual(['/work/repo', '/work/second', 'sandbox']);
  });

  it('places a new folder last when the sandbox was moved ahead of folders', async () => {
    const first = await repo.bind(base);
    await repo.reorderExecutionEnvironments(base.projectId, ['sandbox', first.id]);

    await repo.bind({ ...base, path: '/work/second' });

    expect(await order()).toEqual(['sandbox', '/work/repo', '/work/second']);
  });

  it("refuses an order naming a folder that is not this project's", async () => {
    await repo.bind(base);

    await expect(
      repo.reorderExecutionEnvironments(base.projectId, [
        'sandbox',
        '00000000-0000-0000-0000-000000000000',
      ]),
    ).rejects.toThrow('Unknown project directory');
  });

  it('refuses an order that leaves a runner out or names one twice', async () => {
    const first = await repo.bind(base);
    const second = await repo.bind({ ...base, path: '/work/second' });

    await expect(
      repo.reorderExecutionEnvironments(base.projectId, ['sandbox', second.id]),
    ).rejects.toThrow('exactly once');
    await expect(
      repo.reorderExecutionEnvironments(base.projectId, [second.id, first.id]),
    ).rejects.toThrow('exactly once');
    await expect(
      repo.reorderExecutionEnvironments(base.projectId, ['sandbox', first.id, first.id, second.id]),
    ).rejects.toThrow('exactly once');
    expect(await order()).toEqual(['/work/repo', '/work/second', 'sandbox']);
  });

  it('lets only someone who may change the project reorder it', async () => {
    const first = await repo.bind(base);

    await expect(
      otherRepo.reorderExecutionEnvironments(base.projectId, ['sandbox', first.id]),
    ).rejects.toThrow('Project not found or access denied');
  });
});
