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
    async findWorkspaceDeviceById(deviceId: string) {
      const row = rows[deviceId];
      return row ? { deviceId, identitySource: 'machine-id', ...row } : undefined;
    }
  },
  ManagedDeviceRegistrationConflictError: class extends Error {},
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: {} }));
vi.mock('@/database/models/deviceExecGrant', () => ({
  DeviceExecGrantModel: class {
    async findActive(deviceId: string, granteeId: string) {
      return activeGrants.has(`${deviceId}:${granteeId}`)
        ? { granteeId, id: `grant-${deviceId}-${granteeId}` }
        : undefined;
    }
    async touch(id: string) {
      touched.push(id);
    }
  },
}));

const { activeGrants, touched } = vi.hoisted(() => ({
  activeGrants: new Set<string>(),
  touched: [] as string[],
}));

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

  it("lets a workspace owner use a member's private device", async () => {
    await expect(mint('owner-1', 'owner', 'private-of-b')).resolves.toMatchObject({
      deviceId: 'private-of-b',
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
    activeGrants.add('public-of-b:member-a');
    await expect(mint('member-a', 'member', 'public-of-b')).resolves.toMatchObject({
      deviceId: 'public-of-b',
    });
    expect(touched).toEqual(['grant-public-of-b-member-a']);
    await expect(mint('member-a', 'member', 'private-of-a')).resolves.toBeDefined();
    activeGrants.clear();
  });

  it('does not let a grant carry over to another member', async () => {
    activeGrants.clear();
    activeGrants.add('public-of-b:member-a');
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

  it('refuses a call without a workspace', async () => {
    await expect(
      operateRouter
        .createCaller({ userId: 'member-a' } as never)
        .mintDeviceExecToken({ deviceId: 'private-of-a' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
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
