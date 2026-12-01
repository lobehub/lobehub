// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentAccountPoolModel } from '@/database/models/agentAccountPool';
import { AgentProviderAccountModel } from '@/database/models/agentQuota';
import { devices, users, workspaces } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { AgentAccountPoolService } from '../accountPool';
import { AgentQuotaService } from '../index';

const { queryDeviceList } = vi.hoisted(() => ({ queryDeviceList: vi.fn() }));
vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: { queryDeviceList } }));

const serverDB: LobeChatDatabase = await getTestDB();

const adminId = 'account-pool-service-admin';
const memberId = 'account-pool-service-member';
const workspaceId = 'account-pool-service-ws';
const NOW = Date.UTC(2026, 10, 29, 12);
const HOUR = 60 * 60 * 1000;

let quota: AgentQuotaService;
let pools: AgentAccountPoolModel;
let accounts: AgentProviderAccountModel;
let poolId: string;

const addDevice = async (gatewayId: string, name: string) => {
  const [row] = await serverDB
    .insert(devices)
    .values({
      deviceId: gatewayId,
      friendlyName: name,
      identitySource: 'stable',
      userId: adminId,
      visibility: 'public',
      workspaceId,
    })
    .returning();
  return row.id;
};

/**
 * A public pool account signed in on `deviceRowId`, with its 5-hour and weekly
 * windows at the given utilization.
 */
const poolAccount = async (
  externalAccountId: string,
  opts: { deviceRowId?: string; priority?: number; session: number; weekly: number },
) => {
  const account = await quota.ingestSnapshot({
    deviceId: opts.deviceRowId,
    identity: { email: `${externalAccountId}@example.com`, externalAccountId },
    provider: 'claude-code',
    readings: [
      {
        capturedAt: NOW - HOUR,
        limitType: 'session',
        resetsAt: NOW + 2 * HOUR,
        scopeKey: '',
        utilization: opts.session,
      },
      {
        capturedAt: NOW - HOUR,
        limitType: 'weekly_all',
        resetsAt: NOW + 72 * HOUR,
        scopeKey: '',
        utilization: opts.weekly,
      },
    ],
  });
  await accounts.setVisibility(account!.id, 'public');
  await pools.setMember(poolId, account!.id, { priority: opts.priority ?? 0 });
  return account!.id;
};

const service = () => new AgentAccountPoolService(serverDB, memberId, workspaceId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: adminId }, { id: memberId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Pool workspace',
    primaryOwnerId: adminId,
    slug: workspaceId,
  });
  quota = new AgentQuotaService(serverDB, adminId, workspaceId);
  pools = new AgentAccountPoolModel(serverDB, adminId, workspaceId);
  accounts = new AgentProviderAccountModel(serverDB, adminId, workspaceId);
  poolId = (await pools.create({ name: 'Team', provider: 'claude-code' })).id;
  queryDeviceList.mockReset();
});

afterEach(async () => {
  await serverDB.delete(users);
});

const online = (...ids: string[]) =>
  queryDeviceList.mockResolvedValue(ids.map((deviceId) => ({ deviceId, online: true })));

describe('AgentAccountPoolService', () => {
  it('picks the account with the most headroom, then a device signed in to it', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    const boxB = await addDevice('gw-b', 'Box B');
    await poolAccount('busy', { deviceRowId: boxA, session: 80, weekly: 70 });
    const fresh = await poolAccount('fresh', { deviceRowId: boxB, session: 10, weekly: 20 });
    online('gw-a', 'gw-b');

    const result = await service().schedule(poolId, { now: NOW });

    expect(result).toEqual({
      assignment: {
        accountId: fresh,
        deviceId: 'gw-b',
        poolId,
        routed: { externalAccountId: 'fresh', name: 'fresh@example.com' },
      },
      ok: true,
    });
    expect(queryDeviceList).toHaveBeenCalledWith(memberId, workspaceId);
  });

  it('moves on to the next account when the best one has no device online', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    const boxB = await addDevice('gw-b', 'Box B');
    const busy = await poolAccount('busy', { deviceRowId: boxA, session: 50, weekly: 60 });
    const fresh = await poolAccount('fresh', { deviceRowId: boxB, session: 10, weekly: 20 });
    online('gw-a');

    const result = await service().schedule(poolId, { now: NOW });
    expect(result).toMatchObject({ assignment: { accountId: busy, deviceId: 'gw-a' }, ok: true });

    const status = await service().getStatus(poolId, { now: NOW });
    expect(status?.accounts.map((a) => [a.accountId, a.rank, a.skipReason])).toEqual([
      [busy, 0, undefined],
      [fresh, undefined, 'offline'],
    ]);
    expect(status?.accounts[1].devices).toEqual([
      { deviceId: 'gw-b', name: 'Box B', online: false },
    ]);
  });

  it('keeps the conversation on its device while an account there can still run', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    const boxB = await addDevice('gw-b', 'Box B');
    const busy = await poolAccount('busy', { deviceRowId: boxA, session: 50, weekly: 60 });
    const fresh = await poolAccount('fresh', { deviceRowId: boxB, session: 10, weekly: 20 });
    online('gw-a', 'gw-b');

    const status = await service().getStatus(poolId, { now: NOW, preferDeviceId: 'gw-a' });
    expect(status?.next).toEqual({ accountId: busy, deviceId: 'gw-a' });
    expect(status?.accounts.map((a) => [a.accountId, a.rank])).toEqual([
      [busy, 0],
      [fresh, 1],
    ]);

    // once the conversation's account is spent, the run moves on
    await quota.ingestReadings(busy, [
      {
        capturedAt: NOW,
        limitType: 'session',
        resetsAt: NOW + HOUR,
        scopeKey: '',
        utilization: 100,
      },
    ]);
    expect(await service().schedule(poolId, { now: NOW, preferDeviceId: 'gw-a' })).toMatchObject({
      assignment: { accountId: fresh, deviceId: 'gw-b' },
      ok: true,
    });
  });

  it('runs only on the allowed devices, in the order given', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    const boxB = await addDevice('gw-b', 'Box B');
    const boxC = await addDevice('gw-c', 'Box C');
    // The freshest account is signed in only outside the allowed devices.
    await poolAccount('outside', { deviceRowId: boxA, session: 0, weekly: 0 });
    const shared = await poolAccount('shared', { deviceRowId: boxB, session: 30, weekly: 30 });
    await quota.ingestSnapshot({
      deviceId: boxC,
      identity: { email: 'shared@example.com', externalAccountId: 'shared' },
      provider: 'claude-code',
      readings: [],
    });
    online('gw-a', 'gw-b', 'gw-c');

    const status = await service().getStatus(poolId, {
      allowedDeviceIds: ['gw-c', 'gw-b'],
      now: NOW,
    });
    expect(status?.next).toEqual({ accountId: shared, deviceId: 'gw-c' });
    expect(
      status?.accounts.find((a) => a.accountId === shared)?.devices.map((d) => d.deviceId),
    ).toEqual(['gw-c', 'gw-b']);
    expect(status?.accounts.find((a) => a.accountId !== shared)?.skipReason).toBe('no-device');

    // No allowed device holds a login with quota: the pool reads offline.
    expect(
      await service().schedule(poolId, { allowedDeviceIds: ['gw-x'], now: NOW }),
    ).toMatchObject({ ok: false, reason: 'offline' });
  });

  it('skips a rate-limited and a paused account', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    const boxB = await addDevice('gw-b', 'Box B');
    const boxC = await addDevice('gw-c', 'Box C');
    const limited = await poolAccount('limited', { deviceRowId: boxA, session: 100, weekly: 5 });
    const paused = await poolAccount('paused', { deviceRowId: boxB, session: 0, weekly: 0 });
    await pools.setMember(poolId, paused, { paused: true });
    const spare = await poolAccount('spare', { deviceRowId: boxC, session: 30, weekly: 40 });
    online('gw-a', 'gw-b', 'gw-c');

    const status = await service().getStatus(poolId, { now: NOW });

    expect(status?.next).toEqual({ accountId: spare, deviceId: 'gw-c' });
    expect(Object.fromEntries(status!.accounts.map((a) => [a.accountId, a.skipReason]))).toEqual({
      [limited]: 'exhausted',
      [paused]: 'paused',
      [spare]: undefined,
    });
  });

  it('breaks a headroom tie by pool priority', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    const boxB = await addDevice('gw-b', 'Box B');
    await poolAccount('second', { deviceRowId: boxA, priority: 2, session: 10, weekly: 10 });
    const first = await poolAccount('first', {
      deviceRowId: boxB,
      priority: 1,
      session: 10,
      weekly: 10,
    });
    online('gw-a', 'gw-b');

    expect(await service().schedule(poolId, { now: NOW })).toMatchObject({
      assignment: { accountId: first },
      ok: true,
    });
  });

  it('reports when the first account comes back once every account is spent', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    await poolAccount('spent', { deviceRowId: boxA, session: 100, weekly: 50 });
    online('gw-a');

    expect(await service().schedule(poolId, { now: NOW })).toEqual({
      ok: false,
      poolId,
      reason: 'exhausted',
      resetsAt: NOW + 2 * HOUR,
    });
  });

  it('says offline when an account has quota but no device to run it', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    await poolAccount('idle', { deviceRowId: boxA, session: 0, weekly: 0 });
    // a login on no device at all
    await poolAccount('nowhere', { session: 0, weekly: 0 });
    online();

    expect(await service().schedule(poolId, { now: NOW })).toEqual({
      ok: false,
      poolId,
      reason: 'offline',
    });
    const status = await service().getStatus(poolId, { now: NOW });
    expect(status?.accounts.map((a) => a.skipReason).sort()).toEqual(['no-device', 'offline']);
  });

  it('treats an empty or fully paused pool as empty, and an unknown pool as not found', async () => {
    online();
    expect(await service().schedule(poolId, { now: NOW })).toEqual({
      ok: false,
      poolId,
      reason: 'empty',
    });

    const boxA = await addDevice('gw-a', 'Box A');
    const only = await poolAccount('only', { deviceRowId: boxA, session: 0, weekly: 0 });
    await pools.setMember(poolId, only, { paused: true });
    online('gw-a');
    expect(await service().schedule(poolId, { now: NOW })).toEqual({
      ok: false,
      poolId,
      reason: 'empty',
    });

    const unknown = '00000000-0000-0000-0000-000000000000';
    expect(await service().schedule(unknown, { now: NOW })).toEqual({
      ok: false,
      poolId: unknown,
      reason: 'not-found',
    });
    expect(await service().schedule(unknown, { now: NOW, provider: 'claude-code' })).toEqual({
      ok: false,
      poolId: unknown,
      reason: 'not-found',
    });
  });

  it('refuses an agent of another type than the pool holds', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    await poolAccount('idle', { deviceRowId: boxA, session: 0, weekly: 0 });
    online('gw-a');

    expect(await service().schedule(poolId, { now: NOW, provider: 'codex' })).toEqual({
      ok: false,
      poolId,
      reason: 'provider-mismatch',
    });
    expect(await service().schedule(poolId, { now: NOW, provider: 'claude-code' })).toMatchObject({
      ok: true,
    });
  });

  it('drops an account that was made private after it joined the pool', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    const account = await poolAccount('gone', { deviceRowId: boxA, session: 0, weekly: 0 });
    await accounts.setVisibility(account, 'private');
    online('gw-a');

    const status = await service().getStatus(poolId, { now: NOW });
    expect(status?.accounts).toEqual([]);
  });

  it('counts the device as offline when the gateway cannot be read', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    await poolAccount('acc', { deviceRowId: boxA, session: 0, weekly: 0 });
    queryDeviceList.mockRejectedValue(new Error('gateway down'));

    expect(await service().schedule(poolId, { now: NOW })).toEqual({
      ok: false,
      poolId,
      reason: 'offline',
    });
  });
});
