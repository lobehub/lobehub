// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { workspaceRouter as workspaceStubRouter } from '@/business/server/lambda-routers/workspace';
import { getTestDB } from '@/database/core/getTestDB';
import { devices, users, workspaceMembers, workspaces } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { registryRouter } from './registry';
import { workspaceRouter } from './workspace';

// Membership is read through `getServerDB`, so the router runs against a real
// migrated PGlite database: the workspace rows the guard authorizes are the
// same rows `listDevices` then reads.
vi.mock('@/database/core/db-adaptor', async () => {
  const { getTestDB: openTestDB } = await import('@/database/core/getTestDB');
  return { getServerDB: () => openTestDB() };
});

const mocks = vi.hoisted(() => ({
  isAvailable: vi.fn(),
  queryDeviceList: vi.fn(),
  unenrollWorkspace: vi.fn(),
}));

vi.mock('@/business/server/managedDevice', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  managedDeviceProvider: { isAvailable: mocks.isAvailable },
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    queryDeviceList: mocks.queryDeviceList,
    unenrollWorkspace: mocks.unenrollWorkspace,
  },
}));

const ownerId = 'scope-owner';
const memberId = 'scope-member';
const viewerId = 'scope-viewer';
const outsiderId = 'scope-outsider';
const peerId = 'scope-peer';

const workspaceId = 'ws-scope-a';
const peerWorkspaceId = 'ws-scope-b';

const userIds = [ownerId, memberId, viewerId, outsiderId, peerId];
const workspaceIds = [workspaceId, peerWorkspaceId];

// Opened once, outside the hooks: the first call runs every migration, which is
// longer than a Vitest hook timeout.
const serverDB: LobeChatDatabase = await getTestDB();

const cleanup = async () => {
  await serverDB.delete(devices).where(inArray(devices.userId, userIds));
  await serverDB
    .delete(workspaceMembers)
    .where(inArray(workspaceMembers.workspaceId, workspaceIds));
  await serverDB.delete(workspaces).where(inArray(workspaces.id, workspaceIds));
  await serverDB.delete(users).where(inArray(users.id, userIds));
};

beforeEach(async () => {
  mocks.isAvailable.mockResolvedValue(false);
  mocks.queryDeviceList.mockResolvedValue([]);
  await cleanup();

  await serverDB
    .insert(users)
    .values(userIds.map((id) => ({ email: `${id}@example.com`, id, username: id })));

  await serverDB.insert(workspaces).values([
    { id: workspaceId, name: 'Scope A', primaryOwnerId: ownerId, slug: 'ws-scope-a' },
    { id: peerWorkspaceId, name: 'Scope B', primaryOwnerId: outsiderId, slug: 'ws-scope-b' },
  ]);

  await serverDB.insert(workspaceMembers).values([
    { role: 'owner', userId: ownerId, workspaceId },
    { role: 'member', userId: memberId, workspaceId },
    { role: 'viewer', userId: viewerId, workspaceId },
    // The outsider owns a DIFFERENT workspace and holds no row in this one.
    { role: 'owner', userId: outsiderId, workspaceId: peerWorkspaceId },
  ]);

  await serverDB.insert(devices).values([
    // Shared pool of workspace A.
    {
      deviceId: 'shared-device',
      identitySource: 'machine-id',
      userId: ownerId,
      visibility: 'public',
      workspaceId,
    },
    // Console-created share: public-only, enrolled under the device owner's
    // userId, and revocable only from the admin console.
    {
      deviceId: 'admin-shared-device',
      identitySource: 'machine-id',
      shareOrigin: 'admin',
      userId: ownerId,
      visibility: 'public',
      workspaceId,
    },
    // Another member's private machine: visible to its enroller only.
    {
      deviceId: 'peer-private-device',
      identitySource: 'machine-id',
      userId: memberId,
      visibility: 'private',
      workspaceId,
    },
    // The owner's personal machine, and workspace B's pool — neither belongs in
    // workspace A's list.
    { deviceId: 'owner-personal-device', identitySource: 'machine-id', userId: ownerId },
    {
      deviceId: 'peer-workspace-device',
      identitySource: 'machine-id',
      userId: outsiderId,
      visibility: 'public',
      workspaceId: peerWorkspaceId,
    },
  ]);
});

const deviceCaller = (ctx: Record<string, unknown>) => registryRouter.createCaller(ctx as never);
const workspaceCaller = (ctx: Record<string, unknown>) =>
  workspaceRouter.createCaller(ctx as never);
const workspaceStubCaller = (ctx: Record<string, unknown>) =>
  workspaceStubRouter.createCaller(ctx as never);

describe('X-Workspace-Id is a claim, not a credential', () => {
  it('refuses device.listDevices to a non-member carrying the workspace id', async () => {
    await expect(
      deviceCaller({ userId: outsiderId, workspaceId }).listDevices(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'NOT_A_WORKSPACE_MEMBER' });

    // The refusal happens before any data path runs: no gateway read, no rows.
    expect(mocks.queryDeviceList).not.toHaveBeenCalled();
  });

  it('exposes the refusal code so the client can explain it', async () => {
    await expect(
      deviceCaller({ userId: outsiderId, workspaceId }).listDevices(),
    ).rejects.toMatchObject({ cause: { data: { code: 'NOT_A_WORKSPACE_MEMBER' } } });
  });

  it('refuses device.workspace writes to a non-member', async () => {
    for (const call of [
      () =>
        workspaceCaller({ userId: outsiderId, workspaceId }).setWorkspaceDeviceVisibility({
          deviceId: 'shared-device',
          visibility: 'private',
        }),
      () =>
        workspaceCaller({ userId: outsiderId, workspaceId }).removeWorkspaceDevice({
          deviceId: 'shared-device',
        }),
      () => workspaceCaller({ userId: outsiderId, workspaceId }).mintWorkspaceConnectToken(),
    ]) {
      await expect(call()).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: 'NOT_A_WORKSPACE_MEMBER',
      });
    }

    // Nothing was removed or flipped by the refused calls.
    const rows = await serverDB.query.devices.findMany({
      where: inArray(devices.userId, [ownerId]),
    });
    expect(rows.find((row) => row.deviceId === 'shared-device')?.visibility).toBe('public');
  });

  it('refuses the workspace router to a non-member and keeps the member path working', async () => {
    await expect(
      workspaceStubCaller({ userId: outsiderId, workspaceId }).getSettings(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'NOT_A_WORKSPACE_MEMBER' });

    // `getById` runs on the personal-compatible builder as well.
    await expect(
      workspaceStubCaller({ userId: outsiderId, workspaceId }).getById(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await expect(
      workspaceStubCaller({ userId: memberId, workspaceId }).getSettings(),
    ).resolves.toEqual({});
  });

  it('keeps a personal request (no header) on the personal path', async () => {
    const rows = await deviceCaller({ userId: outsiderId }).listDevices();

    expect(rows.map((row) => row.deviceId)).toEqual([]);
    expect(rows.every((row) => row.scope === 'personal')).toBe(true);
  });
});

describe('a member sees the workspace pool, a viewer cannot write', () => {
  it('lists the shared device and the caller’s own private device only', async () => {
    const memberRows = await deviceCaller({ userId: memberId, workspaceId }).listDevices();

    expect(
      memberRows
        .filter((row) => row.scope === 'workspace')
        .map((row) => row.deviceId)
        .sort(),
    ).toEqual(['admin-shared-device', 'peer-private-device', 'shared-device']);
    // No personal row and no workspace-B device leaks into a workspace-A list.
    expect(memberRows.map((row) => row.deviceId)).not.toContain('owner-personal-device');
    expect(memberRows.map((row) => row.deviceId)).not.toContain('peer-workspace-device');
  });

  it('hides another member’s private device from a peer', async () => {
    const rows = await deviceCaller({ userId: ownerId, workspaceId }).listDevices();
    const workspaceIdsInList = rows.map((row) => row.deviceId);

    expect(workspaceIdsInList).toContain('shared-device');
    expect(workspaceIdsInList).not.toContain('peer-private-device');
  });

  it('marks a console-created share so the UI can badge it', async () => {
    const rows = await deviceCaller({ userId: memberId, workspaceId }).listDevices();
    const adminShare = rows.find((row) => row.deviceId === 'admin-shared-device');

    expect(adminShare).toMatchObject({
      scope: 'workspace',
      sharedByAdmin: true,
      visibility: 'public',
    });
  });

  it('refuses hide / remove / edit of a console-created share to every member', async () => {
    // The workspace owner is also this row's `userId` (the console enrolls
    // under the device owner's id), so without `assertNotAdminShare` the role
    // and enroller gates would both let the mutation through.
    for (const userId of [memberId, ownerId]) {
      await expect(
        workspaceCaller({ userId, workspaceId }).setWorkspaceDeviceVisibility({
          deviceId: 'admin-shared-device',
          visibility: 'private',
        }),
      ).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining('administrator'),
      });

      await expect(
        workspaceCaller({ userId, workspaceId }).removeWorkspaceDevice({
          deviceId: 'admin-shared-device',
        }),
      ).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining('administrator'),
      });

      await expect(
        workspaceCaller({ userId, workspaceId }).updateWorkspaceDevice({
          deviceId: 'admin-shared-device',
          friendlyName: 'renamed-by-member',
        }),
      ).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining('administrator'),
      });
    }

    // None of the refused calls changed the shared row.
    const rows = await serverDB.query.devices.findMany({
      where: inArray(devices.deviceId, ['admin-shared-device']),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ friendlyName: null, visibility: 'public' });
  });

  it('refuses a viewer write with a role-specific code', async () => {
    await expect(
      workspaceCaller({ userId: viewerId, workspaceId }).setWorkspaceDeviceVisibility({
        deviceId: 'shared-device',
        visibility: 'private',
      }),
    ).rejects.toMatchObject({
      cause: { data: { code: 'INSUFFICIENT_WORKSPACE_ROLE', requiredRole: 'member' } },
      code: 'FORBIDDEN',
    });
  });

  it('lets a member past the role gate (the device lookup is what fails)', async () => {
    await expect(
      workspaceCaller({ userId: memberId, workspaceId }).setWorkspaceDeviceVisibility({
        deviceId: 'missing-device',
        visibility: 'public',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
