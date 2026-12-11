// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentAccountPoolModel } from '@/database/models/agentAccountPool';
import { AgentProviderAccountModel } from '@/database/models/agentQuota';
import { devices, users, workspaces } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { AgentAccountPoolService } from '../accountPool';
import { AgentQuotaService } from '../index';

const { findWakeableManagedDevices, queryDeviceList, readDeviceSystemInfo } = vi.hoisted(() => ({
  findWakeableManagedDevices: vi.fn(),
  queryDeviceList: vi.fn(),
  readDeviceSystemInfo: vi.fn(),
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { queryDeviceList, readDeviceSystemInfo },
}));
vi.mock('@/server/services/deviceGateway/managedDeviceWake', () => ({
  findWakeableManagedDevices,
}));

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
  opts: {
    deviceRowId?: string;
    priority?: number;
    provider?: string;
    session: number;
    weekly: number;
  },
) => {
  const account = await quota.ingestSnapshot({
    deviceId: opts.deviceRowId,
    identity: { email: `${externalAccountId}@example.com`, externalAccountId },
    provider: opts.provider ?? 'claude-code',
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
  readDeviceSystemInfo.mockReset();
  findWakeableManagedDevices.mockReset();
  findWakeableManagedDevices.mockResolvedValue([]);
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

  describe('a Codex pool', () => {
    /** Each gateway id's `lh connect` advertises these runtimes; absent ids do not answer. */
    const runtimes = (byDevice: Record<string, string[]>) =>
      readDeviceSystemInfo.mockImplementation(async (_u: string, deviceId: string) =>
        byDevice[deviceId]
          ? { ok: true, systemInfo: { supportedAgentRuntimes: byDevice[deviceId] } }
          : { ok: false, reason: 'TIMEOUT' },
      );
    const codexPool = async () =>
      (poolId = (await pools.create({ name: 'Codex', provider: 'codex' })).id);
    const codexAccount = (id: string, deviceRowId: string, used: number) =>
      poolAccount(id, { deviceRowId, provider: 'codex', session: used, weekly: used });

    it('passes over a device whose client cannot route the account, and pins the run to the client that can', async () => {
      await codexPool();
      await codexAccount('fresh', await addDevice('gw-old', 'Old box'), 10);
      const busy = await codexAccount('busy', await addDevice('gw-new', 'New box'), 60);
      online('gw-old', 'gw-new');
      runtimes({ 'gw-new': ['codex-account-routing-v1'], 'gw-old': ['codex-app-server-v1'] });

      expect(await service().schedule(poolId, { now: NOW, provider: 'codex' })).toMatchObject({
        assignment: { accountId: busy, clientKinds: ['cli'], deviceId: 'gw-new' },
        ok: true,
      });
      const status = await service().getStatus(poolId, { now: NOW });
      expect(status?.accounts.map((a) => a.skipReason)).toEqual([undefined, 'outdated']);
      // One read per device, against the agent-run connection first.
      expect(readDeviceSystemInfo).toHaveBeenCalledWith(memberId, 'gw-new', workspaceId, {
        clientKinds: ['cli'],
      });
    });

    it('says outdated when accounts with quota are only online on old clients', async () => {
      await codexPool();
      await codexAccount('fresh', await addDevice('gw-old', 'Old box'), 10);
      // a login on no device does not hide the reason
      await poolAccount('nowhere', { provider: 'codex', session: 0, weekly: 0 });
      online('gw-old');
      runtimes({ 'gw-old': [] });

      expect(await service().schedule(poolId, { now: NOW })).toEqual({
        ok: false,
        poolId,
        reason: 'outdated',
      });
    });

    it('says outdated, not offline, for a client that answers without supportedAgentRuntimes', async () => {
      await codexPool();
      await codexAccount('fresh', await addDevice('gw-legacy', 'Legacy box'), 10);
      online('gw-legacy');
      readDeviceSystemInfo.mockResolvedValue({ ok: true, systemInfo: {} });

      expect(await service().schedule(poolId, { now: NOW })).toEqual({
        ok: false,
        poolId,
        reason: 'outdated',
      });
      const status = await service().getStatus(poolId, { now: NOW });
      expect(status?.accounts.map((a) => a.skipReason)).toEqual(['outdated']);
    });

    it('waits for a client still running its own native probe before giving up on it', async () => {
      await codexPool();
      const box = await addDevice('gw-slow', 'Slow box');
      const fresh = await codexAccount('fresh', box, 10);
      online('gw-slow');
      // A cold desktop answers only after its bundled CLI probe (up to 9 s).
      readDeviceSystemInfo.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  ok: true,
                  systemInfo: { supportedAgentRuntimes: ['codex-account-routing-v1'] },
                }),
              9000,
            ),
          ),
      );
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const pending = service().schedule(poolId, { now: NOW });
        await vi.waitFor(() => expect(readDeviceSystemInfo).toHaveBeenCalled());
        await vi.advanceTimersByTimeAsync(9000);
        expect(await pending).toMatchObject({ assignment: { accountId: fresh }, ok: true });
      } finally {
        vi.useRealTimers();
      }
    });

    it('counts a device that does not answer as offline, not outdated', async () => {
      await codexPool();
      await codexAccount('fresh', await addDevice('gw-mute', 'Mute box'), 10);
      online('gw-mute');
      runtimes({});

      expect(await service().schedule(poolId, { now: NOW })).toEqual({
        ok: false,
        poolId,
        reason: 'offline',
      });
    });

    it('never reads capabilities for a Claude Code pool', async () => {
      const box = await addDevice('gw-a', 'Box A');
      await poolAccount('cc', { deviceRowId: box, session: 10, weekly: 10 });
      online('gw-a');

      expect(await service().schedule(poolId, { now: NOW })).toMatchObject({ ok: true });
      expect(readDeviceSystemInfo).not.toHaveBeenCalled();
    });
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

  it('reads the gateway again once, and says error rather than offline when it stays down', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    await poolAccount('acc', { deviceRowId: boxA, session: 0, weekly: 0 });
    queryDeviceList.mockRejectedValue(new Error('gateway down'));

    expect(await service().schedule(poolId, { now: NOW })).toEqual({
      ok: false,
      poolId,
      reason: 'error',
    });
    expect(queryDeviceList).toHaveBeenCalledTimes(2);
    // no guess at which devices are asleep either
    expect(findWakeableManagedDevices).not.toHaveBeenCalled();
  });

  it('schedules the run when the gateway answers on the second read', async () => {
    const boxA = await addDevice('gw-a', 'Box A');
    const acc = await poolAccount('acc', { deviceRowId: boxA, session: 0, weekly: 0 });
    queryDeviceList
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValueOnce([{ deviceId: 'gw-a', online: true }]);

    expect(await service().schedule(poolId, { now: NOW })).toMatchObject({
      assignment: { accountId: acc, deviceId: 'gw-a' },
      ok: true,
    });
  });

  describe('asleep managed cloud devices', () => {
    const sleeping = (...ids: string[]) =>
      findWakeableManagedDevices.mockImplementation(async (_caller, candidates: string[]) =>
        candidates
          .filter((id) => ids.includes(id))
          .map((deviceId) => ({ deviceId, scope: 'workspace', workspaceId })),
      );

    it('wakes the device of the best account when no account has a device online', async () => {
      const cloudA = await addDevice('gw-cloud-a', 'Cloud A');
      const cloudB = await addDevice('gw-cloud-b', 'Cloud B');
      await poolAccount('busy', { deviceRowId: cloudA, session: 60, weekly: 60 });
      const fresh = await poolAccount('fresh', { deviceRowId: cloudB, session: 0, weekly: 2 });
      online();
      sleeping('gw-cloud-a', 'gw-cloud-b');

      expect(await service().schedule(poolId, { now: NOW })).toEqual({
        assignment: {
          accountId: fresh,
          deviceId: 'gw-cloud-b',
          poolId,
          routed: { externalAccountId: 'fresh', name: 'fresh@example.com' },
          wake: { deviceId: 'gw-cloud-b', scope: 'workspace', workspaceId },
        },
        ok: true,
      });
      // the online set is already known: no second gateway read per device
      expect(findWakeableManagedDevices).toHaveBeenCalledWith(
        { db: serverDB, userId: memberId, workspaceId },
        expect.arrayContaining(['gw-cloud-a', 'gw-cloud-b']),
        [],
      );

      const status = await service().getStatus(poolId, { now: NOW });
      expect(status?.next).toEqual({ accountId: fresh, deviceId: 'gw-cloud-b' });
      expect(status?.accounts.find((a) => a.accountId === fresh)).toMatchObject({ rank: 0 });
      expect(status?.accounts.find((a) => a.accountId === fresh)?.skipReason).toBeUndefined();
    });

    it('prefers any online device over waking one', async () => {
      const cloud = await addDevice('gw-cloud', 'Cloud');
      const laptop = await addDevice('gw-laptop', 'Laptop');
      await poolAccount('fresh', { deviceRowId: cloud, session: 0, weekly: 0 });
      const busy = await poolAccount('busy', { deviceRowId: laptop, session: 70, weekly: 70 });
      online('gw-laptop');
      sleeping('gw-cloud');

      const result = await service().schedule(poolId, { now: NOW });
      expect(result).toMatchObject({ assignment: { accountId: busy, deviceId: 'gw-laptop' } });
      expect(result.ok && result.assignment.wake).toBeUndefined();
      expect(findWakeableManagedDevices).not.toHaveBeenCalled();
    });

    it('wakes the conversation’s own device when one of the accounts is signed in there', async () => {
      const cloudA = await addDevice('gw-cloud-a', 'Cloud A');
      const cloudB = await addDevice('gw-cloud-b', 'Cloud B');
      const busy = await poolAccount('busy', { deviceRowId: cloudA, session: 60, weekly: 60 });
      await poolAccount('fresh', { deviceRowId: cloudB, session: 0, weekly: 0 });
      online();
      sleeping('gw-cloud-a', 'gw-cloud-b');

      expect(
        await service().schedule(poolId, { now: NOW, preferDeviceId: 'gw-cloud-a' }),
      ).toMatchObject({
        assignment: { accountId: busy, deviceId: 'gw-cloud-a', wake: { deviceId: 'gw-cloud-a' } },
        ok: true,
      });
    });

    it('still says offline when no offline device can be woken', async () => {
      const boxA = await addDevice('gw-a', 'Box A');
      await poolAccount('idle', { deviceRowId: boxA, session: 0, weekly: 0 });
      online();

      expect(await service().schedule(poolId, { now: NOW })).toEqual({
        ok: false,
        poolId,
        reason: 'offline',
      });
    });

    it('never wakes a device for a spent account', async () => {
      const cloud = await addDevice('gw-cloud', 'Cloud');
      await poolAccount('spent', { deviceRowId: cloud, session: 100, weekly: 50 });
      online();
      sleeping('gw-cloud');

      expect(await service().schedule(poolId, { now: NOW })).toMatchObject({
        ok: false,
        reason: 'exhausted',
      });
    });

    it('does not wake a device for a Codex pool, whose client must be checked first', async () => {
      poolId = (await pools.create({ name: 'Codex', provider: 'codex' })).id;
      const cloud = await addDevice('gw-cloud', 'Cloud');
      await poolAccount('fresh', { deviceRowId: cloud, provider: 'codex', session: 0, weekly: 0 });
      online();
      sleeping('gw-cloud');

      expect(await service().schedule(poolId, { now: NOW })).toMatchObject({
        ok: false,
        reason: 'offline',
      });
      expect(findWakeableManagedDevices).not.toHaveBeenCalled();
    });
  });
});
