import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { deleteTestUsers } from '../../core/testCleanup';
import { ProjectRepository } from '../../repositories/project';
import {
  agents,
  agentsToSessions,
  chatGroups,
  chatGroupsAgents,
  sessions,
  topics,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import type { CreateProjectInput } from '../project';
import { ProjectModel } from '../project';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'project-topic-visibility-user';
const otherUserId = 'project-topic-visibility-other-user';
let projectIdentifierSequence = 0;

const createProject = (repo: ProjectRepository, input: Omit<CreateProjectInput, 'identifier'>) =>
  repo.create({
    ...input,
    identifier: `V${String(++projectIdentifierSequence).padStart(5, '0')}`,
  });

describe('ProjectModel.listTopics visibility', () => {
  beforeEach(async () => {
    await deleteTestUsers(serverDB);
    await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  });

  afterEach(async () => {
    await deleteTestUsers(serverDB);
  });

  // The router's view guard refuses the whole list when one row follows a private agent or group
  // the caller cannot see, so the listing must leave those rows out itself.
  it("leaves another member's private-agent and private-group conversations out of a shared project", async () => {
    const workspaceId = 'project-topics-private-parent-workspace';
    await serverDB.insert(workspaces).values({
      id: workspaceId,
      name: 'Private parent workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    const project = await createProject(new ProjectRepository(serverDB, userId, workspaceId), {
      name: 'Shared',
      visibility: 'public',
    });
    const [sharedAgent, privateAgent] = await serverDB
      .insert(agents)
      .values([
        { title: 'Shared agent', userId, visibility: 'public', workspaceId },
        { title: 'Private agent', userId, visibility: 'private', workspaceId },
      ])
      .returning();
    const [privateGroup] = await serverDB
      .insert(chatGroups)
      .values({ title: 'Private group', userId, visibility: 'private', workspaceId })
      .returning();
    const topic = (id: string, values: Partial<typeof topics.$inferInsert>) => ({
      id,
      projectId: project.id,
      title: id,
      userId,
      workspaceId,
      ...values,
    });
    await serverDB.insert(topics).values([
      topic('shared-agent-topic', { agentId: sharedAgent.id }),
      topic('private-agent-topic', { agentId: privateAgent.id }),
      // A topic's own visibility decides over its agent's.
      topic('private-agent-public-topic', { agentId: privateAgent.id, visibility: 'public' }),
      topic('private-group-topic', { agentId: sharedAgent.id, groupId: privateGroup.id }),
      topic('agentless-topic', {}),
    ]);
    const ids = async (m: ProjectModel) =>
      (await m.listTopics(project.id)).map((row) => row.id).toSorted();

    expect(await ids(new ProjectModel(serverDB, otherUserId, workspaceId))).toEqual([
      'agentless-topic',
      'private-agent-public-topic',
      'shared-agent-topic',
    ]);
    expect(await ids(new ProjectModel(serverDB, userId, workspaceId))).toEqual([
      'agentless-topic',
      'private-agent-public-topic',
      'private-agent-topic',
      'private-group-topic',
      'shared-agent-topic',
    ]);
  });

  // A group made private keeps its virtual members public, and their topics carry no group id;
  // the guard still follows the member to its group, so the listing must too.
  it("leaves a virtual member's conversations out when its group is another member's private one", async () => {
    const workspaceId = 'project-topics-virtual-parent-workspace';
    await serverDB.insert(workspaces).values({
      id: workspaceId,
      name: 'Virtual parent workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    const project = await createProject(new ProjectRepository(serverDB, userId, workspaceId), {
      name: 'Shared',
      visibility: 'public',
    });
    const [virtualMember, linkedAgent] = await serverDB
      .insert(agents)
      .values([
        { title: 'Virtual member', userId, virtual: true, visibility: 'public', workspaceId },
        // A standalone agent linked into the group keeps its own access, as in the guard.
        { title: 'Linked agent', userId, visibility: 'public', workspaceId },
      ])
      .returning();
    const [privateGroup] = await serverDB
      .insert(chatGroups)
      .values({ title: 'Private group', userId, visibility: 'private', workspaceId })
      .returning();
    await serverDB.insert(chatGroupsAgents).values(
      [virtualMember, linkedAgent].map((agent) => ({
        agentId: agent.id,
        chatGroupId: privateGroup.id,
        userId,
        workspaceId,
      })),
    );
    await serverDB.insert(topics).values(
      [
        ['virtual-member-topic', virtualMember.id],
        ['linked-agent-topic', linkedAgent.id],
      ].map(([id, agentId]) => ({
        agentId,
        id,
        projectId: project.id,
        title: id,
        userId,
        workspaceId,
      })),
    );
    const ids = async (m: ProjectModel) =>
      (await m.listTopics(project.id)).map((row) => row.id).toSorted();

    expect(await ids(new ProjectModel(serverDB, otherUserId, workspaceId))).toEqual([
      'linked-agent-topic',
    ]);
    expect(await ids(new ProjectModel(serverDB, userId, workspaceId))).toEqual([
      'linked-agent-topic',
      'virtual-member-topic',
    ]);
  });

  // A legacy topic with only a session id is resolved to its agents through `agents_to_sessions`
  // by the guard, so the listing must resolve it the same way.
  it("leaves a legacy session-only conversation of another member's private agent out", async () => {
    const workspaceId = 'project-topics-session-parent-workspace';
    await serverDB.insert(workspaces).values({
      id: workspaceId,
      name: 'Session parent workspace',
      primaryOwnerId: userId,
      slug: workspaceId,
    });
    const project = await createProject(new ProjectRepository(serverDB, userId, workspaceId), {
      name: 'Shared',
      visibility: 'public',
    });
    const [sharedAgent, privateAgent] = await serverDB
      .insert(agents)
      .values([
        { title: 'Shared agent', userId, visibility: 'public', workspaceId },
        { title: 'Private agent', userId, visibility: 'private', workspaceId },
      ])
      .returning();
    const [sharedSession, privateSession] = await serverDB
      .insert(sessions)
      .values([
        { userId, workspaceId },
        { userId, workspaceId },
      ])
      .returning();
    await serverDB.insert(agentsToSessions).values([
      { agentId: sharedAgent.id, sessionId: sharedSession.id, userId, workspaceId },
      { agentId: privateAgent.id, sessionId: privateSession.id, userId, workspaceId },
    ]);
    await serverDB.insert(topics).values(
      [
        ['shared-session-topic', sharedSession.id],
        ['private-session-topic', privateSession.id],
      ].map(([id, sessionId]) => ({
        id,
        projectId: project.id,
        sessionId,
        title: id,
        userId,
        workspaceId,
      })),
    );
    const ids = async (m: ProjectModel) =>
      (await m.listTopics(project.id)).map((row) => row.id).toSorted();

    expect(await ids(new ProjectModel(serverDB, otherUserId, workspaceId))).toEqual([
      'shared-session-topic',
    ]);
    expect(await ids(new ProjectModel(serverDB, userId, workspaceId))).toEqual([
      'private-session-topic',
      'shared-session-topic',
    ]);
  });
});
