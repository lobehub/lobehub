// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { DEVICE_STREAM_JWT_PURPOSE } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { decodeJwt, exportJWK, generateKeyPair } from 'jose';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DeviceModel } from '@/database/models/device';
import { DeviceExecGrantModel } from '@/database/models/deviceExecGrant';
import { DeviceStreamGrantModel } from '@/database/models/deviceStreamGrant';
import {
  agentOperations,
  agents,
  deviceExecGrants,
  devices,
  users,
  workspaces,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { DEVICE_STREAM_GRANT_MAX_MS, streamGrantsRouter } from './streamGrants';

const { authEnv, business, db, decided, requested, revokeStreamGrant } = vi.hoisted(() => ({
  authEnv: { JWKS_KEY: '' },
  business: { enabled: true },
  db: { current: undefined as unknown },
  decided: vi.fn(async () => {}),
  requested: vi.fn(async () => {}),
  revokeStreamGrant: vi.fn(async () => true),
}));

vi.mock('@/envs/auth', () => ({ authEnv }));
vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get ENABLE_BUSINESS_FEATURES() {
    return business.enabled;
  },
}));
vi.mock('@/business/server/deviceOperationAudit', () => ({ recordDeviceOperation: vi.fn() }));
vi.mock('@/business/server/deviceStreamRequest', () => ({
  notifyDeviceStreamDecision: decided,
  notifyDeviceStreamRequest: requested,
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { revokeStreamGrant },
  isPathWithinRoot: () => true,
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: (fn: () => unknown) => fn(),
}));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRole: () => mod.trpc.middleware(async (opts: any) => opts.next()),
    wsCompatProcedure: mod.trpc.procedure,
    wsProcedure: mod.trpc.procedure,
  };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) => opts.next({ ctx: { ...opts.ctx, serverDB: db.current } }),
}));

const WS = 'stream-ws';
const LIN = 'stream-lin';
const MIA = 'stream-mia';
const BOSS = 'stream-boss';
const RUN = 'stream-op-1';
/** Lin's Mac as the workspace knows it, and as Lin's own device. */
const MAC = 'lin-mac-in-ws';
const LIN_MAC = 'lin-mac-personal';

let serverDB: LobeChatDatabase;

const as = (userId: string, role = 'member', extra: Record<string, unknown> = {}) =>
  streamGrantsRouter.createCaller({
    userId,
    workspaceId: WS,
    workspaceRole: role,
    ...extra,
  } as never);
const mia = () => as(MIA);
const lin = () => as(LIN);

const setRun = (status: string) =>
  serverDB
    .update(agentOperations)
    .set({ status: status as never })
    .where(eq(agentOperations.id, RUN));

const ask = async (
  input: { access?: 'control' | 'view'; operationId?: string; reason?: string } = {},
) => (await mia().requestDeviceStream({ deviceId: MAC, ...input })).requestId;

const allow = (requestId: string, extra: object = {}) =>
  lin().decideDeviceStream({ decision: 'approve', deviceId: MAC, requestId, ...extra });

const mint = (access: 'control' | 'view' = 'view') =>
  mia().mintDeviceStreamToken({ access, deviceId: MAC });

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(privateKey)), alg: 'RS256', kid: 'test', use: 'sig' };
  authEnv.JWKS_KEY = JSON.stringify({ keys: [jwk] });
  serverDB = (await getTestDB()) as LobeChatDatabase;
  db.current = serverDB;
}, 60_000);

beforeEach(async () => {
  vi.clearAllMocks();
  business.enabled = true;
  revokeStreamGrant.mockResolvedValue(true);
  await serverDB.delete(agentOperations);
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: LIN }, { fullName: 'Mia', id: MIA }, { id: BOSS }]);
  await serverDB.insert(workspaces).values({ id: WS, name: 'WS', primaryOwnerId: BOSS, slug: WS });
  const row = { identitySource: 'machine-id', workspaceId: WS, visibility: 'public' as const };
  await serverDB.insert(devices).values([
    { ...row, deviceId: MAC, friendlyName: 'Lin Mac', sharedFromDeviceId: LIN_MAC, userId: LIN },
    { ...row, deviceId: 'build-box', userId: LIN },
    {
      ...row,
      deviceId: 'lin-private',
      sharedFromDeviceId: 'lin-private-personal',
      userId: LIN,
      visibility: 'private',
    },
  ]);
  await serverDB.insert(agents).values({ id: 'stream-agt', title: 'Atlas', userId: MIA });
  await serverDB.insert(agentOperations).values({
    agentId: 'stream-agt',
    id: RUN,
    status: 'running',
    userId: MIA,
    workspaceId: WS,
  });
});

describe('on a self-hosted server', () => {
  it('has no remote view: nothing can be asked for, given or minted', async () => {
    business.enabled = false;
    await expect(mia().requestDeviceStream({ deviceId: MAC })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(mia().getDeviceStreamAccess({ deviceId: MAC })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(mint()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('asking for a colleague’s screen', () => {
  it('opens one request to watch and tells the owner once', async () => {
    const id = await ask({ operationId: RUN, reason: ' see the login page ' });
    expect(await ask({ operationId: RUN })).toBe(id);
    expect(requested).toHaveBeenCalledTimes(1);
    expect(requested).toHaveBeenCalledWith({
      access: 'view',
      agentId: 'stream-agt',
      deviceId: MAC,
      deviceName: 'Lin Mac',
      operationId: RUN,
      ownerUserId: LIN,
      reason: 'see the login page',
      requestId: id,
      requesterUserId: MIA,
      workspaceId: WS,
    });
    expect(await mia().getDeviceStreamAccess({ deviceId: MAC })).toMatchObject({
      grant: null,
      request: { access: 'view', id },
    });
    await expect(mint()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('is only for a computer a member shared, and only while the caller can see it', async () => {
    const on = (deviceId: string) => mia().requestDeviceStream({ deviceId });
    await expect(on('build-box')).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(on('lin-private')).rejects.toThrow();
    await expect(on('nowhere')).rejects.toThrow();
  });

  it('names the Agent it was asked through, which must be one the caller sees', async () => {
    await serverDB.insert(agents).values([
      { id: 'stream-shared', userId: LIN, visibility: 'public', workspaceId: WS },
      { id: 'stream-hidden', userId: LIN, visibility: 'private', workspaceId: WS },
    ]);
    await expect(
      mia().requestDeviceStream({ agentId: 'stream-hidden', deviceId: MAC }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(requested).not.toHaveBeenCalled();

    await mia().requestDeviceStream({ agentId: 'stream-shared', deviceId: MAC });
    expect(requested).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentId: 'stream-shared', operationId: undefined }),
    );
    // For a run, it is the run's Agent.
    await mia().requestDeviceStream({ agentId: 'stream-shared', deviceId: MAC, operationId: RUN });
    expect(requested).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentId: 'stream-agt', operationId: RUN }),
    );
  });

  it('refuses viewers, the owner themselves, and an Agent’s run', async () => {
    const asked = { deviceId: MAC };
    await expect(as(MIA, 'viewer').requestDeviceStream(asked)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(lin().requestDeviceStream(asked)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    for (const oidcAuth of [{ operation_id: RUN }, { purpose: 'hetero-operation' }])
      await expect(
        as(MIA, 'member', { oidcAuth }).requestDeviceStream(asked),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('follows only the caller’s own run, while it goes on', async () => {
    await serverDB
      .insert(agentOperations)
      .values({ id: 'stream-op-lin', status: 'running', userId: LIN, workspaceId: WS });
    await expect(ask({ operationId: 'stream-op-lin' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await setRun('done');
    await expect(ask({ operationId: RUN })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

describe('answering', () => {
  it('is up to the computer’s owner alone, not a workspace owner, nor their Agent', async () => {
    const requestId = await ask();
    const answer = { decision: 'approve' as const, deviceId: MAC, requestId };
    await expect(as(BOSS, 'owner').decideDeviceStream(answer)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(mia().decideDeviceStream(answer)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      as(LIN, 'member', { oidcAuth: { operation_id: 'op' } }).decideDeviceStream(answer),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(as(BOSS, 'owner').listDeviceStreamGrants({ deviceId: MAC })).rejects.toMatchObject(
      { code: 'FORBIDDEN' },
    );
  });

  it('ends with the run by default, and after 24 hours at the latest', async () => {
    const answered = await allow(await ask({ operationId: RUN }));
    expect(answered).toMatchObject({ access: 'view', status: 'approved', until: 'run' });
    const ms = answered.expiresAt!.getTime() - Date.now();
    expect(ms).toBeLessThanOrEqual(DEVICE_STREAM_GRANT_MAX_MS);
    expect(ms).toBeGreaterThan(DEVICE_STREAM_GRANT_MAX_MS - 60_000);

    await mint();
    await setRun('waiting_for_human');
    await mint();
    await setRun('done');
    await expect(mint()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await lin().listDeviceStreamGrants({ deviceId: MAC })).toEqual([]);
  });

  it('takes no end date past 24 hours, or in the past', async () => {
    const requestId = await ask();
    for (const ms of [DEVICE_STREAM_GRANT_MAX_MS + 60_000, -1000])
      await expect(
        allow(requestId, { expiresAt: new Date(Date.now() + ms) }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(allow(requestId, { until: 'run' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('may give less than was asked, never more', async () => {
    await expect(allow(await ask(), { access: 'control' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(await allow(await ask({ access: 'control' }), { access: 'view' })).toMatchObject({
      access: 'view',
    });
    await mint('view');
    await expect(mint('control')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('counts once, and a refusal opens nothing', async () => {
    const requestId = await ask();
    await lin().decideDeviceStream({ decision: 'reject', deviceId: MAC, requestId });
    await expect(allow(requestId)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(mint()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(decided).toHaveBeenCalledTimes(1);
  });
});

describe('the ticket', () => {
  it('names the viewer, the owner’s own device, the grant and what it allows', async () => {
    const requestId = await ask({ access: 'control' });
    await allow(requestId);
    const ticket = await mint('control');
    expect(ticket).toMatchObject({ deviceId: LIN_MAC, grantId: requestId, ownerId: LIN });
    const claims = decodeJwt(ticket.token);
    expect(claims).toMatchObject({
      access: 'control',
      device_id: LIN_MAC,
      grant_id: requestId,
      owner_id: LIN,
      purpose: DEVICE_STREAM_JWT_PURPOSE,
      sub: MIA,
      viewer_name: 'Mia',
    });
    expect(claims.exp! - claims.iat!).toBe(300);
    // One to control is enough to watch.
    expect(decodeJwt((await mint('view')).token)).toMatchObject({ access: 'view' });
  });

  it('never outlives the grant', async () => {
    await allow(await ask(), { expiresAt: new Date(Date.now() + 60_000) });
    const claims = decodeJwt((await mint()).token);
    expect(claims.exp! - claims.iat!).toBeLessThanOrEqual(60);
  });

  it('is no longer given once the computer is private again or no longer shared', async () => {
    await allow(await ask());
    await mint();
    await serverDB.update(devices).set({ visibility: 'private' }).where(eq(devices.deviceId, MAC));
    await expect(mint()).rejects.toThrow();
    await serverDB.delete(devices).where(eq(devices.deviceId, MAC));
    await expect(mint()).rejects.toThrow();
  });

  it('is only for the one who asked', async () => {
    await allow(await ask());
    await expect(
      as(BOSS, 'owner').mintDeviceStreamToken({ access: 'view', deviceId: MAC }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('when the computer passes to another member', () => {
  const pass = (userId: string, personalDeviceId: string) =>
    new DeviceModel(serverDB, userId, WS).overwriteSharedWorkspaceDevice(MAC, {
      sharedFromDeviceId: personalDeviceId,
      visibility: 'public',
    });
  const boss = () => as(BOSS, 'owner');

  it('what the last owner allowed does not show the new owner’s screen', async () => {
    const grantId = await ask({ access: 'control' });
    await allow(grantId);
    await mint('control');
    await pass(BOSS, 'boss-mac-personal');
    for (const access of ['view', 'control'] as const)
      await expect(mint(access)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await mia().getDeviceStreamAccess({ deviceId: MAC })).toEqual({
      grant: null,
      request: null,
    });
    expect(await boss().listDeviceStreamGrants({ deviceId: MAC })).toEqual([]);

    // Still the last owner's to take back, at the gateway under their name.
    await expect(boss().revokeDeviceStream({ deviceId: MAC, grantId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await lin().revokeDeviceStream({ deviceId: MAC, grantId });
    expect(revokeStreamGrant).toHaveBeenCalledWith(LIN, grantId);
  });

  it('nor does it count for another of the same owner’s devices', async () => {
    await allow(await ask());
    await pass(LIN, 'lin-other-personal');
    await expect(mint()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('a request that waits is not theirs to answer; asking again tells them', async () => {
    const before = await ask();
    await pass(BOSS, 'boss-mac-personal');
    const answer = { decision: 'approve' as const, deviceId: MAC };
    await expect(boss().decideDeviceStream({ ...answer, requestId: before })).rejects.toMatchObject(
      { code: 'CONFLICT' },
    );

    const after = await ask();
    expect(after).not.toBe(before);
    expect(requested).toHaveBeenLastCalledWith(
      expect.objectContaining({ ownerUserId: BOSS, requestId: after }),
    );
    await boss().decideDeviceStream({ ...answer, requestId: after });
    expect(await mint()).toMatchObject({ deviceId: 'boss-mac-personal', ownerId: BOSS });
  });
});

describe('taking it back', () => {
  it('cuts the picture when the owner said yes while the colleague was withdrawing', async () => {
    const grantId = await ask();
    const read = DeviceStreamGrantModel.prototype.findById;
    vi.spyOn(DeviceStreamGrantModel.prototype, 'findById').mockImplementationOnce(async function (
      this: DeviceStreamGrantModel,
      id,
    ) {
      const row = await read.call(this, id);
      await allow(grantId);
      return row;
    });
    revokeStreamGrant.mockResolvedValueOnce(false);
    expect(await mia().revokeDeviceStream({ deviceId: MAC, grantId })).toEqual({
      disconnected: false,
      revoked: true,
    });
    expect(revokeStreamGrant).toHaveBeenCalledWith(LIN, grantId);
  });

  it('does not bother the gateway for a request nobody answered', async () => {
    const grantId = await ask();
    await mia().revokeDeviceStream({ deviceId: MAC, grantId });
    expect(revokeStreamGrant).not.toHaveBeenCalled();
  });

  it('cuts the picture at the gateway under the owner’s name', async () => {
    const grantId = await ask();
    await allow(grantId);
    expect(await lin().revokeDeviceStream({ deviceId: MAC, grantId })).toEqual({
      disconnected: true,
      revoked: true,
    });
    expect(revokeStreamGrant).toHaveBeenCalledWith(LIN, grantId);
    await expect(mint()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('says so when the gateway could not be told, and tries again when asked again', async () => {
    const grantId = await ask();
    await allow(grantId);
    revokeStreamGrant.mockResolvedValueOnce(false);
    const revoke = () => lin().revokeDeviceStream({ deviceId: MAC, grantId });
    expect(await revoke()).toEqual({ disconnected: false, revoked: true });
    expect(await revoke()).toEqual({ disconnected: true, revoked: false });
  });

  it('lets the colleague withdraw their own, and nobody else', async () => {
    const grantId = await ask();
    await expect(
      as(BOSS, 'owner').revokeDeviceStream({ deviceId: MAC, grantId }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await mia().revokeDeviceStream({ deviceId: MAC, grantId })).toMatchObject({
      revoked: true,
    });
    await expect(allow(grantId)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('next to the grants to run commands', () => {
  it('neither kind passes for, lists or closes the other', async () => {
    const exec = new DeviceExecGrantModel(serverDB, WS);
    const grantId = await ask({ access: 'control' });
    await allow(grantId);
    expect(await exec.findActive(MAC, MIA)).toBeUndefined();
    expect(await exec.listOpen(MAC)).toEqual([]);
    await exec.revokeOpen({ deviceId: MAC, granteeId: MIA, revokedBy: LIN });
    await mint('control');

    await lin().revokeDeviceStream({ deviceId: MAC, grantId });
    const command = await exec.grant({ deviceId: MAC, grantedBy: LIN, granteeId: MIA });
    await expect(mint()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      lin().revokeDeviceStream({ deviceId: MAC, grantId: command.id }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('lists who may watch and who is asking, with the Agent', async () => {
    await allow(await ask({ operationId: RUN, reason: 'login page' }));
    await ask({ access: 'control' });
    const rows = await lin().listDeviceStreamGrants({ deviceId: MAC });
    expect(rows).toMatchObject([
      { access: 'control', agent: null, status: 'pending' },
      {
        access: 'view',
        agent: { title: 'Atlas' },
        grantee: { fullName: 'Mia', id: MIA },
        reason: 'login page',
        status: 'approved',
      },
    ]);
    expect(await serverDB.select().from(deviceExecGrants)).toHaveLength(2);
  });
});
