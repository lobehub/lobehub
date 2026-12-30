// @vitest-environment node
import type { EnvironmentConfiguration } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agents,
  devices,
  environmentInstances,
  environments,
  projectEnvironments,
  projects,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { DeviceDeletionRepository } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'device-delete-test-user';
const wsId = 'device-delete-test-ws';

const configuration: EnvironmentConfiguration = {
  sources: [{ kind: 'git', url: 'https://github.com/lobehub/lobehub.git' }],
};

beforeEach(async () => {
  await serverDB.delete(projectEnvironments);
  await serverDB.delete(environmentInstances);
  await serverDB.delete(environments);
  await serverDB.delete(devices);
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB
    .insert(workspaces)
    .values({ id: wsId, name: 'WS', primaryOwnerId: userId, slug: wsId });
});

/** A device with a project folder bound on it: an instance, picked as a project's default. */
const seedDeviceWithInstance = async (device: typeof devices.$inferInsert) => {
  const [row] = await serverDB.insert(devices).values(device).returning();
  const [environment] = await serverDB
    .insert(environments)
    .values({ configuration, name: 'Dev', userId, workspaceId: device.workspaceId })
    .returning();
  const [instance] = await serverDB
    .insert(environmentInstances)
    .values({
      configurationSnapshot: configuration,
      deviceId: row.id,
      environmentId: environment.id,
      kind: 'device',
      name: 'Folder',
      workingDirectory: '/Users/me/project',
    })
    .returning();
  const [agent] = await serverDB.insert(agents).values({ userId, virtual: true }).returning();
  const [project] = await serverDB
    .insert(projects)
    .values({
      coordinatorAgentId: agent.id,
      identifier: 'PRJ',
      name: 'Project',
      userId,
      workspaceId: device.workspaceId,
    })
    .returning();
  const [link] = await serverDB
    .insert(projectEnvironments)
    .values({
      defaultInstanceId: instance.id,
      environmentId: environment.id,
      projectId: project.id,
    })
    .returning();
  return { environment, instance, link };
};

describe('DeviceDeletionRepository', () => {
  it('removes a personal device and the instances bound to it', async () => {
    const { environment, link } = await seedDeviceWithInstance({
      deviceId: 'dev-1',
      identitySource: 'machine-id',
      userId,
    });

    const removed = await new DeviceDeletionRepository(serverDB, userId).deletePersonalDevice(
      'dev-1',
    );

    expect(removed.map((row) => row.deviceId)).toEqual(['dev-1']);
    expect(await serverDB.select().from(environmentInstances)).toEqual([]);
    const [kept] = await serverDB
      .select()
      .from(projectEnvironments)
      .where(eq(projectEnvironments.id, link.id));
    expect(kept.defaultInstanceId).toBeNull();
    expect(
      await serverDB.select().from(environments).where(eq(environments.id, environment.id)),
    ).toHaveLength(1);
  });

  it('removes a workspace device and the instances bound to it', async () => {
    await seedDeviceWithInstance({
      deviceId: 'wdev',
      identitySource: 'machine-id',
      userId,
      workspaceId: wsId,
    });

    const removed = await new DeviceDeletionRepository(
      serverDB,
      userId,
      wsId,
    ).deleteWorkspaceDevice('wdev');

    expect(removed?.map((row) => row.deviceId)).toEqual(['wdev']);
    expect(await serverDB.select().from(environmentInstances)).toEqual([]);
    expect(await serverDB.select().from(devices)).toEqual([]);
  });

  it('leaves other devices and their instances alone', async () => {
    await seedDeviceWithInstance({ deviceId: 'keep', identitySource: 'machine-id', userId });

    const removed = await new DeviceDeletionRepository(serverDB, userId).deletePersonalDevice(
      'missing',
    );

    expect(removed).toEqual([]);
    expect(await serverDB.select().from(environmentInstances)).toHaveLength(1);
    expect(await serverDB.select().from(devices)).toHaveLength(1);
  });
});
