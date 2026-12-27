// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, devices, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import {
  AGENT_LOGIN_STALE_MS,
  AgentDeviceAccountBindingModel,
  AgentProviderAccountLoginModel,
  AgentProviderAccountModel,
} from '../agentQuota';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-quota-device-user';
const teammateId = 'agent-quota-device-teammate';
const workspaceId = 'agent-quota-device-workspace';
const agentId = 'agent-quota-device-agent';

let deviceA: string;
let deviceB: string;
let accountId: string;
let otherAccountId: string;

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: teammateId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Device accounts',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
  await serverDB.insert(agents).values({ id: agentId, userId });
  const rows = await serverDB
    .insert(devices)
    .values([
      { deviceId: 'gateway-a', identitySource: 'stable', userId },
      { deviceId: 'gateway-b', identitySource: 'stable', userId },
    ])
    .returning();
  [deviceA, deviceB] = rows.map((row) => row.id);
  const accounts = new AgentProviderAccountModel(serverDB, userId);
  accountId = (await accounts.upsertByIdentity('claude-code', { externalAccountId: 'ext-1' }))!.id;
  otherAccountId = (await accounts.upsertByIdentity('claude-code', { externalAccountId: 'ext-2' }))!
    .id;
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentProviderAccountLoginModel', () => {
  it('lists the logins of several accounts in one read, in scope only', async () => {
    const logins = new AgentProviderAccountLoginModel(serverDB, userId);
    await logins.record(accountId, deviceA);
    await logins.record(accountId, deviceB);
    await logins.record(otherAccountId, deviceB);

    const rows = await logins.listByAccounts([accountId, otherAccountId]);
    expect(
      rows.map((l) => `${l.accountId === accountId ? 'one' : 'two'}:${l.deviceId}`).sort(),
    ).toEqual([`one:${deviceA}`, `one:${deviceB}`, `two:${deviceB}`].sort());
    expect(await logins.listByAccounts([])).toEqual([]);
    // another member's personal scope sees none of them
    expect(
      await new AgentProviderAccountLoginModel(serverDB, teammateId).listByAccounts([accountId]),
    ).toEqual([]);
  });

  it('records one login per account and device, refreshing it on every report', async () => {
    const logins = new AgentProviderAccountLoginModel(serverDB, userId);

    const first = await logins.record(accountId, deviceA);
    const again = await logins.record(accountId, deviceA);
    await logins.record(accountId, deviceB);

    expect(again.id).toBe(first.id);
    expect(again.lastSeenAt.getTime()).toBeGreaterThanOrEqual(first.lastSeenAt.getTime());
    expect((await logins.listByDevice(deviceA)).map((l) => l.accountId)).toEqual([accountId]);
    expect((await logins.listByAccount(accountId)).map((l) => l.deviceId).sort()).toEqual(
      [deviceA, deviceB].sort(),
    );
  });

  it('stops listing a login that has not reported within the stale window, until it reports again', async () => {
    const logins = new AgentProviderAccountLoginModel(serverDB, userId);
    await logins.record(accountId, deviceA);
    const later = Date.now() + AGENT_LOGIN_STALE_MS + 60_000;

    expect(await logins.listByAccount(accountId, later)).toEqual([]);
    expect(await logins.listByAccounts([accountId], later)).toEqual([]);
    // Still inside the window: counted.
    expect(
      await logins.listByAccounts([accountId], Date.now() + AGENT_LOGIN_STALE_MS - 60_000),
    ).toHaveLength(1);
    // A managed cloud device's login is recorded once by its platform and never expires.
    await serverDB
      .update(devices)
      .set({ identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE })
      .where(eq(devices.id, deviceA));
    expect(await logins.listByAccount(accountId, later)).toHaveLength(1);
    await serverDB
      .update(devices)
      .set({ identitySource: 'machine-id' })
      .where(eq(devices.id, deviceA));
    // A fresh report revives it.
    await logins.record(accountId, deviceA);
    expect(await logins.listByAccount(accountId)).toHaveLength(1);
  });

  it('keeps listing logins of providers that never report periodically, and lists stale ones on request', async () => {
    const accounts = new AgentProviderAccountModel(serverDB, userId);
    const kimiId = (await accounts.upsertByIdentity('kimi-code', { externalAccountId: 'k-1' }))!.id;
    const logins = new AgentProviderAccountLoginModel(serverDB, userId);
    await logins.record(kimiId, deviceA);
    await logins.record(accountId, deviceA);
    const later = Date.now() + AGENT_LOGIN_STALE_MS + 60_000;

    expect(await logins.listByAccounts([kimiId, accountId], later)).toHaveLength(1);
    expect(await logins.listByAccount(kimiId, later)).toHaveLength(1);
    expect(await logins.listAllByAccount(accountId)).toHaveLength(1);
  });

  it('removes only the named logins on one device', async () => {
    const logins = new AgentProviderAccountLoginModel(serverDB, userId);
    await logins.record(accountId, deviceA);
    await logins.record(otherAccountId, deviceA);
    await logins.record(accountId, deviceB);

    await logins.removeOnDevice(deviceA, []);
    await logins.removeOnDevice(deviceA, [accountId]);

    expect((await logins.listByDevice(deviceA)).map((l) => l.accountId)).toEqual([otherAccountId]);
    expect(await logins.listByDevice(deviceB)).toHaveLength(1);
  });

  it('keeps personal and workspace logins apart', async () => {
    await new AgentProviderAccountLoginModel(serverDB, userId).record(accountId, deviceA);

    expect(
      await new AgentProviderAccountLoginModel(serverDB, userId, workspaceId).listByDevice(deviceA),
    ).toEqual([]);
    expect(
      await new AgentProviderAccountLoginModel(serverDB, teammateId).listByDevice(deviceA),
    ).toEqual([]);
  });
});

describe('AgentDeviceAccountBindingModel', () => {
  it('keeps one choice per agent and device, replaced by the next one', async () => {
    const logins = new AgentProviderAccountLoginModel(serverDB, userId);
    const choices = new AgentDeviceAccountBindingModel(serverDB, userId);
    await logins.record(accountId, deviceA);
    await logins.record(otherAccountId, deviceA);
    await logins.record(accountId, deviceB);

    await choices.set(agentId, deviceA, accountId);
    await choices.set(agentId, deviceA, otherAccountId);
    await choices.set(agentId, deviceB, accountId);

    expect((await choices.find(agentId, deviceA))?.accountId).toBe(otherAccountId);
    expect(await choices.listByAgent(agentId)).toHaveLength(2);

    await choices.clear(agentId, deviceA);
    expect(await choices.find(agentId, deviceA)).toBeNull();
  });

  // Regression: handing a legacy pin down to a device replaced a choice made
  // there by a concurrent first per-device write.
  it('hands down a choice only where the device has none yet', async () => {
    const logins = new AgentProviderAccountLoginModel(serverDB, userId);
    const choices = new AgentDeviceAccountBindingModel(serverDB, userId);
    await logins.record(accountId, deviceA);
    await logins.record(otherAccountId, deviceA);
    await logins.record(accountId, deviceB);
    await choices.set(agentId, deviceA, otherAccountId);

    await choices.setIfAbsent(agentId, deviceA, accountId);
    await choices.setIfAbsent(agentId, deviceB, accountId);

    expect((await choices.find(agentId, deviceA))?.accountId).toBe(otherAccountId);
    expect((await choices.find(agentId, deviceB))?.accountId).toBe(accountId);
  });

  it('rejects a choice the device holds no login for, and drops it with the login', async () => {
    const logins = new AgentProviderAccountLoginModel(serverDB, userId);
    const choices = new AgentDeviceAccountBindingModel(serverDB, userId);

    await expect(choices.set(agentId, deviceA, accountId)).rejects.toThrow();

    await logins.record(accountId, deviceA);
    await choices.set(agentId, deviceA, accountId);
    await logins.removeOnDevice(deviceA, [accountId]);

    expect(await choices.find(agentId, deviceA)).toBeNull();
  });
});
