// @vitest-environment node
import type { EnvironmentConfiguration } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agents,
  devices,
  environmentInstances,
  environments,
  projectEnvironments,
  projects,
  projectWorkingDirectories,
  users,
  workspaceMembers,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DeviceHasBoundDirectoriesError, DeviceModel } from '../device';
import { WorkspaceMemberModel } from '../workspaceMember';

const serverDB: LobeChatDatabase = await getTestDB();

const ownerId = 'devbound-owner';
const memberId = 'devbound-member';
const workspaceId = 'devbound-workspace';
const configuration: EnvironmentConfiguration = {
  sources: [{ kind: 'git', url: 'https://github.com/lobehub/lobehub.git' }],
};

const cleanup = async () => {
  await serverDB.delete(projectEnvironments);
  await serverDB.delete(environmentInstances);
  await serverDB.delete(environments);
  await serverDB.delete(users).where(inArray(users.id, [ownerId, memberId]));
};

/**
 * Bind a folder of `device` to a fresh project the way the project directory
 * flow does: an environment, a device instance of it, the project link with
 * that instance as its default, and the folder row.
 */
const bindFolder = async (
  device: { id: string },
  scope?: string,
  projectOptions: {
    name?: string;
    ownerId?: string;
    path?: string;
    visibility?: 'private' | 'public';
  } = {},
) => {
  const [environment] = await serverDB
    .insert(environments)
    .values({
      configuration,
      name: `Env ${device.id} ${projectOptions.path ?? ''}`,
      userId: ownerId,
      workspaceId: scope,
    })
    .returning();
  const [instance] = await serverDB
    .insert(environmentInstances)
    .values({
      configurationSnapshot: configuration,
      deviceId: device.id,
      environmentId: environment.id,
      kind: 'device',
      name: 'repo',
      workingDirectory: projectOptions.path ?? '/srv/repo',
    })
    .returning();
  const [agent] = await serverDB
    .insert(agents)
    .values({ userId: ownerId, virtual: true, workspaceId: scope })
    .returning();
  const [project] = await serverDB
    .insert(projects)
    .values({
      coordinatorAgentId: agent.id,
      identifier: `P${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      name: projectOptions.name ?? 'Project',
      userId: projectOptions.ownerId ?? ownerId,
      visibility: projectOptions.visibility,
      workspaceId: scope,
    })
    .returning();
  await serverDB.insert(projectEnvironments).values({
    defaultInstanceId: instance.id,
    environmentId: environment.id,
    projectId: project.id,
    workspaceId: scope,
  });
  const [directory] = await serverDB
    .insert(projectWorkingDirectories)
    .values({
      deviceId: device.id,
      name: 'repo',
      path: projectOptions.path ?? '/srv/repo',
      projectId: project.id,
      workspaceId: scope,
    })
    .returning();
  return { directory, environment, instance };
};

describe('removing a device that has a project folder bound to it', () => {
  beforeEach(async () => {
    await cleanup();
    await serverDB.insert(users).values([{ id: ownerId }, { id: memberId }]);
    await serverDB.insert(workspaces).values({
      id: workspaceId,
      name: 'devbound workspace',
      primaryOwnerId: ownerId,
      slug: 'devbound-workspace',
    });
  });

  afterEach(cleanup);

  const expectUnlinked = async (bound: Awaited<ReturnType<typeof bindFolder>>) => {
    expect(
      await serverDB
        .select()
        .from(environmentInstances)
        .where(eq(environmentInstances.id, bound.instance.id)),
    ).toHaveLength(0);
    const [link] = await serverDB
      .select()
      .from(projectEnvironments)
      .where(eq(projectEnvironments.environmentId, bound.environment.id));
    expect(link.defaultInstanceId).toBeNull();
    // The folder row and the environment itself survive the device.
    const [directory] = await serverDB
      .select()
      .from(projectWorkingDirectories)
      .where(eq(projectWorkingDirectories.id, bound.directory.id));
    expect(directory).toMatchObject({ deviceId: null, path: '/srv/repo' });
    expect(
      await serverDB.select().from(environments).where(eq(environments.id, bound.environment.id)),
    ).toHaveLength(1);
  };

  it('refuses to unbind without confirmation and leaves everything in place', async () => {
    const [device] = await serverDB
      .insert(devices)
      .values({
        deviceId: 'devbound-unconfirmed',
        identitySource: 'machine-id',
        userId: memberId,
        visibility: 'public',
        workspaceId,
      })
      .returning();
    const bound = await bindFolder(device, workspaceId);
    const model = new DeviceModel(serverDB, ownerId, workspaceId);

    await expect(model.deleteWorkspaceDevice('devbound-unconfirmed')).rejects.toBeInstanceOf(
      DeviceHasBoundDirectoriesError,
    );

    expect(await serverDB.select().from(devices).where(eq(devices.id, device.id))).toHaveLength(1);
    expect(
      await serverDB
        .select()
        .from(environmentInstances)
        .where(eq(environmentInstances.id, bound.instance.id)),
    ).toHaveLength(1);
    const [directory] = await serverDB
      .select()
      .from(projectWorkingDirectories)
      .where(eq(projectWorkingDirectories.id, bound.directory.id));
    expect(directory.deviceId).toBe(device.id);
  });

  it('removes a device without bound folders without asking', async () => {
    await serverDB
      .insert(devices)
      .values({ deviceId: 'devbound-free', identitySource: 'machine-id', userId: ownerId });

    const removed = await new DeviceModel(serverDB, ownerId).delete('devbound-free');

    expect(removed).toHaveLength(1);
  });

  it('lists bound folders, hiding other members’ private projects', async () => {
    const [device] = await serverDB
      .insert(devices)
      .values({
        deviceId: 'devbound-list',
        identitySource: 'machine-id',
        userId: memberId,
        visibility: 'public',
        workspaceId,
      })
      .returning();
    await bindFolder(device, workspaceId, {
      name: 'Shared app',
      path: '/srv/shared',
      visibility: 'public',
    });
    await bindFolder(device, workspaceId, {
      name: 'Member secret',
      ownerId: memberId,
      path: '/srv/secret',
      visibility: 'private',
    });
    await bindFolder(device, workspaceId, {
      name: 'Owner private',
      path: '/srv/owner',
      visibility: 'private',
    });

    const asOwner = await new DeviceModel(serverDB, ownerId, workspaceId).listBoundDirectories(
      'devbound-list',
      'workspace',
    );
    expect(asOwner.total).toBe(3);
    expect(asOwner.hiddenCount).toBe(1);
    expect(asOwner.directories.map((d) => d.projectName)).toEqual(['Owner private', 'Shared app']);
    expect(JSON.stringify(asOwner)).not.toContain('Member secret');

    // Wrong scope: the personal path cannot see a workspace row.
    expect(
      await new DeviceModel(serverDB, ownerId).listBoundDirectories('devbound-list', 'personal'),
    ).toEqual({ directories: [], hiddenCount: 0, total: 0 });
  });

  it('removes a workspace device instead of failing on the instance foreign key', async () => {
    const [device] = await serverDB
      .insert(devices)
      .values({
        deviceId: 'devbound-ws',
        identitySource: 'machine-id',
        userId: memberId,
        visibility: 'public',
        workspaceId,
      })
      .returning();
    const bound = await bindFolder(device, workspaceId);

    const removed = await new DeviceModel(serverDB, ownerId, workspaceId).deleteWorkspaceDevice(
      'devbound-ws',
      { unbindDirectories: true },
    );

    expect(removed).toHaveLength(1);
    expect(removed?.[0]).toMatchObject({ deviceId: 'devbound-ws', workspaceId });
    await expectUnlinked(bound);
  });

  it('removes a personal device with a bound folder', async () => {
    const [device] = await serverDB
      .insert(devices)
      .values({ deviceId: 'devbound-personal', identitySource: 'machine-id', userId: ownerId })
      .returning();
    const bound = await bindFolder(device);

    const removed = await new DeviceModel(serverDB, ownerId).delete('devbound-personal', {
      unbindDirectories: true,
    });

    expect(removed).toHaveLength(1);
    await expectUnlinked(bound);
  });

  it('leaves instances of other devices alone', async () => {
    const [target, other] = await serverDB
      .insert(devices)
      .values([
        { deviceId: 'devbound-a', identitySource: 'machine-id', userId: ownerId, workspaceId },
        { deviceId: 'devbound-b', identitySource: 'machine-id', userId: ownerId, workspaceId },
      ])
      .returning();
    await bindFolder(target, workspaceId);
    const kept = await bindFolder(other, workspaceId);

    await new DeviceModel(serverDB, ownerId, workspaceId).deleteWorkspaceDevice('devbound-a', {
      unbindDirectories: true,
    });

    expect(
      await serverDB
        .select()
        .from(environmentInstances)
        .where(eq(environmentInstances.id, kept.instance.id)),
    ).toHaveLength(1);
  });

  it('does not touch anything when the device is outside the scope', async () => {
    const [device] = await serverDB
      .insert(devices)
      .values({
        deviceId: 'devbound-elsewhere',
        identitySource: 'machine-id',
        userId: ownerId,
        workspaceId,
      })
      .returning();
    const bound = await bindFolder(device, workspaceId);

    // Personal scope cannot reach a workspace row.
    const removed = await new DeviceModel(serverDB, ownerId).delete('devbound-elsewhere', {
      unbindDirectories: true,
    });

    expect(removed).toHaveLength(0);
    expect(
      await serverDB
        .select()
        .from(environmentInstances)
        .where(eq(environmentInstances.id, bound.instance.id)),
    ).toHaveLength(1);
  });

  it('removes a departed member’s private device with a bound folder', async () => {
    await serverDB
      .insert(workspaceMembers)
      .values({ role: 'member', userId: memberId, workspaceId });
    const [device] = await serverDB
      .insert(devices)
      .values({
        deviceId: 'devbound-departed',
        identitySource: 'machine-id',
        userId: memberId,
        visibility: 'private',
        workspaceId,
      })
      .returning();
    const bound = await bindFolder(device, workspaceId);

    const { removedDeviceIds } = await new WorkspaceMemberModel(serverDB, ownerId).removeMember(
      workspaceId,
      memberId,
    );

    expect(removedDeviceIds).toEqual(['devbound-departed']);
    await expectUnlinked(bound);
  });
});
