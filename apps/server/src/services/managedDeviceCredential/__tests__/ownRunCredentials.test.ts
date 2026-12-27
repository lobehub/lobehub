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
import { channelRunMetadata } from '@lobechat/types';
import { and, eq, inArray } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { deviceRouter } from '@/server/routers/lambda/device';

import { issueRunCredentialTicket, redeemOwnRunCredentials, redeemRunCredentials } from '../run';

const mock = vi.hoisted(() => ({
  env: vi.fn(),
  lookup: vi.fn(),
  personalCreds: vi.fn(),
  redis: vi.fn(),
  vault: vi.fn(),
  workspaceCreds: vi.fn(),
}));
vi.mock('@/business/server/credentialVault', () => ({ resolveCredentialVault: mock.vault }));
// A deployment without cloud computers still serves a person's own one.
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: { isAvailable: async () => false },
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
const operationId = randomUUID();
const deviceId = randomUUID();
const credentialId = 12;
const fixtureEnv = { DEEPSEEK_API_KEY: 'synthetic-value' };
const run = { deviceId, operationId, runWorkspaceId: workspaceId, userId };
const allowed = {
  ...channelRunMetadata({ requesterAuthored: true }),
  attachedCredentials: ['DEEPSEEK_API_KEY'],
};

const issue = (overrides: { userId?: string; workspaceId?: string } = {}) =>
  issueRunCredentialTicket(db, { ...run, ...overrides });
const redeemed = async (ticket: string | undefined, by = userId) =>
  redeemOwnRunCredentials(ticket!, by);
const record = (metadata: Record<string, unknown>) =>
  db.update(agentOperations).set({ metadata }).where(eq(agentOperations.id, operationId));

describe("saved keys on the requester's own computer", () => {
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
    mock.vault.mockResolvedValue(undefined);
    mock.lookup.mockResolvedValue({ id: credentialId, key: 'DEEPSEEK_API_KEY', type: 'kv-env' });
    mock.env.mockResolvedValue(fixtureEnv);
    mock.personalCreds.mockResolvedValue({ data: [{ id: credentialId }] });
    mock.workspaceCreds.mockResolvedValue({ data: [] });

    await db.insert(users).values([{ id: userId }, { id: teammate }]);
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Team', primaryOwnerId: teammate, slug: workspaceId });
    await db.insert(workspaceMembers).values({ userId, workspaceId });
    await db.insert(agentOperations).values({
      id: operationId,
      metadata: allowed,
      status: 'running',
      userId,
      workspaceId,
    });
    await db.insert(devices).values([
      { deviceId, identitySource: 'machine-id', userId },
      { deviceId, identitySource: 'machine-id', userId, visibility: 'public', workspaceId },
    ]);
  });

  afterEach(async () => {
    await db.delete(agentOperations).where(eq(agentOperations.id, operationId));
    await db.delete(users).where(inArray(users.id, [userId, teammate]));
  });

  it('gives them once, to the login of the person who sent the request', async () => {
    const ticket = await issue();
    expect(mock.env).not.toHaveBeenCalled();

    // Someone else's login cannot use the ticket, nor spend it.
    expect(await redeemed(ticket, teammate)).toBeNull();
    expect(await redeemed(ticket)).toEqual(fixtureEnv);
    expect(await redeemed(ticket)).toBeNull();
  });

  it('also serves a computer they connected to the workspace', async () => {
    expect(await redeemed(await issue({ workspaceId }))).toEqual(fixtureEnv);
  });

  it('never leaves for a computer a teammate connected', async () => {
    const shared = await issue({ workspaceId });
    await db
      .update(devices)
      .set({ userId: teammate })
      .where(and(eq(devices.deviceId, deviceId), eq(devices.workspaceId, workspaceId)));

    expect(await issue({ workspaceId })).toBeUndefined();
    expect(await redeemed(shared)).toBeNull();
    expect(mock.env).not.toHaveBeenCalled();
  });

  it('needs every request of the run to be typed by them, again at redemption', async () => {
    const ticket = await issue();
    await record({ ...allowed, ...channelRunMetadata({ requesterAuthored: false }) });

    expect(await issue()).toBeUndefined();
    expect(await redeemed(ticket)).toBeNull();
    expect(mock.env).not.toHaveBeenCalled();
  });

  it('cannot be redeemed as a managed cloud computer', async () => {
    const ticket = await issue();

    expect(
      await redeemRunCredentials(ticket!, {
        deviceId,
        expiresAt: Date.now() + 60_000,
        sub: userId,
      } as Parameters<typeof redeemRunCredentials>[1]),
    ).toBeNull();
  });

  it("refuses the workspace's shared keys and gives a private one of theirs", async () => {
    mock.personalCreds.mockResolvedValue({ data: [] });
    mock.workspaceCreds.mockResolvedValue({ data: [{ id: credentialId, visibility: 'public' }] });
    expect(await redeemed(await issue())).toBeNull();

    // A teammate's personal key shared into the workspace.
    mock.workspaceCreds.mockResolvedValue({
      data: [{ id: credentialId, ownerType: 'user', visibility: 'private' }],
    });
    expect(await redeemed(await issue())).toBeNull();
    expect(mock.env).not.toHaveBeenCalled();

    mock.workspaceCreds.mockResolvedValue({ data: [{ id: credentialId, visibility: 'private' }] });
    expect(await redeemed(await issue())).toEqual(fixtureEnv);
  });

  it('refuses a key another member granted, and any key whose owner is unknown', async () => {
    mock.vault.mockResolvedValue({ credentialId, userId: teammate });
    expect(await redeemed(await issue())).toBeNull();

    mock.vault.mockResolvedValue(undefined);
    mock.personalCreds.mockRejectedValue(new Error('offline'));
    expect(await redeemed(await issue())).toBeNull();
    expect(mock.env).not.toHaveBeenCalled();
  });

  it("gives a Task tick its allowed keys only when they are the computer owner's own", async () => {
    const tick = (taskCredentialOwner: string) => ({
      attachedCredentials: ['DEEPSEEK_API_KEY'],
      taskCredentialOwner,
      taskCredentialRun: true,
      taskRun: { taskId: 'task_1', trigger: 'schedule' },
    });

    // The Task's creator, whom the tick runs as, is also its responsible person.
    await record(tick(userId));
    expect(await redeemed(await issue())).toEqual(fixtureEnv);

    // A teammate is responsible: their keys never reach the creator's own computer.
    mock.env.mockClear();
    await record(tick(teammate));
    expect(await redeemed(await issue())).toBeNull();
    expect(mock.env).not.toHaveBeenCalled();
  });

  it("answers only the person's own login, never an API key or a run's token", async () => {
    const caller = (ctx: Record<string, unknown>) =>
      deviceRouter.createCaller({ serverDB: db, userId, ...ctx } as never);
    const ticket = (await issue())!;

    await expect(
      caller({ apiKeyScopes: null }).redeemRunCredentials({ ticket }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller({ oidcAuth: { purpose: 'hetero-operation', sub: userId } }).redeemRunCredentials({
        ticket,
      }),
    ).rejects.toThrow();
    // Nor does a refusal spend the ticket.
    await expect(
      caller({ oidcAuth: { sub: userId } }).redeemRunCredentials({ ticket }),
    ).resolves.toEqual({ env: fixtureEnv });
  });
});
