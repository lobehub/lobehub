// @vitest-environment node
import { generateKeyPairSync } from 'node:crypto';

import { API_KEY_SCOPES, isFullAccessApiKey } from '@lobechat/const/apiKeyScope';
import { DEVICE_EXEC_JWT_PURPOSE } from '@lobechat/types';
import { decodeJwt } from 'jose';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as WorkspaceModelModule from '@/database/models/workspace';
import type * as OidcAccess from '@/libs/oidc-provider/access-control';
import { createCallerFactory } from '@/libs/trpc/lambda';
import { trpc } from '@/libs/trpc/lambda/init';
import type * as OperationPrincipal from '@/server/services/heterogeneousAgent/operationPrincipal';

import { deviceRouter } from '../device';

const mocks = vi.hoisted(() => ({
  /** `${deviceId}:${granteeId}` pairs holding an active exec grant. */
  activeGrants: new Set<string>(),
  authEnv: { INTERNAL_JWT_EXPIRATION: '30s', JWKS_KEY: '' },
  resolveOperation: vi.fn(),
}));

/**
 * Workspace device rows by workspace, then id. `DeviceModel` only ever sees its
 * own workspace's rows, as the real model does.
 */
const rows: Record<string, Record<string, { userId: string; visibility: 'private' | 'public' }>> = {
  'ws-1': {
    'private-of-a': { userId: 'member-a', visibility: 'private' },
    'private-of-b': { userId: 'member-b', visibility: 'private' },
    'public-of-b': { userId: 'member-b', visibility: 'public' },
  },
  'ws-2': {
    'private-of-a-elsewhere': { userId: 'member-a', visibility: 'private' },
  },
};

vi.mock('@/envs/auth', () => ({ authEnv: mocks.authEnv }));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(async () => ({})) }));
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    async findOwnOperationById() {
      return {
        agentId: 'agent-1',
        id: 'op-1',
        metadata: {},
        model: 'model-1',
        provider: 'provider-1',
        status: 'running',
        topicId: 'topic-1',
        userId: 'member-a',
        workspaceId: 'ws-1',
      };
    }
  },
}));
vi.mock('@/database/models/workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkspaceModelModule>()),
  hasActiveWorkspaceMembership: vi.fn(async () => true),
}));
vi.mock('@/libs/oidc-provider/access-control', async (importOriginal) => ({
  ...(await importOriginal<typeof OidcAccess>()),
  assertOIDCUserActive: vi.fn(async () => undefined),
}));
vi.mock('@/business/server/deviceOperationAudit', () => ({ recordDeviceOperation: vi.fn() }));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    constructor(
      _db: unknown,
      _userId: string,
      private workspaceId?: string,
    ) {}
    async findWorkspaceDeviceById(deviceId: string) {
      const row = this.workspaceId ? rows[this.workspaceId]?.[deviceId] : undefined;
      return row ? { deviceId, identitySource: 'machine-id', ...row } : undefined;
    }
  },
  ManagedDeviceRegistrationConflictError: class extends Error {},
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('@/database/models/deviceExecGrant', () => ({
  DeviceExecGrantModel: class {
    async findActive(deviceId: string, granteeId: string) {
      return mocks.activeGrants.has(`${deviceId}:${granteeId}`)
        ? { granteeId, id: `grant-${deviceId}-${granteeId}`, scope: 'user' }
        : undefined;
    }
    async acquireActive(deviceId: string, granteeId: string) {
      return mocks.activeGrants.has(`${deviceId}:${granteeId}`)
        ? {
            grant: { granteeId, id: `grant-${deviceId}-${granteeId}`, scope: 'user' },
            singleUse: false,
          }
        : undefined;
    }
    async touch() {}
  },
  resolveExecCallerContext: async () => ({}),
}));
vi.mock('@/server/services/heterogeneousAgent/operationPrincipal', async (importOriginal) => ({
  ...(await importOriginal<typeof OperationPrincipal>()),
  resolveActiveHeteroOperationPrincipal: mocks.resolveOperation,
}));

/**
 * A device run's own `LOBEHUB_JWT`: `caller:act`, started by `member-a` in
 * `ws-1`, running on a machine (`device_id`) that `member-b` enrolled.
 */
const runToken = {
  aud: 'urn:lobehub:hetero-operation',
  capabilities: ['caller:act', 'hetero:ingest', 'hetero:finish'],
  device_id: 'private-of-b',
  exp: 2,
  iat: 1,
  iss: 'urn:lobehub:internal',
  jti: 'jti-1',
  operation_id: 'op-1',
  purpose: 'hetero-operation',
  sub: 'member-a',
  workspace_id: 'ws-1',
};

/**
 * Mounted under `device` so the scope guard sees the real `device.*` path. The
 * request goes through `oidcAuth` with the run's token, as `lh` sends it.
 */
const createCaller = createCallerFactory(trpc.router({ device: deviceRouter }));

const agentRun = (opts: { role?: 'member' | 'owner' | 'viewer'; workspaceId?: string } = {}) =>
  createCaller({
    oidcAuth: runToken,
    userId: runToken.sub,
    workspaceId: opts.workspaceId ?? 'ws-1',
    workspaceRole: opts.role ?? 'member',
  } as never).device;

describe("device.mintDeviceExecToken with an agent run's token", () => {
  beforeAll(() => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    mocks.authEnv.JWKS_KEY = JSON.stringify({
      keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'k', use: 'sig' }],
    });
  });

  beforeEach(() => {
    mocks.activeGrants.clear();
    mocks.resolveOperation.mockReset();
    mocks.resolveOperation.mockImplementation(async ({ claims }) => ({
      operationId: claims.operation_id,
      userId: claims.sub,
      workspaceId: claims.workspace_id,
    }));
  });

  it("mints a ticket for the run's user's own device, bound to that user", async () => {
    const result = await agentRun().mintDeviceExecToken({ deviceId: 'private-of-a' });

    expect(decodeJwt(result.token)).toMatchObject({
      device_id: 'private-of-a',
      purpose: DEVICE_EXEC_JWT_PURPOSE,
      sub: 'member-a',
      workspace_id: 'ws-1',
    });
    expect(mocks.resolveOperation).toHaveBeenCalledWith(
      expect.objectContaining({ capability: 'caller:act', operationId: 'op-1' }),
    );
  });

  it("needs the user's exec grant for a public device they may operate", async () => {
    await expect(agentRun().mintDeviceExecToken({ deviceId: 'public-of-b' })).rejects.toMatchObject(
      { code: 'FORBIDDEN', message: expect.stringContaining('lh device grant') },
    );
  });

  it('mints for a public device once the user holds a grant, as the user, not the enroller', async () => {
    mocks.activeGrants.add('public-of-b:member-a');
    const result = await agentRun().mintDeviceExecToken({ deviceId: 'public-of-b' });

    expect(decodeJwt(result.token)).toMatchObject({ device_id: 'public-of-b', sub: 'member-a' });
  });

  it("refuses another member's private device, even the machine the run is on", async () => {
    await expect(
      agentRun().mintDeviceExecToken({ deviceId: 'private-of-b' }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('enrolling member'),
    });
  });

  it('refuses a viewer, as it does when the user asks for themselves', async () => {
    await expect(
      agentRun({ role: 'viewer' }).mintDeviceExecToken({ deviceId: 'public-of-b' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it("refuses a device in another workspace, the user's own included", async () => {
    // the run's token works only in its own workspace
    await expect(
      agentRun({ workspaceId: 'ws-2' }).mintDeviceExecToken({
        deviceId: 'private-of-a-elsewhere',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('ws-1') });
    // and the run's workspace does not have that device
    await expect(
      agentRun().mintDeviceExecToken({ deviceId: 'private-of-a-elsewhere' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses once the run has ended', async () => {
    const { HeteroOperationPrincipalError } = await vi.importActual<typeof OperationPrincipal>(
      '@/server/services/heterogeneousAgent/operationPrincipal',
    );
    mocks.resolveOperation.mockRejectedValue(new HeteroOperationPrincipalError('ended', 409));

    await expect(
      agentRun().mintDeviceExecToken({ deviceId: 'private-of-a' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('still cannot reach the workspace-wide connect token or any other device write', async () => {
    await expect(agentRun().mintWorkspaceConnectToken()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining("cannot access 'device.mintWorkspaceConnectToken'"),
    });
    await expect(
      agentRun().updateDevice({ deviceId: 'private-of-a' } as never),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining("cannot access 'device.updateDevice'"),
    });
  });

  it('delegates a run through real caller-scope middleware with a freshly signed target token', async () => {
    const caller = createCaller({
      oidcAuth: { ...runToken, exp: Math.floor(Date.now() / 1000) + 600 },
      userId: runToken.sub,
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as never).device;
    const result = await caller.mintDeviceRunContext({
      deviceId: 'private-of-a',
      operationId: 'op-1',
      topicId: 'topic-1',
    });
    expect(result).toMatchObject({
      deviceId: 'private-of-a',
      operationId: 'op-1',
      topicId: 'topic-1',
      workspaceId: 'ws-1',
    });
    const claims = decodeJwt(result.runToken);
    expect(claims).toMatchObject({
      capabilities: ['caller:act'],
      device_id: 'private-of-a',
      operation_id: 'op-1',
      workspace_id: 'ws-1',
      sub: 'member-a',
      purpose: 'hetero-operation',
    });
    expect(claims.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 600);
    await expect(
      caller.mintDeviceRunContext({
        deviceId: 'private-of-b',
        operationId: 'op-1',
        topicId: 'topic-1',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('stays closed to a restricted API key holding every issuable scope', async () => {
    const issuable = API_KEY_SCOPES.filter((scope) => !isFullAccessApiKey([scope]));
    const apiKey = createCaller({
      apiKeyScopes: issuable,
      userId: 'member-a',
      workspaceId: 'ws-1',
      workspaceRole: 'member',
    } as never).device;

    await expect(apiKey.mintDeviceExecToken({ deviceId: 'private-of-a' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      apiKey.mintDeviceRunContext({ deviceId: 'private-of-a', operationId: 'op-1' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
