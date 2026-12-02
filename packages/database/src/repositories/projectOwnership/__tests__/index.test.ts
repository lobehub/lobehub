import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { deleteTestUsers } from '../../../core/testCleanup';
import { projects, users, workspaceMembers, workspaces } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ProjectRepository } from '../../project';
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
    ).resolves.toEqual({ id: projectId, userId: memberId });
    expect(await ownerOf(projectId)).toBe(memberId);
  });

  it('refuses a viewer or someone who left, and leaves the owner unchanged', async () => {
    const repo = new ProjectOwnershipRepository(serverDB, ownerId, workspaceId);
    await serverDB
      .update(workspaceMembers)
      .set({ role: 'viewer' })
      .where(eq(workspaceMembers.userId, memberId));
    await expect(repo.transfer(projectId, memberId)).resolves.toBeNull();
    await serverDB
      .update(workspaceMembers)
      .set({ deletedAt: new Date(), role: 'member' })
      .where(eq(workspaceMembers.userId, memberId));
    await expect(repo.transfer(projectId, memberId)).resolves.toBeNull();
    expect(await ownerOf(projectId)).toBe(ownerId);
  });

  it('does not touch a project outside the workspace or one the actor cannot see', async () => {
    const personal = await new ProjectRepository(serverDB, ownerId).create({
      identifier: 'MINE',
      name: 'Personal',
    });
    const repo = new ProjectOwnershipRepository(serverDB, ownerId, workspaceId);
    await expect(repo.transfer(personal.id, memberId)).resolves.toBeNull();

    await serverDB
      .update(projects)
      .set({ visibility: 'private' })
      .where(eq(projects.id, projectId));
    await expect(
      new ProjectOwnershipRepository(serverDB, memberId, workspaceId).transfer(projectId, memberId),
    ).resolves.toBeNull();
    expect(await ownerOf(projectId)).toBe(ownerId);
  });
});
