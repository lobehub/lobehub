// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agentDevicePools,
  agentOperations,
  agents,
  devices,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentDevicePoolModel } from '../agentDevicePool';
import { UserModel } from '../user';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'device-pool-admin';
const teammateId = 'device-pool-teammate';
const workspaceId = 'device-pool-workspace';

let seq = 0;
const insertDevice = async (values: Partial<typeof devices.$inferInsert> = {}) => {
  seq += 1;
  const [row] = await serverDB
    .insert(devices)
    .values({ deviceId: `device-${seq}`, identitySource: 'machine-id', userId, ...values })
    .returning();
  return row;
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: teammateId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Device Pool Workspace',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentDevicePoolModel', () => {
  it('shares a workspace pool with every member and hides it from personal scope', async () => {
    const admin = new AgentDevicePoolModel(serverDB, userId, workspaceId);
    const pool = await admin.create({ name: 'Team machines' });
    expect(pool).toMatchObject({ userId, workspaceId });

    const teammate = new AgentDevicePoolModel(serverDB, teammateId, workspaceId);
    expect((await teammate.list()).map((p) => p.id)).toEqual([pool.id]);
    expect(await teammate.findById(pool.id)).toMatchObject({ id: pool.id, members: [] });

    const personal = new AgentDevicePoolModel(serverDB, userId);
    expect(await personal.list()).toEqual([]);
    expect(await personal.findById(pool.id)).toBeNull();
    expect(await personal.delete(pool.id)).toBe(false);
  });

  it('keeps a personal pool to its owner and admits only their personal devices', async () => {
    const mine = new AgentDevicePoolModel(serverDB, userId);
    const pool = await mine.create({ description: 'My laptops', name: 'Mine' });
    expect(pool.workspaceId).toBeNull();

    const laptop = await insertDevice();
    const desktop = await insertDevice();
    const theirs = await insertDevice({ userId: teammateId });
    const enrolled = await insertDevice({ visibility: 'public', workspaceId });

    expect(await mine.setMember(pool.id, laptop.id)).toMatchObject({ deviceId: laptop.id });
    expect(await mine.setMember(pool.id, desktop.id, { priority: 1 })).toBeDefined();
    // Another user's device and a workspace device are outside personal scope.
    expect(await mine.setMember(pool.id, theirs.id)).toBeUndefined();
    expect(await mine.setMember(pool.id, enrolled.id)).toBeUndefined();
    expect((await mine.listMembers(pool.id)).map((m) => m.deviceId)).toEqual([
      laptop.id,
      desktop.id,
    ]);

    const other = new AgentDevicePoolModel(serverDB, teammateId);
    expect(await other.list()).toEqual([]);
    expect(await other.setMember(pool.id, theirs.id)).toBeUndefined();
  });

  it('admits only shared workspace devices into a workspace pool', async () => {
    const admin = new AgentDevicePoolModel(serverDB, userId, workspaceId);
    const pool = await admin.create({ name: 'Team machines' });

    const shared = await insertDevice({ visibility: 'public', workspaceId });
    const privateOwn = await insertDevice({ visibility: 'private', workspaceId });
    const personal = await insertDevice();

    expect(await admin.setMember(pool.id, shared.id)).toMatchObject({ workspaceId });
    expect(await admin.setMember(pool.id, privateOwn.id)).toBeUndefined();
    expect(await admin.setMember(pool.id, personal.id)).toBeUndefined();
    expect((await admin.listMembers(pool.id)).map((m) => m.deviceId)).toEqual([shared.id]);
  });

  it('upserts priority and paused, orders by priority, and removes a member', async () => {
    const model = new AgentDevicePoolModel(serverDB, userId, workspaceId);
    const pool = await model.create({ name: 'Team machines' });
    const first = await insertDevice({ visibility: 'public', workspaceId });
    const second = await insertDevice({ visibility: 'public', workspaceId });

    await model.setMember(pool.id, first.id, { priority: 5 });
    await model.setMember(pool.id, second.id, { priority: 1 });
    expect((await model.listMembers(pool.id)).map((m) => m.deviceId)).toEqual([
      second.id,
      first.id,
    ]);

    // An upsert only changes the fields it names.
    expect(await model.setMember(pool.id, first.id, { paused: true })).toMatchObject({
      paused: true,
      priority: 5,
    });
    expect(await model.setMember(pool.id, first.id, { priority: 0 })).toMatchObject({
      paused: true,
      priority: 0,
    });

    // By member row: refused for another pool's id, then removed.
    const [secondMember] = (await model.listMembers(pool.id)).filter(
      (m) => m.deviceId === second.id,
    );
    const other = await model.create({ name: 'Other' });
    expect(await model.removeMemberById(other.id, secondMember.id)).toBe(false);
    expect(
      await new AgentDevicePoolModel(serverDB, userId).removeMemberById(pool.id, secondMember.id),
    ).toBe(false);
    expect(await model.removeMemberById(pool.id, secondMember.id)).toBe(true);
    await model.setMember(pool.id, second.id, { priority: 1 });

    expect(await model.removeMember(pool.id, first.id)).toBe(true);
    expect(await model.removeMember(pool.id, first.id)).toBe(false);
    expect((await model.listMembers(pool.id)).map((m) => m.deviceId)).toEqual([second.id]);
  });

  it('drops a device from its pools when the device is deleted', async () => {
    const model = new AgentDevicePoolModel(serverDB, userId, workspaceId);
    const pool = await model.create({ name: 'Team machines' });
    const device = await insertDevice({ visibility: 'public', workspaceId });
    await model.setMember(pool.id, device.id);

    await serverDB.delete(devices);
    expect(await model.listMembers(pool.id)).toEqual([]);
    expect(await model.findById(pool.id)).toMatchObject({ members: [] });
  });

  it('updates and deletes a pool, cascading its members', async () => {
    const model = new AgentDevicePoolModel(serverDB, userId, workspaceId);
    const pool = await model.create({ name: 'Draft' });
    const device = await insertDevice({ visibility: 'public', workspaceId });
    await model.setMember(pool.id, device.id);

    expect(await model.update(pool.id, { description: 'Shared', name: 'Renamed' })).toMatchObject({
      description: 'Shared',
      name: 'Renamed',
    });

    expect(await model.delete(pool.id)).toBe(true);
    expect(await model.list()).toEqual([]);
    expect(await model.listMembers(pool.id)).toEqual([]);
  });

  it('reorders members into consecutive priorities, keeping unnamed ones after', async () => {
    const model = new AgentDevicePoolModel(serverDB, userId, workspaceId);
    const pool = await model.create({ name: 'Team machines' });
    const [a, b, c] = await Promise.all(
      [0, 1, 2].map(() => insertDevice({ visibility: 'public', workspaceId })),
    );
    await model.setMember(pool.id, a.id, { paused: true, priority: 4 });
    await model.setMember(pool.id, b.id, { priority: 0 });
    await model.setMember(pool.id, c.id, { priority: 9 });

    const reordered = await model.reorderMembers(pool.id, [
      c.id,
      a.id,
      '00000000-0000-0000-0000-000000000000',
    ]);
    expect(reordered?.map((m) => [m.deviceId, m.priority])).toEqual([
      [c.id, 0],
      [a.id, 1],
      [b.id, 2],
    ]);
    expect(reordered?.[1]).toMatchObject({ paused: true });

    // A pool outside the scope is refused and left alone.
    const personal = new AgentDevicePoolModel(serverDB, userId);
    expect(await personal.reorderMembers(pool.id, [b.id])).toBeUndefined();
    expect((await model.listMembers(pool.id)).map((m) => m.priority)).toEqual([0, 1, 2]);
  });

  it('lists the agents bound to each pool, counting other members’ private ones', async () => {
    const admin = new AgentDevicePoolModel(serverDB, userId, workspaceId);
    const pool = await admin.create({ name: 'Team machines' });
    const other = await admin.create({ name: 'Other machines' });
    const bound = (devicePoolId: string) => ({ agencyConfig: { devicePoolId } });

    await serverDB.insert(agents).values([
      { ...bound(pool.id), id: 'dp-public', title: 'Bot', userId: teammateId, workspaceId },
      {
        ...bound(pool.id),
        id: 'dp-own-private',
        title: 'Mine',
        userId,
        visibility: 'private',
        workspaceId,
      },
      {
        ...bound(pool.id),
        id: 'dp-other-private',
        title: 'Theirs',
        userId: teammateId,
        visibility: 'private',
        workspaceId,
      },
      { ...bound(pool.id), id: 'dp-trashed', isDeleted: true, title: 'Trash', userId, workspaceId },
      { ...bound(pool.id), id: 'dp-personal', title: 'Personal', userId },
      { ...bound(other.id), id: 'dp-elsewhere', title: 'Elsewhere', userId, workspaceId },
      { id: 'dp-unbound', title: 'Unbound', userId, workspaceId },
    ]);

    const bindings = await admin.listBindings([pool.id, other.id]);
    expect(bindings[pool.id].agents.map((a) => a.id).sort()).toEqual([
      'dp-own-private',
      'dp-public',
    ]);
    expect(bindings[pool.id].hiddenCount).toBe(1);
    expect(bindings[other.id]).toEqual({
      agents: [expect.objectContaining({ id: 'dp-elsewhere' })],
      hiddenCount: 0,
    });
    expect(await admin.listBindings([])).toEqual({});
  });

  it('deletes personal pools with their owner and keeps workspace pools', async () => {
    const personalPool = await new AgentDevicePoolModel(serverDB, teammateId).create({
      name: 'Personal',
    });
    const teamPool = await new AgentDevicePoolModel(serverDB, teammateId, workspaceId).create({
      name: 'Team',
    });

    await UserModel.deleteUser(serverDB, teammateId);

    // Pools of earlier tests outlive their users with `user_id` cleared, so read by id.
    const rows = await serverDB
      .select()
      .from(agentDevicePools)
      .where(inArray(agentDevicePools.id, [personalPool.id, teamPool.id]));
    expect(rows).toEqual([expect.objectContaining({ id: teamPool.id, userId: null })]);
  });

  it('counts the running device runs of its scope on each device', async () => {
    const route = (deviceId: string) => ({ heteroDeviceRoute: { deviceId, heteroType: 'codex' } });
    await serverDB.insert(agentOperations).values([
      { id: 'run-a1', metadata: route('gw-a'), status: 'running', userId, workspaceId },
      { id: 'run-a2', metadata: route('gw-a'), status: 'running', userId: teammateId, workspaceId },
      { id: 'run-b', metadata: route('gw-b'), status: 'running', userId, workspaceId },
      { id: 'done-b', metadata: route('gw-b'), status: 'done', userId, workspaceId },
      { id: 'no-route', status: 'running', userId, workspaceId },
      { id: 'other-device', metadata: route('gw-c'), status: 'running', userId, workspaceId },
      // Personal runs on the same gateway id are another scope.
      { id: 'personal-a', metadata: route('gw-a'), status: 'running', userId },
    ]);

    const team = new AgentDevicePoolModel(serverDB, userId, workspaceId);
    expect(Object.fromEntries(await team.countRunningByDevice(['gw-a', 'gw-b', 'gw-x']))).toEqual({
      'gw-a': 2,
      'gw-b': 1,
    });
    expect(await team.countRunningByDevice([])).toEqual(new Map());

    const personal = new AgentDevicePoolModel(serverDB, userId);
    expect(Object.fromEntries(await personal.countRunningByDevice(['gw-a']))).toEqual({
      'gw-a': 1,
    });
  });
});
