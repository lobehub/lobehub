// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentDevicePoolModel } from '@/database/models/agentDevicePool';
import { agentOperations, devices, users, workspaces } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { AgentDevicePoolService } from './index';

const { queryDeviceList } = vi.hoisted(() => ({ queryDeviceList: vi.fn() }));
vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: { queryDeviceList } }));

const serverDB: LobeChatDatabase = await getTestDB();

const adminId = 'device-pool-service-admin';
const memberId = 'device-pool-service-member';
const workspaceId = 'device-pool-service-ws';

let pools: AgentDevicePoolModel;
let poolId: string;

const addDevice = async (
  gatewayId: string,
  values: Partial<typeof devices.$inferInsert> = {},
): Promise<string> => {
  const [row] = await serverDB
    .insert(devices)
    .values({
      deviceId: gatewayId,
      friendlyName: gatewayId.toUpperCase(),
      identitySource: 'machine-id',
      userId: adminId,
      visibility: 'public',
      workspaceId,
      ...values,
    })
    .returning();
  return row.id;
};

const online = (...ids: string[]) =>
  queryDeviceList.mockResolvedValue(ids.map((deviceId) => ({ deviceId })));

const running = (deviceId: string, n: number) =>
  serverDB.insert(agentOperations).values(
    Array.from({ length: n }, (_, i) => ({
      id: `op-${deviceId}-${i}`,
      metadata: { heteroDeviceRoute: { deviceId, heteroType: 'codex' } },
      status: 'running',
      userId: adminId,
      workspaceId,
    })),
  );

beforeEach(async () => {
  queryDeviceList.mockReset();
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: adminId }, { id: memberId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Device Pool Service',
    primaryOwnerId: adminId,
    slug: workspaceId,
  });
  pools = new AgentDevicePoolModel(serverDB, adminId, workspaceId);
  poolId = (await pools.create({ name: 'Team machines' })).id;
});

afterEach(async () => {
  await serverDB.delete(users);
});

/** `null` scope: personal. */
const service = (userId = adminId, scope: string | null = workspaceId) =>
  new AgentDevicePoolService(serverDB, userId, scope ?? undefined);

describe('AgentDevicePoolService', () => {
  it('picks the lowest priority, then the device with the fewest running runs', async () => {
    const a = await addDevice('gw-a');
    const b = await addDevice('gw-b');
    const c = await addDevice('gw-c');
    await pools.setMember(poolId, a, { priority: 1 });
    await pools.setMember(poolId, b, { priority: 0 });
    await pools.setMember(poolId, c, { priority: 0 });
    await running('gw-b', 2);
    await running('gw-c', 1);
    online('gw-a', 'gw-b', 'gw-c');

    const status = await service().getStatus(poolId);
    expect(status?.devices.map((d) => [d.deviceId, d.rank, d.runningCount])).toEqual([
      ['gw-c', 0, 1],
      ['gw-b', 1, 2],
      ['gw-a', 2, 0],
    ]);
    expect(status?.next).toBe('gw-c');
    expect(await service().schedule(poolId)).toEqual({ deviceId: 'gw-c', ok: true, poolId });
  });

  it('keeps the conversation on its device while it is online and unpaused', async () => {
    const a = await addDevice('gw-a');
    const b = await addDevice('gw-b');
    await pools.setMember(poolId, a, { priority: 0 });
    await pools.setMember(poolId, b, { priority: 5 });
    online('gw-a', 'gw-b');

    expect(await service().schedule(poolId, { preferDeviceId: 'gw-b' })).toMatchObject({
      deviceId: 'gw-b',
    });

    await pools.setMember(poolId, b, { paused: true });
    expect(await service().schedule(poolId, { preferDeviceId: 'gw-b' })).toMatchObject({
      deviceId: 'gw-a',
    });
  });

  it('skips paused and offline devices and says why the pool has none', async () => {
    const a = await addDevice('gw-a');
    const b = await addDevice('gw-b');
    await pools.setMember(poolId, a, { paused: true });
    await pools.setMember(poolId, b);
    online('gw-a');

    const status = await service().getStatus(poolId);
    expect(status?.next).toBeUndefined();
    expect(status?.devices.map((d) => [d.deviceId, d.skipReason])).toEqual([
      ['gw-a', 'paused'],
      ['gw-b', 'offline'],
    ]);
    expect(await service().schedule(poolId)).toEqual({
      offlineDeviceIds: ['gw-b'],
      ok: false,
      poolId,
      reason: 'offline',
    });

    await pools.setMember(poolId, b, { paused: true });
    expect(await service().schedule(poolId)).toMatchObject({ reason: 'all-paused' });

    const empty = await pools.create({ name: 'Empty' });
    expect(await service().schedule(empty.id)).toMatchObject({ reason: 'empty' });
    expect(await service(adminId, null).schedule(poolId)).toMatchObject({
      reason: 'not-found',
    });
  });

  it('reads every device offline when the gateway fails', async () => {
    await pools.setMember(poolId, await addDevice('gw-a'));
    queryDeviceList.mockRejectedValue(new Error('gateway down'));

    expect(await service().schedule(poolId)).toMatchObject({ reason: 'offline' });
  });

  it('leaves out a member device made private since it joined', async () => {
    const a = await addDevice('gw-a');
    const b = await addDevice('gw-b');
    await pools.setMember(poolId, a);
    await pools.setMember(poolId, b);
    await serverDB.update(devices).set({ visibility: 'private' });
    online('gw-a', 'gw-b');

    expect(await service(memberId).schedule(poolId)).toMatchObject({ reason: 'empty' });
  });

  it('schedules a personal pool onto its owner’s personal devices', async () => {
    const mine = new AgentDevicePoolModel(serverDB, memberId);
    const pool = await mine.create({ name: 'My machines' });
    const laptop = await addDevice('gw-laptop', { userId: memberId, workspaceId: null });
    const desktop = await addDevice('gw-desktop', { userId: memberId, workspaceId: null });
    await mine.setMember(pool.id, laptop, { priority: 1 });
    await mine.setMember(pool.id, desktop, { priority: 0 });
    online('gw-laptop');

    expect(await service(memberId, null).schedule(pool.id)).toEqual({
      deviceId: 'gw-laptop',
      ok: true,
      poolId: pool.id,
    });
    expect(queryDeviceList).toHaveBeenCalledWith(memberId, undefined);
  });

  it('lists every pool status with one gateway read', async () => {
    const a = await addDevice('gw-a');
    const b = await addDevice('gw-b');
    await pools.setMember(poolId, a, { priority: 1 });
    await pools.setMember(poolId, b, { priority: 0 });
    const other = await pools.create({ name: 'Other' });
    await pools.setMember(other.id, a, { paused: true });
    const empty = await pools.create({ name: 'Empty' });
    online('gw-a', 'gw-b');

    const statuses = await service().listStatuses();

    expect(queryDeviceList).toHaveBeenCalledTimes(1);
    expect(Object.keys(statuses).sort()).toEqual([empty.id, other.id, poolId].sort());
    expect(statuses[poolId].next).toBe('gw-b');
    expect(statuses[other.id]).toEqual({
      devices: [expect.objectContaining({ deviceId: 'gw-a', skipReason: 'paused' })],
    });
    expect(statuses[empty.id]).toEqual({ devices: [] });
  });
});
