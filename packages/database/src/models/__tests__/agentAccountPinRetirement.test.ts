// @vitest-environment node
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  retireAgentAccountPins,
  type RetirePinsPool,
} from '../../../../../scripts/retireAgentAccountPinsCore';
import { getTestDB } from '../../core/getTestDB';
import {
  agentAccountBindings,
  agentDeviceAccountBindings,
  agentProviderAccountLogins,
  agentProviderAccounts,
  agents,
  devices,
  users,
} from '../../schemas';

const db = await getTestDB();
const userId = 'pin-retire-user';
const agentId = 'pin-retire-agent';

const pool: RetirePinsPool = {
  connect: async () => ({
    query: async (text, params) => (db as any).$client.query(text, params),
  }),
};

const addAccount = async (externalAccountId: string) => {
  const [account] = await db
    .insert(agentProviderAccounts)
    .values({
      credentialMode: 'referenced',
      externalAccountId,
      provider: 'claude-code',
      userId,
    } as any)
    .returning();
  return account;
};

const addDevice = async (gatewayId: string) => {
  const [device] = await db
    .insert(devices)
    .values({ deviceId: gatewayId, identitySource: 'stable', userId })
    .returning();
  return device;
};

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, slug: agentId, title: 'Dev', userId });
});

afterEach(async () => {
  await db.delete(users);
});

describe('retireAgentAccountPins', () => {
  it('hands a pin to its login devices and demotes it to the pool, once', async () => {
    const pinned = await addAccount('acc-pinned');
    const other = await addAccount('acc-other');
    const [deviceA, deviceB, deviceC] = await Promise.all([
      addDevice('gw-a'),
      addDevice('gw-b'),
      addDevice('gw-c'),
    ]);
    await db.insert(agentProviderAccountLogins).values([
      { accountId: pinned.id, deviceId: deviceA.id, userId },
      { accountId: pinned.id, deviceId: deviceB.id, userId },
      { accountId: other.id, deviceId: deviceB.id, userId },
    ] as any);
    await db.insert(agentAccountBindings).values([
      { accountId: pinned.id, agentId, role: 'pinned', userId },
      { accountId: other.id, agentId, role: 'pool', userId },
    ]);
    await db
      .insert(agentDeviceAccountBindings)
      .values({ accountId: other.id, agentId, deviceId: deviceB.id, userId });

    const dryRun = await retireAgentAccountPins(pool, { apply: false, batchSize: 10 });
    expect(dryRun).toEqual({ deviceChoices: 1, pins: 1 });
    expect(await db.select().from(agentDeviceAccountBindings)).toHaveLength(1);

    expect(await retireAgentAccountPins(pool, { apply: true, batchSize: 10 })).toEqual({
      deviceChoices: 1,
      pins: 1,
    });

    const choices = await db
      .select({
        accountId: agentDeviceAccountBindings.accountId,
        deviceId: agentDeviceAccountBindings.deviceId,
      })
      .from(agentDeviceAccountBindings)
      .where(eq(agentDeviceAccountBindings.agentId, agentId));
    expect(choices).toEqual(
      expect.arrayContaining([
        { accountId: pinned.id, deviceId: deviceA.id },
        { accountId: other.id, deviceId: deviceB.id },
      ]),
    );
    expect(choices).toHaveLength(2);
    expect(choices.some((c) => c.deviceId === deviceC.id)).toBe(false);

    const [binding] = await db
      .select({ role: agentAccountBindings.role })
      .from(agentAccountBindings)
      .where(
        and(
          eq(agentAccountBindings.agentId, agentId),
          eq(agentAccountBindings.accountId, pinned.id),
        ),
      );
    expect(binding.role).toBe('pool');

    expect(await retireAgentAccountPins(pool, { apply: true, batchSize: 10 })).toEqual({
      deviceChoices: 0,
      pins: 0,
    });
  });
});
