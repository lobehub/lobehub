// @vitest-environment node
import { MAX_RESOURCE_COLLABORATORS_PER_ADD } from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { adminConsoleRouter } from './index';

const mocks = vi.hoisted(() => ({ getServerDB: vi.fn() }));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: mocks.getServerDB }));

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
  await serverDB.delete(users);
  await serverDB.insert(users).values([
    { email: 'admin@example.com', id: ids.admin, role: 'admin', username: 'admin' },
    { email: 'alice@example.com', fullName: 'Alice Zhang', id: ids.alice, username: 'alice' },
    { email: 'bob@example.com', id: ids.bob, username: 'bob' },
  ]);
});

afterEach(async () => {
  await serverDB.delete(users);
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
});
