import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import { ProjectModel } from '../../../models/project';
import {
  agents,
  devices,
  environmentInstances,
  environments,
  knowledgeBases,
  projectAgents,
  projectKnowledgeBases,
  projects,
  users,
  workspaceMembers,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ProjectRepository } from '../../project';
import { ProjectEnvironmentRepository } from '../../projectEnvironment';
import { ProjectOwnershipRepository } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();
const ownerId = 'project-ownership-owner';
const memberId = 'project-ownership-member';

describe('ProjectOwnershipRepository', () => {
  let workspaceId: string;
  let projectId: string;

  const ownerOf = async (id: string) =>
    (await serverDB.select().from(projects).where(eq(projects.id, id)))[0].userId;

  beforeEach(async () => {
    await deleteTestUsers(serverDB);
    await serverDB.insert(users).values([
      { email: 'owner@fieldnotes.app', id: ownerId },
      { email: 'member@fieldnotes.app', id: memberId },
    ]);
    const [workspace] = await serverDB
      .insert(workspaces)
      .values({ name: 'Fieldnotes', primaryOwnerId: ownerId, slug: 'fieldnotes-ownership' })
      .returning();
    workspaceId = workspace.id;
    await serverDB.insert(workspaceMembers).values([
      { role: 'owner', userId: ownerId, workspaceId },
      { role: 'member', userId: memberId, workspaceId },
    ]);
    projectId = (
      await new ProjectRepository(serverDB, ownerId, workspaceId).create({
        identifier: 'SITE',
        name: 'Fieldnotes',
      })
    ).id;
  });

  afterEach(async () => {
    await deleteTestUsers(serverDB);
  });

  it('hands a workspace project to an active member', async () => {
    await expect(
      new ProjectOwnershipRepository(serverDB, ownerId, workspaceId).transfer(projectId, memberId),
    ).resolves.toEqual({ project: { id: projectId, userId: memberId }, status: 'transferred' });
    expect(await ownerOf(projectId)).toBe(memberId);
  });

  it('refuses a viewer or someone who left, and leaves the owner unchanged', async () => {
    const repo = new ProjectOwnershipRepository(serverDB, ownerId, workspaceId);
    await serverDB
      .update(workspaceMembers)
      .set({ role: 'viewer' })
      .where(eq(workspaceMembers.userId, memberId));
    await expect(repo.transfer(projectId, memberId)).resolves.toEqual({
      status: 'recipientCannotOwn',
    });
    await serverDB
      .update(workspaceMembers)
      .set({ deletedAt: new Date(), role: 'member' })
      .where(eq(workspaceMembers.userId, memberId));
    await expect(repo.transfer(projectId, memberId)).resolves.toEqual({
      status: 'recipientCannotOwn',
    });
    expect(await ownerOf(projectId)).toBe(ownerId);
  });

  it('does not touch a project outside the workspace', async () => {
    const personal = await new ProjectRepository(serverDB, ownerId).create({
      identifier: 'MINE',
      name: 'Personal',
    });
    const repo = new ProjectOwnershipRepository(serverDB, ownerId, workspaceId);
    await expect(repo.transfer(personal.id, memberId)).resolves.toEqual({ status: 'notFound' });
  });

  // The service checks visibility first; the locked re-check covers a change made in between.
  it('refuses a project that has turned private, even for its creator', async () => {
    await serverDB
      .update(projects)
      .set({ visibility: 'private' })
      .where(eq(projects.id, projectId));
    await expect(
      new ProjectOwnershipRepository(serverDB, ownerId, workspaceId).transfer(projectId, memberId),
    ).resolves.toEqual({ status: 'privateBindings' });
    expect(await ownerOf(projectId)).toBe(ownerId);
  });

  it('hands over the project environment, so a built one stays manageable after deletion', async () => {
    const [project] = await serverDB.select().from(projects).where(eq(projects.id, projectId));
    const environment = await ProjectEnvironmentRepository.ensure(serverDB, project);
    const [device] = await serverDB
      .insert(devices)
      .values({
        deviceId: 'ownership-device',
        identitySource: 'fallback',
        platform: 'linux',
        userId: ownerId,
      })
      .returning();
    await serverDB.insert(environmentInstances).values({
      configurationSnapshot: {},
      deviceId: device.id,
      environmentId: environment.id,
      kind: 'device',
      name: 'built',
      workingDirectory: '/work/built',
    });

    await new ProjectOwnershipRepository(serverDB, ownerId, workspaceId).transfer(
      projectId,
      memberId,
    );
    await new ProjectModel(serverDB, memberId, workspaceId).delete(projectId);

    const [kept] = await serverDB
      .select()
      .from(environments)
      .where(eq(environments.id, environment.id));
    expect(kept).toMatchObject({ projectId: null, userId: memberId });
  });

  // Making a project public does not re-check what it binds, so the transfer does.
  it('refuses while the main agent, a bound agent or a knowledge base is private', async () => {
    const repo = new ProjectOwnershipRepository(serverDB, ownerId, workspaceId);
    const [project] = await serverDB.select().from(projects).where(eq(projects.id, projectId));
    const setCoordinator = (visibility: 'private' | 'public') =>
      serverDB.update(agents).set({ visibility }).where(eq(agents.id, project.coordinatorAgentId!));

    await setCoordinator('private');
    await expect(repo.transfer(projectId, memberId)).resolves.toEqual({
      status: 'privateBindings',
    });
    await setCoordinator('public');

    const [agent] = await serverDB
      .insert(agents)
      .values({ title: 'Helper', userId: ownerId, visibility: 'private', workspaceId })
      .returning();
    await serverDB.insert(projectAgents).values({ agentId: agent.id, projectId, workspaceId });
    await expect(repo.transfer(projectId, memberId)).resolves.toEqual({
      status: 'privateBindings',
    });
    await serverDB.delete(projectAgents).where(eq(projectAgents.agentId, agent.id));

    const [knowledgeBase] = await serverDB
      .insert(knowledgeBases)
      .values({ name: 'Notes', userId: ownerId, visibility: 'private', workspaceId })
      .returning();
    await serverDB
      .insert(projectKnowledgeBases)
      .values({ knowledgeBaseId: knowledgeBase.id, projectId, workspaceId });
    await expect(repo.transfer(projectId, memberId)).resolves.toEqual({
      status: 'privateBindings',
    });
    expect(await ownerOf(projectId)).toBe(ownerId);
  });
});
