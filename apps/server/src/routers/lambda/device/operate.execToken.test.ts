// @vitest-environment node
import { generateKeyPairSync } from 'node:crypto';

import { DEVICE_EXEC_JWT_PURPOSE } from '@lobechat/types';
import { decodeJwt } from 'jose';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { operateRouter } from './operate';

const { authEnvMock } = vi.hoisted(() => ({
  authEnvMock: { INTERNAL_JWT_EXPIRATION: '30s', JWKS_KEY: '' },
}));

/**
 * Workspace device rows by id. The model would hide another member's private
 * row from the caller; returning it anyway checks that the operate gate holds
 * on its own.
 */
const personalRows: Record<string, { userId: string }> = {
  'personal-of-a': { userId: 'member-a' },
};

const rows: Record<string, { userId: string; visibility: 'private' | 'public' }> = {
  'private-of-a': { userId: 'member-a', visibility: 'private' },
  'private-of-b': { userId: 'member-b', visibility: 'private' },
  'private-of-owner': { userId: 'owner-1', visibility: 'private' },
  'public-of-b': { userId: 'member-b', visibility: 'public' },
};

vi.mock('@/envs/auth', () => ({ authEnv: authEnvMock }));
vi.mock('@/business/server/managedDevice', () => ({ managedDeviceProvider: undefined }));
vi.mock('@/business/server/deviceOperationAudit', () => ({ recordDeviceOperation: vi.fn() }));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRole: () => mod.trpc.middleware(async (opts: any) => opts.next()),
    wsCompatProcedure: mod.trpc.procedure,
    wsProcedure: mod.trpc.procedure,
  };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) => opts.next({ ctx: { ...opts.ctx, serverDB: {} } }),
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    constructor(
      _db: unknown,
      private userId: string,
    ) {}
    async findPersonalByDeviceId(deviceId: string) {
      const row = personalRows[deviceId];
      return row && row.userId === this.userId
        ? { deviceId, identitySource: 'machine-id', ...row }
        : undefined;
    }
    async findWorkspaceDeviceById(deviceId: string) {
      const row = rows[deviceId];
      return row ? { deviceId, identitySource: 'machine-id', ...row } : undefined;
    }
  },
  ManagedDeviceRegistrationConflictError: class extends Error {},
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: {} }));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    findOwnOperationById = findOperation;
  },
}));
vi.mock('@/database/models/deviceExecGrant', () => ({
  DeviceExecGrantModel: class {
    async findActive(deviceId: string, granteeId: string, context: Record<string, string>) {
      const scope = matchingGrant(deviceId, granteeId, context);
      return scope ? { granteeId, id: `grant-${deviceId}-${granteeId}`, scope } : undefined;
    }
    async acquireActive(deviceId: string, granteeId: string, context: Record<string, string>) {
      const scope = matchingGrant(deviceId, granteeId, context);
      if (!scope) return undefined;
      return {
        grant: { granteeId, id: `grant-${deviceId}-${granteeId}`, scope },
        singleUse: scope === 'once',
      };
    }
    async touch(id: string) {
      touched.push(id);
    }
  },
  resolveExecCallerContext: async (_db: unknown, { operationId }: { operationId?: string }) =>
    operationId === 'op-1' ? { agentId: 'agent-1', channelId: 'channel-1', operationId } : {},
}));

const { activeGrants, findOperation, touched } = vi.hoisted(() => ({
  activeGrants: new Map<string, string>(),
  findOperation: vi.fn(),
  touched: [] as string[],
}));

const matchingGrant = (deviceId: string, granteeId: string, context: Record<string, string>) => {
  const scope = activeGrants.get(`${deviceId}:${granteeId}`);
  if (scope === 'operation' && context.operationId !== 'op-1') return;
  if (scope === 'agent' && context.agentId !== 'agent-1') return;
  if (scope === 'channel' && (context.agentId !== 'agent-1' || context.channelId !== 'channel-1'))
    return;
  return scope;
};

type Role = 'admin' | 'member' | 'owner' | 'viewer';

const mint = (userId: string, role: Role | undefined, deviceId: string, workspaceId = 'ws-1') =>
  operateRouter
    .createCaller({ userId, workspaceId, workspaceRole: role } as never)
    .mintDeviceExecToken({ deviceId });

describe('device.mintDeviceExecToken', () => {
  beforeAll(() => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    authEnvMock.JWKS_KEY = JSON.stringify({
      keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'k', use: 'sig' }],
    });
  });

  it("refuses a member another member's private device", async () => {
    await expect(mint('member-a', 'member', 'private-of-b')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('refuses a workspace admin a private device they did not enroll', async () => {
    await expect(mint('admin-1', 'admin', 'private-of-b')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('lets the enrolling member use their private device', async () => {
    await expect(mint('member-b', 'member', 'private-of-b')).resolves.toMatchObject({
      deviceId: 'private-of-b',
    });
  });

  it("refuses a workspace owner another member's private device", async () => {
    await expect(mint('owner-1', 'owner', 'private-of-b')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('refuses a member without a grant a public device they can otherwise operate', async () => {
    activeGrants.clear();
    await expect(mint('member-a', 'member', 'public-of-b')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('lh device grant'),
    });
  });

  it('lets a member with an active grant exec on that device only, and records the use', async () => {
    activeGrants.clear();
    touched.length = 0;
    activeGrants.set('public-of-b:member-a', 'user');
    await expect(mint('member-a', 'member', 'public-of-b')).resolves.toMatchObject({
      deviceId: 'public-of-b',
    });
    expect(touched).toEqual(['grant-public-of-b-member-a']);
    await expect(mint('member-a', 'member', 'private-of-a')).resolves.toBeDefined();
    activeGrants.clear();
  });

  it('mints a single-use token with jti when matched by a once grant', async () => {
    activeGrants.clear();
    touched.length = 0;
    activeGrants.set('public-of-b:member-a', 'once');
    const result = await mint('member-a', 'member', 'public-of-b');
    const claims = decodeJwt(result.token);
    expect(claims.single_use).toBe(true);
    expect(typeof claims.jti).toBe('string');
    expect(claims.jti).toBeTruthy();
    // Already stamped atomically by acquireActive, so touch is not called a second time.
    expect(touched).toEqual([]);
    activeGrants.clear();
  });

  const cloudRun = (overrides: Record<string, unknown> = {}) =>
    operateRouter.createCaller({
      oidcAuth: {
        device_exec_operation_id: 'op-1',
        device_exec_workspace_id: 'ws-1',
        purpose: 'cli-sandbox',
        sub: 'member-a',
        ...overrides,
      },
      userId: 'member-a',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as never);

  const activeOperation = {
    id: 'op-1',
    metadata: {},
    status: 'running',
    userId: 'member-a',
    workspaceId: 'ws-1',
  };

  it('keeps the old CLI ticket route compatible with legacy sandbox identity', async () => {
    activeGrants.clear();
    findOperation.mockClear();
    activeGrants.set('public-of-b:member-a', 'user');
    const legacy = cloudRun({
      device_exec_operation_id: undefined,
      device_exec_workspace_id: undefined,
    });
    await expect(legacy.mintDeviceExecToken({ deviceId: 'public-of-b' })).resolves.toMatchObject({
      deviceId: 'public-of-b',
    });
    expect(findOperation).not.toHaveBeenCalled();
    activeGrants.clear();
    await expect(legacy.mintDeviceExecToken({ deviceId: 'public-of-b' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it.each(['operation', 'agent', 'channel'])(
    'mints a relay ticket for a sandbox run with an existing %s grant, not an ordinary user',
    async (scope) => {
      activeGrants.clear();
      findOperation.mockResolvedValue(activeOperation);
      activeGrants.set('public-of-b:member-a', scope);
      await expect(
        cloudRun().mintDeviceExecToken({ deviceId: 'public-of-b' }),
      ).resolves.toMatchObject({
        deviceId: 'public-of-b',
      });
      await expect(mint('member-a', 'member', 'public-of-b')).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      activeGrants.clear();
    },
  );

  it.each([
    { device_exec_workspace_id: 'ws-other' },
    { sub: 'member-other' },
    { device_exec_operation_id: '' },
    { device_exec_operation_id: undefined },
  ])('rejects mismatched sandbox claims even with a scoped grant: %j', async (overrides) => {
    activeGrants.set('public-of-b:member-a', 'operation');
    findOperation.mockResolvedValue(activeOperation);
    await expect(
      cloudRun(overrides).mintDeviceExecToken({ deviceId: 'public-of-b' }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    activeGrants.clear();
  });

  it.each([
    undefined,
    { ...activeOperation, status: 'done' },
    { ...activeOperation, userId: 'member-other' },
    { ...activeOperation, workspaceId: 'ws-other' },
    { ...activeOperation, metadata: { agentShareVisitor: true } },
  ])('rejects a missing, finished, foreign or visitor operation: %j', async (operation) => {
    activeGrants.set('public-of-b:member-a', 'operation');
    findOperation.mockResolvedValue(operation);
    await expect(cloudRun().mintDeviceExecToken({ deviceId: 'public-of-b' })).rejects.toMatchObject(
      {
        code: 'FORBIDDEN',
      },
    );
    activeGrants.clear();
  });

  it('does not let a grant carry over to another member', async () => {
    activeGrants.clear();
    activeGrants.set('public-of-b:member-a', 'user');
    await expect(mint('member-c', 'member', 'public-of-b')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    activeGrants.clear();
  });

  it('refuses a viewer, on a public device and on a private one', async () => {
    await expect(mint('viewer-1', 'viewer', 'public-of-b')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(mint('viewer-1', 'viewer', 'private-of-owner')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('answers NOT_FOUND for a device the workspace does not have', async () => {
    await expect(mint('owner-1', 'owner', 'unknown')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('mints a personal single-device exec token without a workspace, and answers NOT_FOUND for unknown devices', async () => {
    const personalResult = await operateRouter
      .createCaller({ userId: 'member-a' } as never)
      .mintDeviceExecToken({ deviceId: 'personal-of-a' });
    const claims = decodeJwt(personalResult.token);
    expect(claims).toMatchObject({
      device_id: 'personal-of-a',
      purpose: DEVICE_EXEC_JWT_PURPOSE,
      sub: 'member-a',
    });
    expect(claims.workspace_id).toBeUndefined();
    expect(personalResult.workspaceId).toBeUndefined();

    await expect(
      operateRouter
        .createCaller({ userId: 'member-a' } as never)
        .mintDeviceExecToken({ deviceId: 'private-of-a' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('binds the token to the caller, the device and the workspace, for minutes', async () => {
    const result = await mint('member-a', 'member', 'private-of-a');
    const claims = decodeJwt(result.token);

    expect(claims).toMatchObject({
      device_id: 'private-of-a',
      purpose: DEVICE_EXEC_JWT_PURPOSE,
      sub: 'member-a',
      workspace_id: 'ws-1',
    });
    expect(claims.exp! - claims.iat!).toBe(300);
    expect(result).toMatchObject({
      deviceId: 'private-of-a',
      expiresAt: new Date(claims.exp! * 1000).toISOString(),
      workspaceId: 'ws-1',
    });
  });
});
