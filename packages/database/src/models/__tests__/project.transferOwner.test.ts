// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { deleteTestUsers } from '../../core/testCleanup';
import { projects, users, workspaceMembers, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { ProjectModel } from '../project';

const userId = 'transfer-owner-guard-user';
const otherUserId = 'transfer-owner-guard-other';

const serverDB: LobeChatDatabase = await getTestDB();

beforeEach(async () => {
  // Scoped to this file's own users: the cleanup cascades to their projects.
  await deleteTestUsers(serverDB, [userId, otherUserId]);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await deleteTestUsers(serverDB, [userId, otherUserId]);
  await serverDB.delete(workspaces).where(eq(workspaces.id, 'transfer-owner-workspace'));
});

describe('ProjectModel.transferOwner outside a workspace', () => {
  it('returns null when the project is not in the caller workspace', async () => {
    await serverDB.insert(workspaces).values({
      id: 'transfer-owner-workspace',
      name: 'W',
      primaryOwnerId: userId,
      slug: 'transfer-owner-ws',
    });

    await serverDB.insert(workspaceMembers).values([
      { role: 'owner', userId, workspaceId: 'transfer-owner-workspace' },
      { role: 'member', userId: otherUserId, workspaceId: 'transfer-owner-workspace' },
    ]);

    const workspaceModel = new ProjectModel(serverDB, userId, 'transfer-owner-workspace');
    await expect(workspaceModel.transferOwner('missing-project', otherUserId)).resolves.toBeNull();
  });

  it('returns null and keeps the creator when there is no workspace to hand over inside', async () => {
    await serverDB
      .insert(projects)
      .values({ id: 'transfer-owner-personal', name: 'Personal', userId });

    const personalModel = new ProjectModel(serverDB, userId);
    const result = await personalModel.transferOwner('transfer-owner-personal', otherUserId);

    expect(result).toBeNull();
    const [row] = await serverDB
      .select({ userId: projects.userId })
      .from(projects)
      .where(eq(projects.id, 'transfer-owner-personal'));
    expect(row.userId).toBe(userId);
  });
});
