// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentAccountBindingModel, AgentProviderAccountModel } from '@/database/models/agentQuota';
import { agents, devices, users, workspaces } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { QuotaBindingRole } from '@/database/types/agentQuota';

import { AgentQuotaService } from '../index';

const serverDB: LobeChatDatabase = await getTestDB();

const ownerId = 'quota-read-access-owner';
const teammateId = 'quota-read-access-teammate';
const workspaceId = 'quota-read-access-ws';

const reading = (utilization: number) => ({
  capturedAt: Date.now() - 60_000,
  limitType: 'session',
  resetsAt: Date.now() + 3_600_000,
  scopeKey: '',
  utilization,
});

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: ownerId }, { id: teammateId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Quota read access',
    primaryOwnerId: ownerId,
    slug: workspaceId,
  });
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentQuotaService read-only device/agent access', () => {
  it('allows a workspace member to read a private account on a public device, while keeping management private', async () => {
    const [publicDevice] = await serverDB
      .insert(devices)
      .values({
        deviceId: 'gateway-public-mbp',
        identitySource: 'stable',
        userId: ownerId,
        visibility: 'public',
        workspaceId,
      })
      .returning();
    const [privateDevice] = await serverDB
      .insert(devices)
      .values({
        deviceId: 'gateway-private-mbp',
        identitySource: 'stable',
        userId: ownerId,
        visibility: 'private',
        workspaceId,
      })
      .returning();

    const owner = new AgentQuotaService(serverDB, ownerId, workspaceId);
    const teammate = new AgentQuotaService(serverDB, teammateId, workspaceId);

    const sharedDeviceAccount = (await owner.ingestSnapshot({
      deviceId: publicDevice.id,
      identity: {
        displayName: 'Adi',
        email: 'private-owner@example.com',
        externalAccountId: 'ext-shared-device',
        planTier: 'max',
      },
      provider: 'claude-code',
      readings: [reading(35)],
    }))!;
    const privateDeviceAccount = (await owner.ingestSnapshot({
      deviceId: privateDevice.id,
      identity: {
        displayName: 'PrivateOnly',
        email: 'other-private@example.com',
        externalAccountId: 'ext-private-device',
        planTier: 'pro',
      },
      provider: 'claude-code',
      readings: [reading(80)],
    }))!;

    // Account management still hides both private accounts from the teammate.
    const teammateAccounts = new AgentProviderAccountModel(serverDB, teammateId, workspaceId);
    expect(await teammateAccounts.list()).toEqual([]);
    expect(await teammateAccounts.findById(sharedDeviceAccount.id)).toBeNull();

    // Without device/agent context, read access is denied.
    expect(await teammate.canReadAccount(sharedDeviceAccount.id)).toBe(false);

    // A member operating the public device gets read-only access to the account signed in there.
    expect(
      await teammate.canReadAccount(sharedDeviceAccount.id, {
        deviceId: 'gateway-public-mbp',
        workspaceRole: 'member',
      }),
    ).toBe(true);
    const resolved = await teammate.resolveReadableAccount({
      deviceId: 'gateway-public-mbp',
      externalAccountId: 'ext-shared-device',
      provider: 'claude-code',
      workspaceRole: 'member',
    });
    expect(resolved).toMatchObject({
      displayName: 'Adi',
      externalAccountId: 'ext-shared-device',
      id: sharedDeviceAccount.id,
      planTier: 'max',
      provider: 'claude-code',
    });
    expect(resolved).not.toHaveProperty('email');
    expect(
      (await teammate.listLatestReadings(sharedDeviceAccount.id)).map((r) => r.utilization),
    ).toEqual([35]);

    // Resolving by deviceId without externalAccountId (offline cold load) also works.
    const resolvedOffline = await teammate.resolveReadableAccount({
      deviceId: 'gateway-public-mbp',
      provider: 'claude-code',
      workspaceRole: 'member',
    });
    expect(resolvedOffline?.id).toBe(sharedDeviceAccount.id);

    // A viewer cannot operate the public device, so read-only device access is refused.
    expect(
      await teammate.canReadAccount(sharedDeviceAccount.id, {
        deviceId: 'gateway-public-mbp',
        workspaceRole: 'viewer',
      }),
    ).toBe(false);
    expect(
      await teammate.resolveReadableAccount({
        deviceId: 'gateway-public-mbp',
        externalAccountId: 'ext-shared-device',
        provider: 'claude-code',
        workspaceRole: 'viewer',
      }),
    ).toBeNull();

    // An unrelated private account not signed in on the public device stays refused.
    expect(
      await teammate.canReadAccount(privateDeviceAccount.id, {
        deviceId: 'gateway-public-mbp',
        workspaceRole: 'member',
      }),
    ).toBe(false);

    // A private device belonging to another member stays refused.
    expect(
      await teammate.canReadAccount(privateDeviceAccount.id, {
        deviceId: 'gateway-private-mbp',
        workspaceRole: 'member',
      }),
    ).toBe(false);
  });

  it('authorizes read-only history via a public agent bound to an operable device or explicit account binding', async () => {
    const [publicDevice] = await serverDB
      .insert(devices)
      .values({
        deviceId: 'gateway-agent-public',
        identitySource: 'stable',
        userId: ownerId,
        visibility: 'public',
        workspaceId,
      })
      .returning();
    const [privateDevice] = await serverDB
      .insert(devices)
      .values({
        deviceId: 'gateway-agent-private',
        identitySource: 'stable',
        userId: ownerId,
        visibility: 'private',
        workspaceId,
      })
      .returning();

    await serverDB.insert(agents).values([
      {
        agencyConfig: { boundDeviceId: 'gateway-agent-public', executionTarget: 'device' },
        id: 'agt-public-shared-dev',
        userId: ownerId,
        visibility: 'public',
        workspaceId,
      },
      {
        agencyConfig: { boundDeviceId: 'gateway-agent-private', executionTarget: 'device' },
        id: 'agt-public-private-dev',
        userId: ownerId,
        visibility: 'public',
        workspaceId,
      },
      {
        agencyConfig: { boundDeviceId: 'gateway-agent-public', executionTarget: 'device' },
        id: 'agt-private-owner',
        userId: ownerId,
        visibility: 'private',
        workspaceId,
      },
    ]);

    const owner = new AgentQuotaService(serverDB, ownerId, workspaceId);
    const teammate = new AgentQuotaService(serverDB, teammateId, workspaceId);

    const publicDeviceAccount = (await owner.ingestSnapshot({
      deviceId: publicDevice.id,
      identity: { displayName: 'SharedDev', externalAccountId: 'ext-pub-dev' },
      provider: 'claude-code',
      readings: [reading(22)],
    }))!;
    const privateDeviceAccount = (await owner.ingestSnapshot({
      deviceId: privateDevice.id,
      identity: { displayName: 'PrivDev', externalAccountId: 'ext-priv-dev' },
      provider: 'claude-code',
      readings: [reading(70)],
    }))!;
    const boundAccount = (await owner.ingestSnapshot({
      identity: { displayName: 'BoundAcc', externalAccountId: 'ext-bound' },
      provider: 'claude-code',
      readings: [reading(50)],
    }))!;
    await new AgentAccountBindingModel(serverDB, ownerId, workspaceId).upsert({
      accountId: boundAccount.id,
      agentId: 'agt-public-shared-dev',
      role: QuotaBindingRole.pool,
    });

    // Public agent bound to public device grants read-only access to the device's login and bound account.
    expect(
      await teammate.canReadAccount(publicDeviceAccount.id, {
        agentId: 'agt-public-shared-dev',
        workspaceRole: 'member',
      }),
    ).toBe(true);
    expect(
      await teammate.canReadAccount(boundAccount.id, {
        agentId: 'agt-public-shared-dev',
        workspaceRole: 'member',
      }),
    ).toBe(true);

    // Public agent bound to a private device does NOT leak the private device's login.
    expect(
      await teammate.canReadAccount(privateDeviceAccount.id, {
        agentId: 'agt-public-private-dev',
        workspaceRole: 'member',
      }),
    ).toBe(false);

    // Another member's private agent never grants access.
    expect(
      await teammate.canReadAccount(publicDeviceAccount.id, {
        agentId: 'agt-private-owner',
        workspaceRole: 'member',
      }),
    ).toBe(false);
  });
});
