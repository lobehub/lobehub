// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users, workspaceAuditLogs, workspaceMembers, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { WorkspaceMemberModel } from '../workspaceMember';

const serverDB: LobeChatDatabase = await getTestDB();

const ownerId = 'wm-audits-cov-owner';
const adminId = 'wm-audits-cov-admin';
const memberId = 'wm-audits-cov-member';
const userIds = [ownerId, adminId, memberId];
const workspaceId = 'wm-audits-cov-ws';

const removedAt = new Date('2026-03-01T10:00:00.000Z');
const after = (ms: number) => new Date(removedAt.getTime() + ms);

beforeEach(async () => {
  // The workspace, its memberships and audit log cascade from the owning user.
  await serverDB.delete(users).where(inArray(users.id, userIds));
  await serverDB.insert(users).values(userIds.map((id) => ({ id })));
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'WS', primaryOwnerId: ownerId, slug: workspaceId });
  await serverDB.insert(workspaceMembers).values([
    { role: 'owner', userId: ownerId, workspaceId },
    { role: 'admin', userId: adminId, workspaceId },
    { deletedAt: removedAt, role: 'member', userId: memberId, workspaceId },
  ]);
});

afterEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, userIds));
});

describe('WorkspaceMemberModel.listRemovedMembers audit attribution', () => {
  it('attributes a removal to the newest of several audit entries describing it', async () => {
    // Two admins removed the member at the same moment; both requests logged it.
    await serverDB.insert(workspaceAuditLogs).values([
      {
        action: 'member.removed',
        createdAt: after(100),
        resourceId: memberId,
        resourceType: 'member',
        userId: adminId,
        workspaceId,
      },
      {
        action: 'member.removed',
        createdAt: after(400),
        resourceId: memberId,
        resourceType: 'member',
        userId: ownerId,
        workspaceId,
      },
    ]);

    const removed = await new WorkspaceMemberModel(serverDB, ownerId).listRemovedMembers(
      workspaceId,
    );

    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatchObject({
      reason: 'removed',
      removedAt,
      removedBy: ownerId,
      role: 'member',
      userId: memberId,
    });
  });

  it('reports a member who left even when an older removal entry also names them', async () => {
    await serverDB.insert(workspaceAuditLogs).values([
      {
        action: 'member.removed',
        createdAt: after(50),
        resourceId: memberId,
        resourceType: 'member',
        userId: adminId,
        workspaceId,
      },
      {
        action: 'member.left',
        createdAt: after(300),
        resourceId: memberId,
        resourceType: 'member',
        userId: memberId,
        workspaceId,
      },
    ]);

    const [row] = await new WorkspaceMemberModel(serverDB, ownerId).listRemovedMembers(workspaceId);

    expect(row).toMatchObject({ reason: 'left', removedBy: null, userId: memberId });
  });
});
