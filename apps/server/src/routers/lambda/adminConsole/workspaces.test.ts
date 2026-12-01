// @vitest-environment node
import { MAX_RESOURCE_COLLABORATORS_PER_ADD } from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentHistoryJobs, devices, environments, users, workspaces } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { adminConsoleRouter } from './index';

const mocks = vi.hoisted(() => ({ getServerDB: vi.fn(), unenrollWorkspace: vi.fn() }));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: mocks.getServerDB }));
vi.mock('@/server/services/deviceGateway', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deviceGateway: { unenrollWorkspace: mocks.unenrollWorkspace },
}));

const serverDB: LobeChatDatabase = await getTestDB();
mocks.getServerDB.mockResolvedValue(serverDB);

const ids = {
  admin: 'admin-workspaces-admin',
  alice: 'admin-workspaces-alice',
  bob: 'admin-workspaces-bob',
};

const callerFor = (userId?: string) => adminConsoleRouter.createCaller({ userId } as never);
const admin = () => callerFor(ids.admin);

beforeEach(async () => {
  mocks.getServerDB.mockResolvedValue(serverDB);
  mocks.unenrollWorkspace.mockReset();
  mocks.unenrollWorkspace.mockResolvedValue({ success: true });

  // `environments` restricts both `users` and `workspaces`, so it goes first.
  await serverDB.delete(environments);
  await serverDB.delete(users);
  await serverDB.delete(agentHistoryJobs);
  await serverDB.delete(workspaces);
  await serverDB.insert(users).values([
    { email: 'admin@example.com', id: ids.admin, role: 'admin', username: 'admin' },
    { email: 'alice@example.com', fullName: 'Alice Zhang', id: ids.alice, username: 'alice' },
    { email: 'bob@example.com', id: ids.bob, username: 'bob' },
  ]);
});

afterEach(async () => {
  await serverDB.delete(environments);
  await serverDB.delete(users);
  await serverDB.delete(agentHistoryJobs);
  await serverDB.delete(workspaces);
});

describe('admin workspace management', () => {
  it('rejects a normal user', async () => {
    await expect(callerFor(ids.alice).listWorkspaces()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'ADMIN_REQUIRED',
    });
  });

  it('creates a workspace with the admin as owner, then lists it with counters', async () => {
    const created = await admin().createWorkspace({ name: 'Growth Team' });

    expect(created.slug).toBe('growth-team');

    const result = await admin().listWorkspaces({ q: 'Growth' });
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      deviceCount: 0,
      id: created.id,
      memberCount: 1,
      name: 'Growth Team',
    });

    const members = await admin().listWorkspaceMembers({ workspaceId: created.id });
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ role: 'owner', userId: ids.admin });
  });

  it('adds a member by email and refuses duplicates', async () => {
    const created = await admin().createWorkspace({ name: 'Ops Team' });

    await expect(
      admin().addWorkspaceMember({
        identity: 'alice@example.com',
        role: 'member',
        workspaceId: created.id,
      }),
    ).resolves.toMatchObject({ userId: ids.alice });

    await expect(
      admin().addWorkspaceMember({
        identity: 'alice',
        role: 'member',
        workspaceId: created.id,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', message: 'ALREADY_A_MEMBER' });

    await expect(
      admin().addWorkspaceMember({
        identity: 'nobody@example.com',
        role: 'member',
        workspaceId: created.id,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'USER_NOT_FOUND' });

    const members = await admin().listWorkspaceMembers({ workspaceId: created.id });
    expect(members.map((member) => member.userId).sort()).toEqual([ids.admin, ids.alice].sort());
  });

  it('treats the owner as read-only: no demotion, no removal', async () => {
    const created = await admin().createWorkspace({ name: 'Solo Team' });

    await expect(
      admin().updateWorkspaceMemberRole({
        role: 'member',
        userId: ids.admin,
        workspaceId: created.id,
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'OWNER_ROLE_IMMUTABLE' });

    await expect(
      admin().removeWorkspaceMember({ userId: ids.admin, workspaceId: created.id }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'OWNER_CANNOT_BE_REMOVED' });
  });

  it('promotes a member to admin and removes them', async () => {
    const created = await admin().createWorkspace({ name: 'Handover Team' });
    await admin().addWorkspaceMember({
      identity: 'bob',
      role: 'member',
      workspaceId: created.id,
    });

    await admin().updateWorkspaceMemberRole({
      role: 'admin',
      userId: ids.bob,
      workspaceId: created.id,
    });

    let members = await admin().listWorkspaceMembers({ workspaceId: created.id });
    expect(members.find((member) => member.userId === ids.bob)?.role).toBe('admin');

    await expect(
      admin().removeWorkspaceMember({ userId: ids.bob, workspaceId: created.id }),
    ).resolves.toMatchObject({ success: true });

    members = await admin().listWorkspaceMembers({ workspaceId: created.id });
    expect(members.map((member) => member.userId)).toEqual([ids.admin]);
  });

  it('offers non-members as picker candidates and drops members once added', async () => {
    const created = await admin().createWorkspace({ name: 'Hiring Team' });

    const before = await admin().searchWorkspaceMemberCandidates({ workspaceId: created.id });
    expect(before.map((candidate) => candidate.userId).sort()).toEqual([ids.alice, ids.bob]);

    await admin().addWorkspaceMembers({
      role: 'member',
      userIds: [ids.alice],
      workspaceId: created.id,
    });

    const after = await admin().searchWorkspaceMemberCandidates({ workspaceId: created.id });
    expect(after.map((candidate) => candidate.userId)).toEqual([ids.bob]);
  });

  it('fuzzy-matches candidates by name and email', async () => {
    const created = await admin().createWorkspace({ name: 'Search Team' });

    const byName = await admin().searchWorkspaceMemberCandidates({
      q: 'zhang',
      workspaceId: created.id,
    });
    expect(byName.map((candidate) => candidate.userId)).toEqual([ids.alice]);

    const byEmail = await admin().searchWorkspaceMemberCandidates({
      q: 'bob@example',
      workspaceId: created.id,
    });
    expect(byEmail.map((candidate) => candidate.userId)).toEqual([ids.bob]);
  });

  it('adds several members at once, de-duplicating and skipping the owner', async () => {
    const created = await admin().createWorkspace({ name: 'Batch Team' });

    const result = await admin().addWorkspaceMembers({
      role: 'admin',
      userIds: [ids.alice, ids.bob, ids.alice, ids.admin],
      workspaceId: created.id,
    });

    // 4 submitted ids: two unique new members, one duplicate and the owner.
    expect(result).toEqual({ added: 2, skipped: 2 });

    const members = await admin().listWorkspaceMembers({ workspaceId: created.id });
    expect(
      members
        .filter((member) => member.role === 'admin')
        .map((member) => member.userId)
        .sort(),
    ).toEqual([ids.alice, ids.bob]);
    // The owner keeps its own role; the requested role only applies to the adds.
    expect(members.find((member) => member.userId === ids.admin)?.role).toBe('owner');
  });

  it('refuses a batch that contains an existing member and adds nobody', async () => {
    const created = await admin().createWorkspace({ name: 'Race Team' });
    await admin().addWorkspaceMembers({
      role: 'member',
      userIds: [ids.alice],
      workspaceId: created.id,
    });

    await expect(
      admin().addWorkspaceMembers({
        role: 'member',
        userIds: [ids.bob, ids.alice],
        workspaceId: created.id,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', message: 'ALREADY_A_MEMBER' });

    // The refusal is total, so the valid id in the same batch is not added.
    const members = await admin().listWorkspaceMembers({ workspaceId: created.id });
    expect(members.map((member) => member.userId).sort()).toEqual([ids.admin, ids.alice]);
  });

  it('refuses a batch naming an unknown account', async () => {
    const created = await admin().createWorkspace({ name: 'Ghost Team' });

    await expect(
      admin().addWorkspaceMembers({
        role: 'member',
        userIds: [ids.bob, 'missing-user'],
        workspaceId: created.id,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'USER_NOT_FOUND' });

    const members = await admin().listWorkspaceMembers({ workspaceId: created.id });
    expect(members.map((member) => member.userId)).toEqual([ids.admin]);
  });

  it('caps a single batch at the shared collaborator limit', async () => {
    const created = await admin().createWorkspace({ name: 'Cap Team' });
    const tooMany = Array.from(
      { length: MAX_RESOURCE_COLLABORATORS_PER_ADD + 1 },
      (_, index) => `cap-user-${index}`,
    );

    await expect(
      admin().addWorkspaceMembers({ role: 'member', userIds: tooMany, workspaceId: created.id }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('renames a workspace and keeps its slug', async () => {
    const created = await admin().createWorkspace({ name: 'Old Name' });

    const renamed = await admin().renameWorkspace({
      name: 'New Name',
      workspaceId: created.id,
    });

    // The slug is the address of existing links and is deliberately untouched.
    expect(renamed).toEqual({ id: created.id, name: 'New Name', slug: created.slug });

    const listed = await admin().listWorkspaces({ q: 'New Name' });
    expect(listed.items[0]).toMatchObject({ id: created.id, name: 'New Name' });
  });

  it('reports a missing workspace instead of silently renaming nothing', async () => {
    await expect(
      admin().renameWorkspace({ name: 'Ghost', workspaceId: 'missing-workspace' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'WORKSPACE_NOT_FOUND' });
  });

  it('deletes a workspace, unenrolling each workspace device first', async () => {
    const created = await admin().createWorkspace({ name: 'Doomed Team' });
    await admin().addWorkspaceMember({
      identity: 'bob',
      role: 'member',
      workspaceId: created.id,
    });
    await serverDB.insert(devices).values([
      {
        deviceId: 'bob-laptop',
        identitySource: 'machine-id',
        userId: ids.bob,
        workspaceId: created.id,
      },
      {
        deviceId: 'carol-laptop',
        identitySource: 'machine-id',
        shareOrigin: 'admin',
        sharedByUserId: ids.admin,
        userId: ids.alice,
        workspaceId: created.id,
      },
    ]);

    const result = await admin().deleteWorkspace({ workspaceId: created.id });

    expect(result).toEqual({ removedDevices: 2, success: true });
    // Every row is an enrollment of the same workspace pool, so each one is
    // closed under the user it was enrolled with.
    expect(mocks.unenrollWorkspace).toHaveBeenCalledWith({
      deviceId: 'bob-laptop',
      userId: ids.bob,
      workspaceId: created.id,
    });
    expect(mocks.unenrollWorkspace).toHaveBeenCalledWith({
      deviceId: 'carol-laptop',
      userId: ids.alice,
      workspaceId: created.id,
    });

    expect(
      await serverDB.query.devices.findMany({
        where: (row, { eq }) => eq(row.workspaceId, created.id),
      }),
    ).toHaveLength(0);
    await expect(admin().listWorkspaceMembers({ workspaceId: created.id })).rejects.toMatchObject({
      message: 'WORKSPACE_NOT_FOUND',
    });
  });

  it('still deletes the workspace when the device cannot be reached', async () => {
    const created = await admin().createWorkspace({ name: 'Offline Team' });
    await serverDB.insert(devices).values({
      deviceId: 'offline-laptop',
      identitySource: 'machine-id',
      userId: ids.bob,
      workspaceId: created.id,
    });
    mocks.unenrollWorkspace.mockRejectedValue(new Error('device offline'));

    await expect(admin().deleteWorkspace({ workspaceId: created.id })).resolves.toMatchObject({
      success: true,
    });
    expect(
      await serverDB.query.devices.findMany({
        where: (row, { eq }) => eq(row.workspaceId, created.id),
      }),
    ).toHaveLength(0);
  });

  it('refuses to delete a workspace owned by somebody else', async () => {
    // WorkspaceModel.delete would remove 0 rows here; the console must say so
    // instead of reporting a success that changed nothing.
    await serverDB.insert(workspaces).values({
      id: 'alice-workspace',
      name: 'Alice Team',
      primaryOwnerId: ids.alice,
      slug: 'alice-team',
    });

    await expect(admin().deleteWorkspace({ workspaceId: 'alice-workspace' })).rejects.toMatchObject(
      { code: 'BAD_REQUEST', message: 'NOT_WORKSPACE_OWNER' },
    );

    expect(await serverDB.query.workspaces.findMany()).toHaveLength(1);
  });

  it('refuses to delete while an agent transfer still points at the workspace', async () => {
    const created = await admin().createWorkspace({ name: 'Transferring Team' });
    await serverDB.insert(devices).values({
      deviceId: 'busy-laptop',
      identitySource: 'machine-id',
      userId: ids.admin,
      workspaceId: created.id,
    });
    await serverDB.insert(agentHistoryJobs).values({
      agentIds: [],
      sessionIds: [],
      sourceUserId: ids.admin,
      sourceWorkspaceId: created.id,
      targetUserId: ids.bob,
      totalTopics: 1,
    });

    await expect(admin().deleteWorkspace({ workspaceId: created.id })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: 'AGENT_TRANSFER_PENDING_OWNER_DELETE',
    });

    // The refusal happens before anything mutates: the workspace and its
    // device enrollment both survive.
    expect(await serverDB.query.workspaces.findMany()).toHaveLength(1);
    expect(
      await serverDB.query.devices.findMany({
        where: (row, { eq }) => eq(row.workspaceId, created.id),
      }),
    ).toHaveLength(1);
    expect(mocks.unenrollWorkspace).not.toHaveBeenCalled();
  });

  it('refuses to delete a workspace that still owns run environments', async () => {
    const created = await admin().createWorkspace({ name: 'Environment Team' });
    await serverDB.insert(devices).values({
      deviceId: 'env-laptop',
      identitySource: 'machine-id',
      userId: ids.admin,
      workspaceId: created.id,
    });
    await serverDB.insert(environments).values({
      configuration: {},
      name: 'Build env',
      userId: ids.admin,
      workspaceId: created.id,
    });

    await expect(admin().deleteWorkspace({ workspaceId: created.id })).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: 'WORKSPACE_HAS_ENVIRONMENTS',
    });

    // `environments.workspace_id` is a restrict FK, so a late failure would
    // land after the device loop had already detached the machine.
    expect(mocks.unenrollWorkspace).not.toHaveBeenCalled();
    expect(
      await serverDB.query.devices.findMany({
        where: (row, { eq }) => eq(row.workspaceId, created.id),
      }),
    ).toHaveLength(1);
  });
});
