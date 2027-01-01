// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { LobeChatDatabase } from '@lobechat/database';
import {
  agentOperations,
  agents,
  devices,
  users,
  workspaceMembers,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { channelRunMetadata, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import deviceHonoApp from '@/server/router-hono/device';
import { deviceRouter } from '@/server/routers/lambda/device';

import { issueHandExecEnvTicket, redeemHandExecEnv, redeemOwnHandExecEnv } from '../run';

const mock = vi.hoisted(() => ({
  env: vi.fn(),
  lookup: vi.fn(),
  managedAvailable: vi.fn(),
  personalCreds: vi.fn(),
  redis: vi.fn(),
  validateManagedJWT: vi.fn(),
  vault: vi.fn(),
  workspaceCreds: vi.fn(),
}));

vi.mock('@/business/server/credentialVault', () => ({ resolveCredentialVault: mock.vault }));
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: { isAvailable: () => mock.managedAvailable() },
}));
vi.mock('@/libs/trpc/utils/internalJwt', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  validateManagedDeviceJWT: mock.validateManagedJWT,
}));
vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: {} }));
vi.mock('@/server/services/managedDeviceCredential/market', () => ({
  lookupManagedCredential: mock.lookup,
  resolveManagedCredentialEnv: mock.env,
}));
vi.mock('@/server/services/market', () => ({
  MarketService: class {
    market = {
      creds: { list: mock.personalCreds },
      organizations: { creds: () => ({ list: mock.workspaceCreds }) },
    };
  },
}));
vi.mock('@/server/services/redis/client', () => ({ getRedisServiceClient: mock.redis }));
vi.mock('@/database/core/web-server', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getServerDB: async () => db,
}));

let db: LobeChatDatabase;
const userId = randomUUID();
const teammate = randomUUID();
const workspaceId = randomUUID();
const agentId = randomUUID();
const operationId = randomUUID();
const brainDeviceId = randomUUID();
const handCloudDeviceId = randomUUID();
const handOwnDeviceId = randomUUID();
const credentialId = 77;
const githubEnv = { GITHUB_TOKEN: 'ghp_hand_exec_fixture_token' };

const handMetadata = (deviceId: string, deviceWorkspaceId?: string) => ({
  ...channelRunMetadata({ requesterAuthored: true }),
  attachedCredentials: ['GITHUB_TOKEN'],
  heteroHand: {
    deviceId,
    ...(deviceWorkspaceId ? { deviceWorkspaceId } : {}),
    mode: 'local-system',
  },
});

describe('Brain-Hand Hand exec env ticket issuance and redemption', () => {
  beforeAll(async () => {
    db = await getTestDB();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const entries = new Map<string, string>();
    mock.redis.mockResolvedValue({
      get: async (key: string) => entries.get(key) ?? null,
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
    mock.managedAvailable.mockResolvedValue(true);
    mock.vault.mockResolvedValue(undefined);
    mock.lookup.mockResolvedValue({ id: credentialId, key: 'GITHUB_TOKEN', type: 'kv-env' });
    mock.env.mockResolvedValue(githubEnv);
    mock.personalCreds.mockResolvedValue({ data: [{ id: credentialId }] });
    mock.workspaceCreds.mockResolvedValue({ data: [] });

    await db.insert(users).values([{ id: userId }, { id: teammate }]);
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Team', primaryOwnerId: teammate, slug: workspaceId });
    await db.insert(workspaceMembers).values({ userId, workspaceId });
    await db.insert(agents).values({
      agencyConfig: {
        heterogeneousProvider: {
          env: { CUSTOM_HAND_VAR: 'from-agent', PATH: '/blocked' },
          type: 'claude-code',
        },
      },
      id: agentId,
      userId,
      workspaceId,
    });
    await db.insert(devices).values([
      {
        deviceId: brainDeviceId,
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        userId,
        workspaceId,
      },
      {
        deviceId: handCloudDeviceId,
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        userId,
        workspaceId,
      },
      {
        deviceId: handOwnDeviceId,
        identitySource: 'machine-id',
        userId,
      },
    ]);
    await db.insert(agentOperations).values({
      agentId,
      id: operationId,
      metadata: handMetadata(handCloudDeviceId, workspaceId),
      status: 'running',
      userId,
      workspaceId,
    });
  });

  afterEach(async () => {
    await db.delete(agentOperations).where(eq(agentOperations.id, operationId));
    await db.delete(agents).where(eq(agents.id, agentId));
    await db.delete(users).where(inArray(users.id, [userId, teammate]));
  });

  it('redeems agentEnv and GITHUB_TOKEN repeatedly on the managed cloud Hand, refuses Brain and completed runs', async () => {
    const ticket = await issueHandExecEnvTicket(db, {
      agentType: 'claude-code',
      deviceId: handCloudDeviceId,
      hasAgentEnv: true,
      operationId,
      runWorkspaceId: workspaceId,
      userId,
      workspaceId,
    });
    expect(ticket).toBeTruthy();

    // Brain cloud device presenting its own managed JWT is refused.
    mock.validateManagedJWT.mockResolvedValue({
      deviceId: brainDeviceId,
      expiresAt: Date.now() + 60_000,
      sub: workspaceId,
      workspaceId,
    });
    const brainRes = await deviceHonoApp.request('/api/device/managed/run-credentials', {
      body: JSON.stringify({ ticket }),
      headers: { 'Authorization': 'Bearer brain-jwt', 'Content-Type': 'application/json' },
      method: 'POST',
    });
    expect(brainRes.status).toBe(403);

    // Hand cloud device presenting its managed JWT redeems both agentEnv and GITHUB_TOKEN,
    // and can redeem again on reconnect while the operation is still running.
    mock.validateManagedJWT.mockResolvedValue({
      deviceId: handCloudDeviceId,
      expiresAt: Date.now() + 60_000,
      sub: workspaceId,
      workspaceId,
    });
    const handRes1 = await deviceHonoApp.request('/api/device/managed/run-credentials', {
      body: JSON.stringify({ ticket }),
      headers: { 'Authorization': 'Bearer hand-jwt', 'Content-Type': 'application/json' },
      method: 'POST',
    });
    expect(handRes1.status).toBe(200);
    expect(await handRes1.json()).toEqual({
      agentEnv: { CUSTOM_HAND_VAR: 'from-agent' },
      credentials: githubEnv,
      env: githubEnv,
    });

    const handRes2 = await redeemHandExecEnv(ticket!, {
      deviceId: handCloudDeviceId,
      expiresAt: Date.now() + 60_000,
      sub: workspaceId,
      workspaceId,
    } as Parameters<typeof redeemHandExecEnv>[1]);
    expect(handRes2).toEqual({
      agentEnv: { CUSTOM_HAND_VAR: 'from-agent' },
      credentials: githubEnv,
    });

    // Once the operation completes, the same ticket stops working immediately.
    await db
      .update(agentOperations)
      .set({ status: 'done' })
      .where(eq(agentOperations.id, operationId));
    const afterEnd = await deviceHonoApp.request('/api/device/managed/run-credentials', {
      body: JSON.stringify({ ticket }),
      headers: { 'Authorization': 'Bearer hand-jwt', 'Content-Type': 'application/json' },
      method: 'POST',
    });
    expect(afterEnd.status).toBe(403);
  });

  it("redeems on the requester's own Hand device via tRPC, while refusing Brain's hetero-operation JWT", async () => {
    await db
      .update(agentOperations)
      .set({ metadata: handMetadata(handOwnDeviceId) })
      .where(eq(agentOperations.id, operationId));

    const ticket = await issueHandExecEnvTicket(db, {
      agentType: 'claude-code',
      deviceId: handOwnDeviceId,
      hasAgentEnv: true,
      operationId,
      runWorkspaceId: workspaceId,
      userId,
    });
    expect(ticket).toBeTruthy();

    const caller = (ctx: Record<string, unknown>) =>
      deviceRouter.createCaller({ serverDB: db, userId, ...ctx } as never);

    // Brain's operation token and API keys cannot redeem the ticket.
    await expect(
      caller({ apiKeyScopes: null }).redeemRunCredentials({ ticket: ticket! }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller({ oidcAuth: { purpose: 'hetero-operation', sub: userId } }).redeemRunCredentials({
        ticket: ticket!,
      }),
    ).rejects.toThrow();

    // Teammate's own login cannot redeem it either.
    expect(await redeemOwnHandExecEnv(ticket!, teammate)).toBeNull();

    // Requester's own login on Hand redeems both agentEnv and GITHUB_TOKEN.
    await expect(
      caller({ oidcAuth: { sub: userId } }).redeemRunCredentials({ ticket: ticket! }),
    ).resolves.toEqual({
      agentEnv: { CUSTOM_HAND_VAR: 'from-agent' },
      credentials: githubEnv,
      env: githubEnv,
    });
  });

  it('issues no ticket when the operation has neither agentEnv nor allowed credentials', async () => {
    await db
      .update(agentOperations)
      .set({
        metadata: {
          heteroHand: {
            deviceId: handCloudDeviceId,
            deviceWorkspaceId: workspaceId,
            mode: 'local-system',
          },
        },
      })
      .where(eq(agentOperations.id, operationId));

    const ticket = await issueHandExecEnvTicket(db, {
      agentType: 'claude-code',
      deviceId: handCloudDeviceId,
      hasAgentEnv: false,
      operationId,
      runWorkspaceId: workspaceId,
      userId,
      workspaceId,
    });
    expect(ticket).toBeUndefined();
  });
});
