// @vitest-environment node
import { randomUUID } from 'node:crypto';

import type { LobeChatDatabase } from '@lobechat/database';
import {
  agentOperations,
  devices,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { and, eq, inArray } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { deviceRouter } from '@/server/routers/lambda/device';
import type { ToolExecutionContext } from '@/server/services/toolExecution/types';

import {
  issueDeviceCredentialCommand,
  redeemManagedCredentialCommand,
  redeemOwnCredentialCommand,
} from '../command';
import {
  authorizeDeviceCredential,
  checkDeviceCredential,
  runWithDeviceCredential,
} from '../tools';

const mock = vi.hoisted(() => ({
  env: vi.fn(),
  lookup: vi.fn(),
  lookupFile: vi.fn(),
  online: vi.fn(),
  personalCreds: vi.fn(),
  redis: vi.fn(),
  resolveFile: vi.fn(),
  run: vi.fn(),
  vault: vi.fn(),
  workspaceCreds: vi.fn(),
}));

vi.mock('@/business/server/credentialVault', () => ({ resolveCredentialVault: mock.vault }));
// Even when managed cloud computers are disabled, own self-connected devices must work.
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: { isAvailable: async () => false },
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    readDeviceList: mock.online,
    runManagedCredentialCommand: mock.run,
  },
}));
vi.mock('@/server/services/managedDeviceCredential/market', () => ({
  lookupManagedCredential: mock.lookup,
  lookupOwnFileCredential: mock.lookupFile,
  resolveManagedCredentialEnv: mock.env,
  resolveOwnFileCredential: mock.resolveFile,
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
const topicId = randomUUID();
const deviceId = randomUUID();
const credentialId = 42;
const fixtureEnv = { MY_API_TOKEN: 'synthetic-secret' };

const makeCtx = (overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext => ({
  activeDeviceId: deviceId,
  activeDeviceScope: 'personal',
  enabledToolIds: ['lobe-creds', 'lobe-local-system'],
  executionPlan: { deviceId, kind: 'device', target: 'device' },
  operationId,
  serverDB: db,
  toolManifestMap: {},
  topicId,
  userId,
  userInterventionConfig: { approvalMode: 'auto-run' },
  workspaceId,
  ...overrides,
});

describe('own remote device vault credential delivery and permission boundary', () => {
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
    mock.lookup.mockResolvedValue({
      envNames: ['MY_API_TOKEN'],
      id: credentialId,
      key: 'my-api',
      type: 'kv-env',
    });
    mock.lookupFile.mockResolvedValue(null);
    mock.env.mockResolvedValue(fixtureEnv);
    mock.resolveFile.mockResolvedValue(null);
    mock.online.mockResolvedValue([{ deviceId, online: true }]);
    mock.run.mockResolvedValue({ exitCode: 0, stdout: 'ok', success: true });
    mock.personalCreds.mockResolvedValue({ data: [{ id: credentialId }] });
    mock.workspaceCreds.mockResolvedValue({ data: [] });

    await db.insert(users).values([{ id: userId }, { id: teammate }]);
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Team', primaryOwnerId: teammate, slug: workspaceId });
    await db.insert(workspaceMembers).values({ userId, workspaceId });
    await db.insert(topics).values({ id: topicId, userId, workspaceId });
    await db.insert(agentOperations).values({
      id: operationId,
      metadata: {},
      status: 'running',
      topicId,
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
    await db.delete(topics).where(eq(topics.id, topicId));
    await db.delete(users).where(inArray(users.id, [userId, teammate]));
  });

  it('allows own personal vault credentials on own personal remote device (even in a workspace run)', async () => {
    const ctx = makeCtx();
    const check = await checkDeviceCredential(ctx, { key: 'my-api' });
    expect(check.success).toBe(true);
    if (!('state' in check)) throw new Error('expected approval reference state');

    const auth = await authorizeDeviceCredential(ctx, check.state);
    expect(auth.success).toBe(true);

    const runResult = await runWithDeviceCredential(ctx, {
      command: 'echo ready',
      credentialKey: 'my-api',
    });
    expect(runResult.success).toBe(true);
    expect(mock.run).toHaveBeenCalledWith(
      { deviceId, userId, workspaceId: undefined },
      expect.any(String),
      { computer: 'own' },
    );

    const ticket = mock.run.mock.calls[0][1] as string;
    // Teammate cannot redeem or burn the ticket.
    expect(await redeemOwnCredentialCommand(ticket, teammate)).toBeNull();
    // Managed endpoint cannot redeem an own-device ticket.
    expect(
      await redeemManagedCredentialCommand(ticket, {
        deviceId,
        expiresAt: Date.now() + 60_000,
        sub: userId,
      } as Parameters<typeof redeemManagedCredentialCommand>[1]),
    ).toBeNull();
    // Requester redeems once; second redemption fails.
    expect(await redeemOwnCredentialCommand(ticket, userId)).toEqual({
      command: 'echo ready',
      cwd: undefined,
      env: fixtureEnv,
      operationId,
      sandbox: false,
      sandboxNetwork: false,
    });
    expect(await redeemOwnCredentialCommand(ticket, userId)).toBeNull();
  });

  it('delivers own file credentials to own device and refuses workspace shared or teammate-granted credentials', async () => {
    const ctx = makeCtx({ activeDeviceScope: 'workspace' });

    // Workspace public shared credential is refused on own device.
    mock.personalCreds.mockResolvedValue({ data: [] });
    mock.workspaceCreds.mockResolvedValue({ data: [{ id: credentialId, visibility: 'public' }] });
    expect((await checkDeviceCredential(ctx, { key: 'my-api' })).success).toBe(false);

    // Teammate-granted credential is refused on own device.
    mock.vault.mockResolvedValue({ credentialId, userId: teammate });
    expect((await checkDeviceCredential(ctx, { key: 'my-api' })).success).toBe(false);

    // Own file credential succeeds and redeems file payload.
    mock.vault.mockResolvedValue(undefined);
    mock.personalCreds.mockResolvedValue({ data: [{ id: credentialId }] });
    mock.lookup.mockResolvedValue(null);
    mock.lookupFile.mockResolvedValue({
      fileName: 'sa.json',
      id: credentialId,
      key: 'gcp-sa',
      type: 'file',
    });
    mock.env.mockResolvedValue(null);
    mock.resolveFile.mockResolvedValue({
      contentBase64: Buffer.from('{"key":"val"}').toString('base64'),
      envName: 'GOOGLE_APPLICATION_CREDENTIALS',
      fileName: 'sa.json',
      key: 'gcp-sa',
    });

    const check = await checkDeviceCredential(ctx, { key: 'gcp-sa' });
    expect(check.success).toBe(true);
    expect(check.content).toContain('sa.json');
    if (!('state' in check)) throw new Error('expected approval reference state');

    const auth = await authorizeDeviceCredential(ctx, check.state);
    expect(auth.success).toBe(true);

    const issued = await issueDeviceCredentialCommand({
      command: 'cat "$GOOGLE_APPLICATION_CREDENTIALS"',
      credentialId,
      deviceId,
      deviceScope: 'workspace',
      key: 'gcp-sa',
      operationId,
      sandbox: false,
      sandboxNetwork: false,
      topicId,
      userId,
      workspaceId,
    });
    expect(issued.computer).toBe('own');

    const redeemed = await redeemOwnCredentialCommand(issued.ticket, userId);
    expect(redeemed).toMatchObject({
      command: 'cat "$GOOGLE_APPLICATION_CREDENTIALS"',
      env: {},
      files: [
        {
          envName: 'GOOGLE_APPLICATION_CREDENTIALS',
          fileName: 'sa.json',
          key: 'gcp-sa',
        },
      ],
    });
  });

  it("refuses another member's self-connected workspace device", async () => {
    await db
      .update(devices)
      .set({ userId: teammate })
      .where(and(eq(devices.deviceId, deviceId), eq(devices.workspaceId, workspaceId)));

    const ctx = makeCtx({ activeDeviceScope: 'workspace' });
    const check = await checkDeviceCredential(ctx, { key: 'my-api' });
    expect(check.success).toBe(false);
    expect(check.content).toMatch(/self-connected/i);
    expect(mock.lookup).not.toHaveBeenCalled();
  });

  it("restricts device.redeemCredentialCommand to the person's own OIDC login", async () => {
    const ctx = makeCtx();
    const check = await checkDeviceCredential(ctx, { key: 'my-api' });
    if (!('state' in check)) throw new Error('expected approval reference state');
    await authorizeDeviceCredential(ctx, check.state);
    const issued = await issueDeviceCredentialCommand({
      command: 'echo ok',
      credentialId,
      deviceId,
      deviceScope: 'personal',
      key: 'my-api',
      operationId,
      sandbox: false,
      sandboxNetwork: false,
      topicId,
      userId,
      workspaceId,
    });

    const caller = (callerCtx: Record<string, unknown>) =>
      deviceRouter.createCaller({ serverDB: db, userId, ...callerCtx } as never);

    await expect(
      caller({ apiKeyScopes: null }).redeemCredentialCommand({ ticket: issued.ticket }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller({ oidcAuth: { purpose: 'hetero-operation', sub: userId } }).redeemCredentialCommand({
        ticket: issued.ticket,
      }),
    ).rejects.toThrow();
    // Ticket was not burned by rejected callers.
    await expect(
      caller({ oidcAuth: { sub: userId } }).redeemCredentialCommand({ ticket: issued.ticket }),
    ).resolves.toMatchObject({ command: 'echo ok', env: fixtureEnv });
  });
});
