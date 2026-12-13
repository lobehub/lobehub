import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { deleteTestUsers } from '../../core/testCleanup';
import { ProjectRepository } from '../../repositories/project';
import { agents, chatGroups, topics, users, workspaces } from '../../schemas';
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
});
