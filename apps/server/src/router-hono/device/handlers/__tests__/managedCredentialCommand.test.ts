// @vitest-environment node
import { generateKeyPairSync, randomUUID } from 'node:crypto';

import type { LobeChatDatabase } from '@lobechat/database';
import {
  agentOperations,
  devices,
  topics,
  users,
  userSettings,
  workspaceMembers,
  workspaces,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { channelRunMetadata, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { signManagedDeviceToken, signUserJWT } from '@/libs/trpc/utils/internalJwt';
import { IoRedisRedisProvider } from '@/server/modules/Redis/redis';
import { approvedCredentialReferences } from '@/server/services/managedDeviceCredential/approval';
import { issueManagedCredentialCommand } from '@/server/services/managedDeviceCredential/command';
import { issueRunCredentialTicket } from '@/server/services/managedDeviceCredential/run';
import {
  authorizeDeviceCredential,
  checkDeviceCredential,
} from '@/server/services/managedDeviceCredential/tools';
import { localSystemRuntime } from '@/server/services/toolExecution/serverRuntimes/localSystem';
import type { ToolExecutionContext } from '@/server/services/toolExecution/types';

import app from '../../index';

const mock = vi.hoisted(() => ({
  authEnv: { JWKS_KEY: '' },
  vault: vi.fn(),
  env: vi.fn(),
  lookup: vi.fn(),
  online: vi.fn(),
  redis: vi.fn(),
  run: vi.fn(),
}));
vi.mock('@/envs/auth', () => ({ authEnv: mock.authEnv }));
vi.mock('@/business/server/credentialVault', () => ({
  resolveCredentialVault: mock.vault,
}));
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: { isAvailable: async () => true },
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { readDeviceList: mock.online, runManagedCredentialCommand: mock.run },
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

const post = (token: string | null, body: unknown, path = 'credential-command') =>
  app.request(`/api/device/managed/${path}`, {
    body: JSON.stringify(body),
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    method: 'POST',
  });

let db: LobeChatDatabase;
let realRedis: IoRedisRedisProvider | undefined;
const deviceId = 'fixture-managed-device';
const fixtureEnv = { FIXTURE_VALUE: 'synthetic-market-value' };
const userId = randomUUID();
// Collisions across the two principal kinds are intentional in this fixture.
const workspaceId = userId;
const enroller = randomUUID();
const input = {
  command: 'fixture-cli status',
  credentialId: 12,
  cwd: '/fixture',
  deviceId,
  key: 'fixture',
  operationId: randomUUID(),
  sandbox: true,
  sandboxNetwork: false,
  topicId: randomUUID(),
  userId,
  workspaceId,
};
const approved = { credentialId: input.credentialId, deviceId, key: input.key, workspaceId };
const deviceToken = async (
  sub: string = workspaceId,
  ws: string | null = workspaceId,
  id = deviceId,
) =>
  (
    await signManagedDeviceToken({
      deviceId: id,
      expiresIn: 300,
      sub,
      workspaceId: ws ?? undefined,
    })
  ).token;

describe('managed credential command exchange', () => {
  beforeAll(async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    mock.authEnv.JWKS_KEY = JSON.stringify({
      keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'fixture' }],
    });
    db = await getTestDB();
    const url = process.env.MANAGED_COMMAND_TEST_REDIS_URL; // opt in only with a disposable Redis ≥6.2
    if (url) {
      realRedis = new IoRedisRedisProvider({
        enabled: true,
        prefix: `managed-command-test:${randomUUID()}`,
        tls: false,
        url,
      });
      await realRedis.initialize();
    }
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const entries = new Map<string, string>();
    mock.redis.mockResolvedValue(
      realRedis ?? {
        getdel: async (key: string) => {
          const value = entries.get(key);
          entries.delete(key);
          return value ?? null;
        },
        set: async (key: string, value: string, options: { nx: boolean; px: number }) => {
          expect(options).toEqual({ nx: true, px: 60_000 });
          if (entries.has(key)) return null;
          entries.set(key, value);
          return 'OK';
        },
      },
    );
    mock.online.mockResolvedValue([{ deviceId, online: true }]);
    mock.env.mockResolvedValue(fixtureEnv);
    mock.vault.mockResolvedValue(undefined);
    await db.insert(users).values([{ id: userId }, { id: enroller }]);
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Fixture', primaryOwnerId: enroller, slug: workspaceId });
    await db.insert(workspaceMembers).values({ userId, workspaceId });
    await db.insert(topics).values({ id: input.topicId, userId, workspaceId });
    await db.insert(agentOperations).values({
      id: input.operationId,
      metadata: { managedCredentialApprovals: [approved] },
      status: 'running',
      topicId: input.topicId,
      userId,
      workspaceId,
    });
    await db.insert(devices).values([
      { deviceId, identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, userId },
      {
        deviceId,
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        userId: enroller,
        visibility: 'public',
        workspaceId,
      },
    ]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.delete(agentOperations).where(eq(agentOperations.id, input.operationId));
    await db.delete(users).where(inArray(users.id, [enroller, userId]));
  });
  afterAll(async () => {
    await realRedis?.disconnect();
  });

  it('gives an external run what its requester allowed, once, and only on its managed device', async () => {
    const run = { deviceId, operationId: input.operationId, runWorkspaceId: workspaceId, userId };
    const issue = (device: { workspaceId?: string } = { workspaceId }) =>
      issueRunCredentialTicket(db, { ...run, ...device });
    const record = (metadata: Record<string, unknown>) =>
      db.update(agentOperations).set({ metadata }).where(eq(agentOperations.id, input.operationId));
    const allowed = {
      ...channelRunMetadata({ requesterAuthored: true }),
      attachedCredentials: ['GITHUB_TOKEN'],
    };
    mock.lookup.mockResolvedValue({ id: 12, key: 'GITHUB_TOKEN', type: 'kv-env' });
    const redeem = (token: string, ticket?: string) => post(token, { ticket }, 'run-credentials');

    // Nothing allowed, or a request the requester did not type.
    expect(await issue()).toBeUndefined();
    await record({ ...allowed, ...channelRunMetadata({ requesterAuthored: false }) });
    expect(await issue()).toBeUndefined();
    await record({ attachedCredentials: ['GITHUB_TOKEN'] });
    expect(await issue()).toBeUndefined();

    await record(allowed);
    expect(await issue({ workspaceId: randomUUID() })).toBeUndefined();
    const ticket = await issue();
    expect(mock.env).not.toHaveBeenCalled();
    // Another device cannot use the ticket, nor spend it.
    const other = await deviceToken(workspaceId, workspaceId, 'other-device');
    expect((await redeem(other, ticket)).status).toBe(403);
    const response = await redeem(await deviceToken(), ticket);
    expect(await response.json()).toEqual({ env: fixtureEnv });
    expect(mock.lookup).toHaveBeenCalledWith(userId, workspaceId, 'GITHUB_TOKEN', {
      includePrivate: true,
    });
    expect((await redeem(await deviceToken(), ticket)).status).toBe(403);

    // The requester's own cloud computer serves their workspace run too.
    const personal = await issue({});
    expect((await redeem(await deviceToken(userId, null), personal)).status).toBe(200);

    // Someone else's text joined the run after the ticket was issued.
    const stale = await issue();
    await record({ ...allowed, ...channelRunMetadata({ requesterAuthored: false }) });
    expect((await redeem(await deviceToken(), stale)).status).toBe(403);

    await record(allowed);
    await db
      .update(devices)
      .set({ identitySource: 'machine-id' })
      .where(eq(devices.deviceId, deviceId));
    expect(await issue()).toBeUndefined();
  });

  it("gives a run in the requester's own conversation the keys allowed on its card there", async () => {
    const run = { deviceId, operationId: input.operationId, runWorkspaceId: workspaceId, userId };
    const record = (metadata: Record<string, unknown>) =>
      db.update(agentOperations).set({ metadata }).where(eq(agentOperations.id, input.operationId));
    mock.lookup.mockResolvedValue({ id: 12, key: 'GITHUB_TOKEN', type: 'kv-env' });

    // The keys alone are not enough: only the dispatcher's mark says the requester typed the turn.
    await record({ attachedCredentials: ['GITHUB_TOKEN'] });
    expect(await issueRunCredentialTicket(db, { ...run, workspaceId })).toBeUndefined();

    await record({ attachedCredentials: ['GITHUB_TOKEN'], topicCredentialRun: true });
    const ticket = await issueRunCredentialTicket(db, { ...run, workspaceId });
    const response = await post(await deviceToken(), { ticket }, 'run-credentials');
    expect(await response.json()).toEqual({ env: fixtureEnv });
    // Their own private credential, as on a Channel card they allowed.
    expect(mock.lookup).toHaveBeenCalledWith(userId, workspaceId, 'GITHUB_TOKEN', {
      includePrivate: true,
    });

    // A Channel run whose requester did not type every request stays refused, mark or not.
    await record({
      ...channelRunMetadata({ requesterAuthored: false }),
      attachedCredentials: ['GITHUB_TOKEN'],
      topicCredentialRun: true,
    });
    expect(await issueRunCredentialTicket(db, { ...run, workspaceId })).toBeUndefined();
  });

  it('keeps lookup read-only and requires an exact human-approved reference before shell dispatch', async () => {
    const ctx: ToolExecutionContext = {
      activeDeviceId: deviceId,
      enabledToolIds: ['lobe-creds', 'lobe-local-system'],
      executionPlan: { deviceId, kind: 'device', target: 'device' },
      operationId: input.operationId,
      serverDB: db,
      toolManifestMap: {},
      topicId: input.topicId,
      userId,
      workspaceId,
    };
    const updateGrants = (refs: unknown[]) =>
      db
        .update(agentOperations)
        .set({ metadata: { managedCredentialApprovals: refs } })
        .where(eq(agentOperations.id, input.operationId));
    await updateGrants([]);
    mock.lookup.mockResolvedValue({
      envNames: ['FIXTURE_TOKEN'],
      id: 12,
      key: 'fixture',
      type: 'kv-env',
    });
    const lookup = await checkDeviceCredential(ctx, { key: 'fixture' });
    expect(lookup).toMatchObject({
      content: expect.stringContaining('FIXTURE_TOKEN'),
      state: approved,
      success: true,
    });
    expect(mock.online).not.toHaveBeenCalled();
    expect(mock.env).not.toHaveBeenCalled();
    expect((await authorizeDeviceCredential(ctx, approved)).success).toBe(false);
    const shell = await localSystemRuntime.factory(ctx);
    const args = { command: 'fixture-cli status', credentialKey: 'fixture' };
    expect((await shell.runCommand(args)).success).toBe(false);
    expect(mock.run).not.toHaveBeenCalled();

    if (!('state' in lookup)) throw new Error('Missing approval reference');
    const plugin = {
      apiName: 'authorizeDeviceCredential',
      arguments: JSON.stringify(lookup.state),
      id: 'tool-fixture',
      identifier: 'lobe-creds',
      intervention: { operationId: 'parked', status: 'pending' as const },
      type: 'builtin',
      userId,
    };
    const refs = await approvedCredentialReferences(
      [{ plugin }],
      userId,
      workspaceId,
      'parked',
      async () => undefined,
    );
    await updateGrants(refs);
    expect((await authorizeDeviceCredential(ctx, approved)).success).toBe(true);
    expect((await shell.runCommand({ ...args, run_in_background: true })).success).toBe(false);
    const token = await deviceToken();
    mock.run.mockImplementation(async (address, ticket) => {
      expect(address).toEqual({ deviceId, userId, workspaceId });
      const redeemed = await post(token, { ticket });
      expect(redeemed.status).toBe(200);
      expect(await redeemed.json()).toMatchObject({ command: args.command, env: fixtureEnv });
      return { exitCode: 0, stdout: 'fixture status: ok', success: true };
    });
    expect(await shell.runCommand(args)).toMatchObject({
      content: expect.stringContaining('fixture status: ok'),
      success: true,
    });
    expect(mock.run).toHaveBeenCalledTimes(1);

    // A failure without an exit code says why, in fixed words: the device's own text never passes.
    for (const [reason, text] of [
      ['isolation', 'retrying will not help'],
      ['start', 'was not started'],
      ['timeout', '20-second limit'],
      ['output', '64 KB'],
      ['offline', 'not connected right now'],
      ['no_cli', 'restart this computer'],
      ['outdated', 'CLI on this computer is too old'],
      ['unmanaged', 'cannot use saved credentials'],
      ['no_answer', 'did not answer in time'],
      [undefined, 'no exit code or reason'],
      ['device-text', 'no exit code or reason'],
    ] as const) {
      mock.run.mockResolvedValueOnce({ error: 'device-text', reason, success: false });
      const failure = await shell.runCommand(args);
      expect(failure).toMatchObject({
        content: expect.stringContaining(text),
        error: { message: expect.stringContaining(text), type: 'CommandFailed' },
        success: false,
      });
      expect(JSON.stringify(failure)).not.toContain('device-text');
    }
    // The usual case of an offline computer: it is noticed before the command is sent.
    mock.run.mockClear();
    mock.online.mockResolvedValueOnce([{ deviceId, online: false }]);
    expect(await shell.runCommand(args)).toMatchObject({
      content: expect.stringContaining('not connected right now'),
      success: false,
    });
    mock.online.mockResolvedValueOnce(null);
    expect((await shell.runCommand(args)).content).not.toContain('not connected');
    expect(mock.run).not.toHaveBeenCalled();
    mock.run.mockResolvedValueOnce({ exitCode: 7, stderr: 'fixture stderr', success: false });
    expect((await shell.runCommand(args)).content).toBe(
      'Command failed with exit code 7\n\nStderr:\nfixture stderr',
    );
    expect(
      (await checkDeviceCredential({ ...ctx, activeDeviceScope: 'personal' }, { key: 'fixture' }))
        .success,
    ).toBe(false);
    expect(
      (await checkDeviceCredential({ ...ctx, enabledToolIds: [] }, { key: 'fixture' })).success,
    ).toBe(false);
    expect(mock.lookup).toHaveBeenCalledTimes(1);
  });

  it('says why a run cannot use a credential instead of calling every computer self-connected', async () => {
    const ctx: ToolExecutionContext = {
      activeDeviceId: deviceId,
      enabledToolIds: ['lobe-creds', 'lobe-local-system'],
      executionPlan: { deviceId, kind: 'device', target: 'device' },
      operationId: input.operationId,
      serverDB: db,
      toolManifestMap: {},
      topicId: input.topicId,
      userId,
      workspaceId,
    };
    const check = async (overrides: Partial<ToolExecutionContext> = {}) => {
      const result = await checkDeviceCredential({ ...ctx, ...overrides }, { key: 'fixture' });
      expect(result.success).toBe(false);
      return result.content;
    };
    const selfConnected = /self-connected/i;
    await db
      .update(agentOperations)
      .set({ metadata: { managedCredentialApprovals: [] } })
      .where(eq(agentOperations.id, input.operationId));

    // A managed computer that is only missing approval is told to request it.
    const shell = await localSystemRuntime.factory(ctx);
    const unapproved = await shell.runCommand({
      command: 'fixture-cli status',
      credentialKey: 'fixture',
    });
    expect(unapproved.success).toBe(false);
    expect(unapproved.content).toMatch(/request authorization/i);
    expect(unapproved.content).not.toMatch(selfConnected);

    expect(await check({ enabledToolIds: ['lobe-local-system'] })).toMatch(
      /credentials tool is not enabled/i,
    );
    expect(await check({ executionPlan: { kind: 'sandbox', target: 'sandbox' } })).toMatch(
      /does not execute commands on a selected computer/i,
    );
    expect(await check({ activeDeviceScope: 'personal' })).toMatch(/different space/i);
    const notManagedRelated: Partial<ToolExecutionContext>[] = [
      { enabledToolIds: ['lobe-local-system'] },
      { executionPlan: { kind: 'sandbox', target: 'sandbox' } },
      { activeDeviceScope: 'personal' },
    ];
    for (const overrides of notManagedRelated)
      expect(await check(overrides)).not.toMatch(selfConnected);

    await db
      .update(agentOperations)
      .set({ status: 'done' })
      .where(eq(agentOperations.id, input.operationId));
    const ended = await check();
    expect(ended).toMatch(/no longer use saved credentials/i);
    expect(ended).not.toMatch(selfConnected);
    await db
      .update(agentOperations)
      .set({ status: 'running' })
      .where(eq(agentOperations.id, input.operationId));

    // Only a computer that really cannot receive credentials (another member's
    // self-connected device) is called self-connected.
    await db
      .update(devices)
      .set({ identitySource: 'machine-id', userId: enroller })
      .where(eq(devices.deviceId, deviceId));
    expect(await check()).toMatch(selfConnected);
    expect(mock.lookup).not.toHaveBeenCalled();
  });

  it('lets the run approval policy grant only the reference the lookup resolves for the selected computer', async () => {
    const ctx: ToolExecutionContext = {
      activeDeviceId: deviceId,
      enabledToolIds: ['lobe-creds', 'lobe-local-system'],
      executionPlan: { deviceId, kind: 'device', target: 'device' },
      operationId: input.operationId,
      serverDB: db,
      toolManifestMap: {},
      topicId: input.topicId,
      userId,
      workspaceId,
    };
    const grants = async () => {
      const [row] = await db
        .select({ metadata: agentOperations.metadata })
        .from(agentOperations)
        .where(eq(agentOperations.id, input.operationId));
      return (row.metadata as { managedCredentialApprovals?: unknown[] })
        .managedCredentialApprovals;
    };
    const reset = () =>
      db
        .update(agentOperations)
        .set({ metadata: { managedCredentialApprovals: [] } })
        .where(eq(agentOperations.id, input.operationId));
    const authorize = (
      userInterventionConfig: ToolExecutionContext['userInterventionConfig'],
      ref: object = approved,
    ) => authorizeDeviceCredential({ ...ctx, userInterventionConfig }, ref);
    await reset();
    mock.lookup.mockResolvedValue({ id: 12, key: 'fixture', type: 'kv-env' });

    // A mode that asks stays closed until a person approves the card.
    const blockedConfigs: ToolExecutionContext['userInterventionConfig'][] = [
      undefined,
      { approvalMode: 'manual' },
      { allowList: ['lobe-local-system/runCommand'], approvalMode: 'allow-list' },
      // Nobody watching is not the owner agreeing: see policy.test.ts.
      { approvalMode: 'headless' },
    ];
    for (const config of blockedConfigs) {
      expect((await authorize(config)).success).toBe(false);
    }
    expect(mock.lookup).not.toHaveBeenCalled();

    // The policy covers the call, but the arguments are still only the model's.
    const autoRun = { approvalMode: 'auto-run' } as const;
    expect((await authorize(autoRun, { ...approved, deviceId: 'other' })).success).toBe(false);
    expect((await authorize(autoRun, { ...approved, workspaceId: null })).success).toBe(false);
    expect((await authorize(autoRun, { ...approved, credentialId: 13 })).success).toBe(false);
    mock.lookup.mockResolvedValueOnce(null);
    expect((await authorize(autoRun)).success).toBe(false);
    expect(await grants()).toEqual([]);

    expect((await authorize(autoRun)).success).toBe(true);
    expect(await grants()).toEqual([approved]);
    // Already granted: confirmed without a second lookup or a duplicate entry.
    mock.lookup.mockClear();
    expect((await authorize(autoRun)).success).toBe(true);
    expect(mock.lookup).not.toHaveBeenCalled();
    expect(await grants()).toEqual([approved]);

    const shell = await localSystemRuntime.factory(ctx);
    mock.run.mockResolvedValue({ exitCode: 0, stdout: 'fixture status: ok', success: true });
    expect(
      await shell.runCommand({ command: 'fixture-cli status', credentialKey: 'fixture' }),
    ).toMatchObject({ success: true });

    const allowedConfigs: ToolExecutionContext['userInterventionConfig'][] = [
      { allowList: ['lobe-creds/authorizeDeviceCredential'], approvalMode: 'allow-list' },
      { allowList: ['lobe-creds/authorizeDeviceCredential'], approvalMode: 'manual' },
    ];
    for (const config of allowedConfigs) {
      await reset();
      expect((await authorize(config)).success).toBe(true);
      expect(await grants()).toEqual([approved]);
    }

    // A top-level Channel run (`approvalMode: 'headless'`) follows the requester's saved setting
    // once its dispatcher recorded that the requester typed the request.
    const stamp = (requesterAuthored: boolean) =>
      db
        .update(agentOperations)
        .set({
          metadata: {
            ...channelRunMetadata({ requesterAuthored }),
            managedCredentialApprovals: [],
          },
        })
        .where(eq(agentOperations.id, input.operationId));
    await stamp(true);
    await db.update(topics).set({ trigger: 'channel' }).where(eq(topics.id, input.topicId));
    await db
      .update(agentOperations)
      .set({ trigger: 'channel' })
      .where(eq(agentOperations.id, input.operationId));
    const headless = { approvalMode: 'headless' } as const;
    expect((await authorize(headless)).success).toBe(false);

    await db
      .insert(userSettings)
      .values({ id: userId, tool: { humanIntervention: { approvalMode: 'auto-run' } } });
    // The trigger alone does not say who wrote the request: another Agent's question or a relay
    // runs as the same requester in the same topic.
    await reset();
    expect((await authorize(headless)).success).toBe(false);
    await stamp(false);
    expect((await authorize(headless)).success).toBe(false);
    expect(await grants()).toEqual([]);

    await stamp(true);
    expect((await authorize(headless)).success).toBe(true);
    expect(await grants()).toEqual([approved]);

    // If an Agent steers the live run (`requesterAuthored: false`), an already-recorded grant is
    // revoked immediately without needing to rewrite `managedCredentialApprovals`.
    await db
      .update(agentOperations)
      .set({
        metadata: {
          ...channelRunMetadata({ requesterAuthored: false }),
          managedCredentialApprovals: [approved],
        },
      })
      .where(eq(agentOperations.id, input.operationId));
    expect(
      (await shell.runCommand({ command: 'fixture-cli status', credentialKey: 'fixture' })).success,
    ).toBe(false);
    await expect(issueManagedCredentialCommand(input)).rejects.toThrow(
      'Managed credential command unavailable',
    );
    expect((await authorize(headless)).success).toBe(false);

    // Webhook wake or child operation inside the Channel topic stays closed.
    await stamp(true);
    await db
      .update(agentOperations)
      .set({ trigger: 'webhook' })
      .where(eq(agentOperations.id, input.operationId));
    expect((await authorize(headless)).success).toBe(false);
    await db
      .update(agentOperations)
      .set({ parentOperationId: 'op-parent', trigger: 'channel' })
      .where(eq(agentOperations.id, input.operationId));
    expect((await authorize(headless)).success).toBe(false);
  });

  describe('private Channel credentials of a Go turn', () => {
    const turn = { ...input, operationId: `op_1798459200000_agt_a_tpc_b_go_${'c'.repeat(32)}` };
    const run = {
      deviceId,
      operationId: turn.operationId,
      runWorkspaceId: workspaceId,
      userId,
      workspaceId,
    };
    const op = eq(agentOperations.id, turn.operationId);
    const topic = eq(topics.id, turn.topicId);
    const grants = {
      ...channelRunMetadata({ requesterAuthored: true }),
      attachedCredentials: ['GITHUB_TOKEN'],
      managedCredentialApprovals: [approved],
    };

    beforeEach(async () => {
      mock.lookup.mockResolvedValue({ id: 12, key: 'GITHUB_TOKEN', type: 'kv-env' });
      await db.update(topics).set({ trigger: 'channel' }).where(topic);
      await db
        .update(agentOperations)
        .set({ id: turn.operationId, metadata: grants, trigger: 'channel' })
        .where(eq(agentOperations.id, input.operationId));
    });

    it('allows only the selected managed device', async () => {
      const command = await issueManagedCredentialCommand(turn);
      const ticket = await issueRunCredentialTicket(db, run);
      expect(ticket).toBeDefined();
      const foreign = await deviceToken(workspaceId, workspaceId, 'other-device');
      expect((await post(foreign, { ticket: command })).status).toBe(403);
      expect((await post(foreign, { ticket }, 'run-credentials')).status).toBe(403);
      expect(mock.env).not.toHaveBeenCalled();
      const current = await deviceToken();
      expect((await post(current, { ticket: command })).status).toBe(200);
      expect((await post(current, { ticket }, 'run-credentials')).status).toBe(200);
      expect(mock.env).toHaveBeenCalledTimes(2);
    });

    it.each([
      'steer',
      'child',
      'relay',
      'different owner',
      'different space',
      'visitor',
      'share',
      'trashed',
      'purged',
    ])('rejects %s at redemption and does not issue a new ticket', async (reason) => {
      const command = await issueManagedCredentialCommand(turn);
      const ticket = await issueRunCredentialTicket(db, run);
      expect(ticket).toBeDefined();
      switch (reason) {
        case 'steer': {
          await db
            .update(agentOperations)
            .set({ metadata: { ...grants, ...channelRunMetadata({ requesterAuthored: false }) } })
            .where(op);
          break;
        }
        case 'child': {
          await db.update(agentOperations).set({ parentOperationId: 'op-parent' }).where(op);
          break;
        }
        case 'relay': {
          await db.update(agentOperations).set({ trigger: 'webhook' }).where(op);
          break;
        }
        case 'different owner': {
          await db.update(topics).set({ userId: enroller }).where(topic);
          break;
        }
        case 'different space': {
          await db.update(topics).set({ workspaceId: null }).where(topic);
          break;
        }
        case 'visitor': {
          await db.update(topics).set({ senderId: enroller }).where(topic);
          break;
        }
        case 'share': {
          await db
            .update(agentOperations)
            .set({ metadata: { ...grants, turn: { agentShare: { visitorUserId: enroller } } } })
            .where(op);
          break;
        }
        case 'trashed': {
          await db.update(topics).set({ isDeleted: true }).where(topic);
          break;
        }
        case 'purged': {
          await db.delete(topics).where(topic);
          break;
        }
      }
      const current = await deviceToken();
      expect((await post(current, { ticket: command })).status).toBe(403);
      expect((await post(current, { ticket }, 'run-credentials')).status).toBe(403);
      await expect(issueManagedCredentialCommand(turn)).rejects.toThrow(
        'Managed credential command unavailable',
      );
      expect(await issueRunCredentialTicket(db, run)).toBeUndefined();
      expect(mock.env).not.toHaveBeenCalled();
    });
  });

  it('redeems only once across concurrent requests with the bound device and pool', async () => {
    const ticket = await issueManagedCredentialCommand(input);
    expect(ticket).toMatch(/^[\w-]{43}$/);
    expect(mock.env).not.toHaveBeenCalled();
    for (const token of [
      await deviceToken(userId, null),
      await deviceToken('other', 'other'),
      await deviceToken(workspaceId, workspaceId, 'other'),
    ]) {
      expect((await post(token, { ticket })).status).toBe(403);
    }
    const correct = await deviceToken();
    const results = await Promise.all([post(correct, { ticket }), post(correct, { ticket })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(results.every((r) => r.headers.get('cache-control') === 'no-store')).toBe(true);
    expect(await results.find((r) => r.ok)!.json()).toEqual({
      command: input.command,
      cwd: input.cwd,
      env: fixtureEnv,
      sandbox: true,
      sandboxNetwork: false,
    });
    expect(mock.env).toHaveBeenCalledExactlyOnceWith({
      credentialId: 12,
      key: 'fixture',
      userId,
      workspaceId,
    });
  });

  it('accepts only a personal device token for a personal operation', async () => {
    await db
      .update(agentOperations)
      .set({
        metadata: { managedCredentialApprovals: [{ ...approved, workspaceId: null }] },
        workspaceId: null,
      })
      .where(eq(agentOperations.id, input.operationId));
    await db.update(topics).set({ workspaceId: null }).where(eq(topics.id, input.topicId));
    const ticket = await issueManagedCredentialCommand({ ...input, workspaceId: undefined });
    expect((await post(await deviceToken(), { ticket })).status).toBe(403);
    expect((await post(await deviceToken(enroller, null), { ticket })).status).toBe(403);
    expect((await post(await deviceToken(userId, null), { ticket })).status).toBe(200);
    expect(mock.env).toHaveBeenCalledExactlyOnceWith({
      credentialId: 12,
      key: 'fixture',
      userId,
      workspaceId: undefined,
    });
  });

  it('does not accept a login token, unauthenticated request or scope/command override', async () => {
    const ticket = await issueManagedCredentialCommand(input);
    for (const token of [null, await signUserJWT(userId), 'invalid']) {
      const response = await post(token, { ticket });
      expect(response.status).toBe(401);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(
      (await post(await deviceToken(), { command: 'other', ticket, workspaceId })).status,
    ).toBe(400);
    expect(mock.env).not.toHaveBeenCalled();
  });

  it.each([
    'completed',
    'other user',
    'other topic',
    'other scope',
    'withdrawn approval',
    'replaced credential',
    'visitor',
    'left workspace',
    'hidden device',
    'unmanaged',
    'offline',
  ])('rechecks %s after issuance', async (revocation) => {
    const ticket = await issueManagedCredentialCommand(input);
    const op = eq(agentOperations.id, input.operationId);
    const device = eq(devices.workspaceId, workspaceId);
    switch (revocation) {
      case 'completed': {
        await db.update(agentOperations).set({ status: 'done' }).where(op);
        break;
      }
      case 'other user': {
        await db.update(agentOperations).set({ userId: enroller }).where(op);
        break;
      }
      case 'other topic': {
        await db.update(agentOperations).set({ topicId: null }).where(op);
        break;
      }
      case 'other scope': {
        await db.update(agentOperations).set({ workspaceId: null }).where(op);
        break;
      }
      case 'withdrawn approval': {
        await db.update(agentOperations).set({ metadata: {} }).where(op);
        break;
      }
      case 'replaced credential': {
        await db
          .update(agentOperations)
          .set({ metadata: { managedCredentialApprovals: [{ ...approved, credentialId: 99 }] } })
          .where(op);
        break;
      }
      case 'visitor': {
        await db.update(topics).set({ senderId: 'visitor' }).where(eq(topics.id, input.topicId));
        break;
      }
      case 'left workspace': {
        await db
          .update(workspaceMembers)
          .set({ deletedAt: new Date() })
          .where(eq(workspaceMembers.userId, userId));
        break;
      }
      case 'hidden device': {
        await db.update(devices).set({ visibility: 'private' }).where(device);
        break;
      }
      case 'unmanaged': {
        await db.update(devices).set({ identitySource: 'machine-id' }).where(device);
        break;
      }
      case 'offline': {
        mock.online.mockResolvedValue([]);
        break;
      }
    }
    expect((await post(await deviceToken(), { ticket })).status).toBe(403);
    expect(mock.env).not.toHaveBeenCalled();
  });

  it('rejects an expired ticket even if the underlying Redis record remains', async () => {
    const token = await deviceToken();
    const ticket = await issueManagedCredentialCommand(input);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_001);
    expect((await post(token, { ticket })).status).toBe(403);
    expect(mock.env).not.toHaveBeenCalled();
  });

  it('fails closed on Redis outage/collision and rejects an attempt to store an env value', async () => {
    mock.redis.mockResolvedValueOnce(null).mockResolvedValueOnce({ set: async () => null });
    await expect(issueManagedCredentialCommand(input)).rejects.toThrow('unavailable');
    await expect(issueManagedCredentialCommand(input)).rejects.toThrow('unavailable');
    const badInput = { ...input, env: fixtureEnv };
    await expect(issueManagedCredentialCommand(badInput)).rejects.toThrow('unavailable');
    const ticket = await issueManagedCredentialCommand(input);
    mock.redis.mockResolvedValueOnce(null);
    expect((await post(await deviceToken(), { ticket })).status).toBe(403);
    expect(mock.env).not.toHaveBeenCalled();
  });

  it('burns the ticket without disclosing an upstream failure', async () => {
    mock.env.mockRejectedValueOnce(new Error(fixtureEnv.FIXTURE_VALUE));
    const ticket = await issueManagedCredentialCommand(input);
    const token = await deviceToken();
    const response = await post(token, { ticket });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Command unavailable' });
    expect((await post(token, { ticket })).status).toBe(403);
    expect(mock.env).toHaveBeenCalledTimes(1);
  });

  describe('with a deployment resolving the key from another vault', () => {
    const owner = 'fixture-vault-owner';
    const pinned = { credentialId: 12, includePrivate: true as const, userId: owner };
    const metadata = {
      ...channelRunMetadata({ requesterAuthored: true }),
      attachedCredentials: ['fixture'],
    };
    const ctx = (): ToolExecutionContext => ({
      activeDeviceId: deviceId,
      enabledToolIds: ['lobe-creds', 'lobe-local-system'],
      executionPlan: { deviceId, kind: 'device', target: 'device' },
      operationId: input.operationId,
      serverDB: db,
      toolManifestMap: {},
      topicId: input.topicId,
      userId,
      workspaceId,
    });
    const record = (metadata: Record<string, unknown>) =>
      db.update(agentOperations).set({ metadata }).where(eq(agentOperations.id, input.operationId));
    const askedWith = (record: boolean) =>
      expect(mock.vault).toHaveBeenLastCalledWith({
        key: 'fixture',
        metadata: expect.objectContaining(metadata),
        operationId: input.operationId,
        record,
        userId,
        workspaceId,
      });

    beforeEach(async () => {
      await record({ ...metadata, managedCredentialApprovals: [] });
      mock.lookup.mockResolvedValue({ id: 12, key: 'fixture', type: 'kv-env' });
    });

    it('checks the named vault without counting a use', async () => {
      mock.vault.mockResolvedValue(pinned);
      expect(await checkDeviceCredential(ctx(), { key: 'fixture' })).toMatchObject({
        state: approved,
        success: true,
      });
      askedWith(false);
      expect(mock.lookup).toHaveBeenLastCalledWith(
        owner,
        workspaceId,
        'fixture',
        expect.objectContaining({ includePrivate: true }),
      );

      // The vault now holds another credential than the pinned one.
      mock.lookup.mockResolvedValueOnce({ id: 13, key: 'fixture', type: 'kv-env' });
      expect((await checkDeviceCredential(ctx(), { key: 'fixture' })).success).toBe(false);

      // Refused: nothing, and never the requester's own vault.
      mock.vault.mockResolvedValue(null);
      mock.lookup.mockClear();
      expect((await checkDeviceCredential(ctx(), { key: 'fixture' })).success).toBe(false);
      expect(mock.lookup).not.toHaveBeenCalled();
    });

    it('approves only the pinned credential and counts the use', async () => {
      const approvals = async () => {
        const [row] = await db
          .select({ metadata: agentOperations.metadata })
          .from(agentOperations)
          .where(eq(agentOperations.id, input.operationId));
        return (row.metadata as { managedCredentialApprovals?: unknown[] })
          .managedCredentialApprovals;
      };

      mock.vault.mockResolvedValue(null);
      expect((await authorizeDeviceCredential(ctx(), approved)).success).toBe(false);
      expect(mock.lookup).not.toHaveBeenCalled();

      // The vault holds another credential under the key than the pinned one.
      mock.vault.mockResolvedValue({ ...pinned, credentialId: 13 });
      expect((await authorizeDeviceCredential(ctx(), approved)).success).toBe(false);
      expect(await approvals()).toEqual([]);

      mock.vault.mockResolvedValue(pinned);
      expect((await authorizeDeviceCredential(ctx(), approved)).success).toBe(true);
      askedWith(true);
      expect(mock.lookup).toHaveBeenLastCalledWith(
        owner,
        workspaceId,
        'fixture',
        expect.objectContaining({ includePrivate: true }),
      );
      expect(await approvals()).toEqual([approved]);
    });

    it('redeems each command from the named vault and stops once it is refused', async () => {
      await record({ ...metadata, managedCredentialApprovals: [approved] });
      mock.vault.mockResolvedValue(pinned);
      const token = await deviceToken();
      const ticket = await issueManagedCredentialCommand(input);
      expect((await post(token, { ticket })).status).toBe(200);
      askedWith(false);
      expect(mock.env).toHaveBeenCalledExactlyOnceWith({
        credentialId: 12,
        includePrivate: true,
        key: 'fixture',
        userId: owner,
        workspaceId,
      });

      // Refused mid-run.
      mock.vault.mockResolvedValue(null);
      expect(
        (await post(token, { ticket: await issueManagedCredentialCommand(input) })).status,
      ).toBe(403);
      // Pinned credential no longer the one approved for this run.
      mock.vault.mockResolvedValue({ ...pinned, credentialId: 13 });
      expect(
        (await post(token, { ticket: await issueManagedCredentialCommand(input) })).status,
      ).toBe(403);
      expect(mock.env).toHaveBeenCalledTimes(1);
    });

    it("gives an external run the named vault's credential only while it resolves", async () => {
      const run = { deviceId, operationId: input.operationId, runWorkspaceId: workspaceId, userId };
      const redeem = async () =>
        post(
          await deviceToken(),
          { ticket: await issueRunCredentialTicket(db, { ...run, workspaceId }) },
          'run-credentials',
        );

      mock.vault.mockResolvedValue(pinned);
      const response = await redeem();
      expect(await response.json()).toEqual({ env: fixtureEnv });
      askedWith(true);
      expect(mock.lookup).toHaveBeenLastCalledWith(owner, workspaceId, 'fixture', {
        includePrivate: true,
      });
      expect(mock.env).toHaveBeenLastCalledWith({
        credentialId: 12,
        includePrivate: true,
        key: 'fixture',
        userId: owner,
        workspaceId,
      });

      mock.lookup.mockResolvedValueOnce({ id: 13, key: 'fixture', type: 'kv-env' });
      expect((await redeem()).status).toBe(403);
      mock.vault.mockResolvedValue(null);
      expect((await redeem()).status).toBe(403);
      expect(mock.env).toHaveBeenCalledTimes(1);
    });

    it("keeps an external run to the vault's shared credentials when it does not opt into private ones", async () => {
      const run = { deviceId, operationId: input.operationId, runWorkspaceId: workspaceId, userId };
      mock.vault.mockResolvedValue({ userId: owner });
      const response = await post(
        await deviceToken(),
        { ticket: await issueRunCredentialTicket(db, { ...run, workspaceId }) },
        'run-credentials',
      );
      expect(await response.json()).toEqual({ env: fixtureEnv });
      expect(mock.lookup).toHaveBeenLastCalledWith(owner, workspaceId, 'fixture', {});
      expect(mock.env).toHaveBeenLastCalledWith({
        credentialId: 12,
        key: 'fixture',
        userId: owner,
        workspaceId,
      });
    });
  });
});
