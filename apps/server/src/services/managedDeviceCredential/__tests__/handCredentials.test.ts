// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { LobeChatDatabase } from '@lobechat/database';
import {
  agentOperations,
  devices,
  users,
  workspaceMembers,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { channelRunMetadata, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { handCredentialKeys, issueHandCredentialTicket, redeemRunCredentials } from '../run';

const mock = vi.hoisted(() => ({ env: vi.fn(), lookup: vi.fn(), redis: vi.fn() }));
vi.mock('@/business/server/credentialVault', () => ({
  resolveCredentialVault: async () => undefined,
}));
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: { isAvailable: async () => true },
}));
vi.mock('@/server/services/managedDeviceCredential/market', () => ({
  lookupManagedCredential: mock.lookup,
  resolveManagedCredentialEnv: mock.env,
}));
vi.mock('@/server/services/redis/client', () => ({ getRedisServiceClient: mock.redis }));
vi.mock('@/database/core/web-server', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getServerDB: async () => db,
}));

let db: LobeChatDatabase;
const userId = randomUUID();
const workspaceId = randomUUID();
const operationId = randomUUID();
const hand = randomUUID();
const brain = randomUUID();
const ownComputer = randomUUID();
const env = { GITHUB_TOKEN: 'synthetic-value' };

const metadata = (heteroHand: Record<string, unknown>, requesterAuthored = true) => ({
  ...channelRunMetadata({ requesterAuthored }),
  attachedCredentials: ['GITHUB_TOKEN'],
  heteroHand,
});
const onHand = metadata({ deviceId: hand, deviceWorkspaceId: workspaceId, mode: 'local-system' });
const record = (set: Partial<typeof agentOperations.$inferInsert>) =>
  db.update(agentOperations).set(set).where(eq(agentOperations.id, operationId));
const issue = (deviceId = hand) =>
  issueHandCredentialTicket(db, { deviceId, operationId, runWorkspaceId: workspaceId, userId });
const redeem = (ticket: string | undefined, deviceId = hand) =>
  redeemRunCredentials(ticket!, {
    deviceId,
    expiresAt: Date.now() + 60_000,
    sub: workspaceId,
    workspaceId,
  } as Parameters<typeof redeemRunCredentials>[1]);

describe('saved keys of a Brain-Hand run', () => {
  beforeAll(async () => {
    db = await getTestDB();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const entries = new Map<string, string>();
    mock.redis.mockResolvedValue({
      getdel: async (key: string) => {
        const value = entries.get(key);
        entries.delete(key);
        return value ?? null;
      },
      set: async (key: string, value: string) => {
        entries.set(key, value);
        return 'OK';
      },
    });
    mock.lookup.mockResolvedValue({ id: 12, key: 'GITHUB_TOKEN', type: 'kv-env' });
    mock.env.mockResolvedValue(env);

    await db.insert(users).values({ id: userId });
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Team', primaryOwnerId: userId, slug: workspaceId });
    await db.insert(workspaceMembers).values({ userId, workspaceId });
    await db
      .insert(agentOperations)
      .values({ id: operationId, metadata: onHand, status: 'running', userId, workspaceId });
    await db.insert(devices).values([
      ...[hand, brain].map((deviceId) => ({
        deviceId,
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        userId,
        visibility: 'public' as const,
        workspaceId,
      })),
      {
        deviceId: ownComputer,
        identitySource: 'machine-id' as const,
        userId,
        visibility: 'public' as const,
        workspaceId,
      },
    ]);
  });

  afterEach(async () => {
    await db.delete(agentOperations).where(eq(agentOperations.id, operationId));
    await db.delete(users).where(inArray(users.id, [userId]));
  });

  it('reach the Hand once per command, and never the Brain that asked for the ticket', async () => {
    const ticket = await issue();
    expect(ticket).toBeTruthy();
    expect(mock.env).not.toHaveBeenCalled();

    expect(await redeem(ticket, brain)).toBeNull();
    expect(mock.env).not.toHaveBeenCalled();
    expect(await redeem(ticket)).toEqual(env);
    expect(await redeem(ticket)).toBeNull();
    // The next command of the same run.
    expect(await redeem(await issue())).toEqual(env);
  });

  it('go only to the device the server recorded as the Hand', async () => {
    expect(await issue(brain)).toBeUndefined();
    await record({ metadata: metadata({ mode: 'cloud-sandbox' }) });
    expect(await issue()).toBeUndefined();
    await record({ metadata: { ...onHand, heteroHand: undefined } });
    expect(await issue()).toBeUndefined();
  });

  it('stop when the run ends or answers words its requester did not type', async () => {
    const ticket = await issue();
    await record({ metadata: { ...onHand, ...channelRunMetadata({ requesterAuthored: false }) } });
    expect(await issue()).toBeUndefined();
    expect(await redeem(ticket)).toBeNull();

    await record({ metadata: onHand, status: 'done' });
    expect(await issue()).toBeUndefined();
    expect(mock.env).not.toHaveBeenCalled();
  });

  it('stay behind, and are not announced, when the Hand is not a cloud computer', async () => {
    const run = { operationId, runWorkspaceId: workspaceId, userId, workspaceId };
    expect(await handCredentialKeys(db, { ...run, deviceId: hand })).toEqual(['GITHUB_TOKEN']);
    expect(await handCredentialKeys(db, { ...run, deviceId: ownComputer })).toEqual([]);

    await record({
      metadata: metadata({
        deviceId: ownComputer,
        deviceWorkspaceId: workspaceId,
        mode: 'local-system',
      }),
    });
    expect(await issue(ownComputer)).toBeUndefined();
  });
});
