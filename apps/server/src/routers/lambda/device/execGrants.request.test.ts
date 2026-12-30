// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { execGrantsRouter } from './execGrants';

const { findOperation, grants, notify } = vi.hoisted(() => ({
  findOperation: vi.fn(),
  grants: new Map<string, any>(),
  notify: vi.fn(async () => {}),
}));

vi.mock('@/business/server/deviceOperationAudit', () => ({ recordDeviceOperation: vi.fn() }));
vi.mock('@/business/server/deviceExecRequest', () => ({
  notifyDeviceExecDecision: vi.fn(async () => {}),
  notifyDeviceExecRequest: notify,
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

/** `serverDB.select().from().where().limit()` resolves the device enroller's profile. */
const usersQuery = {
  from: () => usersQuery,
  limit: async () => [{ fullName: 'Bee', id: 'member-b', username: 'bee' }],
  where: () => usersQuery,
};
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) =>
    opts.next({ ctx: { ...opts.ctx, serverDB: { select: () => usersQuery } } }),
}));

const devices: Record<string, { userId: string; visibility: 'private' | 'public' }> = {
  'private-of-b': { userId: 'member-b', visibility: 'private' },
  'public-of-b': { userId: 'member-b', visibility: 'public' },
};
vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    findOwnOperationById = findOperation;
  },
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    async findWorkspaceDeviceById(deviceId: string) {
      const row = devices[deviceId];
      return row
        ? { deviceId, friendlyName: 'Build box', identitySource: 'machine-id', ...row }
        : undefined;
    }
  },
  ManagedDeviceRegistrationConflictError: class extends Error {},
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));

/** An in-memory stand-in with the model's request lifecycle. */
vi.mock('@/database/models/deviceExecGrant', () => ({
  DeviceExecGrantModel: class {
    async findActive(deviceId: string, granteeId: string) {
      return [...grants.values()].find(
        (g) =>
          g.deviceId === deviceId &&
          g.granteeId === granteeId &&
          g.status === 'approved' &&
          !g.revokedAt,
      );
    }
    async request(params: any) {
      const opId = params.operationId ?? params.context?.operationId ?? null;
      const pending = [...grants.values()].find(
        (g) =>
          g.deviceId === params.deviceId &&
          g.granteeId === params.granteeId &&
          g.status === 'pending' &&
          (g.operationId ?? null) === opId,
      );
      if (pending) return { created: false, request: pending };
      const row = {
        ...params,
        expiresAt: null,
        id: `00000000-0000-4000-8000-00000000000${grants.size + 1}`,
        lastUsedAt: null,
        operationId: opId,
        requestedCommand: params.command ?? null,
        revokedAt: null,
        scope: 'once',
        status: 'pending',
      };
      grants.set(row.id, row);
      return { created: true, request: row };
    }
    async findById(id: string) {
      return grants.get(id);
    }
    async decide({ id, decision, expiresAt, scope, target }: any) {
      const row = grants.get(id);
      if (!row || row.status !== 'pending') return undefined;
      Object.assign(
        row,
        decision === 'approve'
          ? {
              agentId: scope === 'agent' || scope === 'channel' ? (target?.agentId ?? null) : null,
              channelId: scope === 'channel' ? (target?.channelId ?? null) : null,
              expiresAt: expiresAt ?? null,
              scope: scope ?? 'user',
              status: 'approved',
            }
          : { revokedAt: new Date(), status: 'rejected' },
      );
      return row;
    }
    async revokeById({ id }: any) {
      const row = grants.get(id);
      if (!row || row.revokedAt) return false;
      row.revokedAt = new Date();
      return true;
    }
  },
  resolveExecCallerContext: async (_db: unknown, params: { operationId?: string | null }) =>
    params.operationId
      ? {
          agentId: 'agt-1',
          channelId: params.operationId === 'op-channel' ? 'chn-1' : undefined,
          operationId: params.operationId,
        }
      : {},
}));

type Role = 'admin' | 'member' | 'owner' | 'viewer';
const caller = (userId: string, role: Role = 'member', extra: Record<string, unknown> = {}) =>
  execGrantsRouter.createCaller({
    userId,
    workspaceId: 'ws-1',
    workspaceRole: role,
    ...extra,
  } as never);

describe('device exec requests', () => {
  beforeEach(() => {
    grants.clear();
    notify.mockClear();
  });

  it('opens one request, names the enroller, and notifies once', async () => {
    const first = await caller('member-a', 'member', {
      oidcAuth: { operation_id: 'op-1' },
    }).requestDeviceExec({ command: 'pnpm build', deviceId: 'public-of-b' });
    expect(first).toMatchObject({ approver: { id: 'member-b', name: 'Bee' }, status: 'pending' });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'pnpm build',
        deviceName: 'Build box',
        enrollerUserId: 'member-b',
        operationId: 'op-1',
        requesterUserId: 'member-a',
      }),
    );

    const again = await caller('member-a', 'member', {
      oidcAuth: { operation_id: 'op-1' },
    }).requestDeviceExec({ deviceId: 'public-of-b' });
    expect(again).toMatchObject({ requestId: (first as any).requestId });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('preserves the authenticated Cloud operation in the approval request', async () => {
    findOperation.mockResolvedValue({
      id: 'op-channel',
      metadata: {},
      status: 'running',
      userId: 'member-a',
      workspaceId: 'ws-1',
    });
    const auth = {
      device_exec_operation_id: 'op-channel',
      device_exec_workspace_id: 'ws-1',
      purpose: 'cli-sandbox',
      sub: 'member-a',
    };
    const first = await caller('member-a', 'member', { oidcAuth: auth }).requestDeviceExec({
      command: 'ls',
      deviceId: 'public-of-b',
    });
    expect(first).toMatchObject({ status: 'pending' });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agt-1',
        channelId: 'chn-1',
        operationId: 'op-channel',
      }),
    );
    await expect(
      caller('member-a', 'member', {
        oidcAuth: { ...auth, device_exec_workspace_id: 'ws-other' },
      }).requestDeviceExec({ deviceId: 'public-of-b' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('approves with a scope and refuses scopes unavailable to the request', async () => {
    const { requestId } = (await caller('member-a', 'member', {
      oidcAuth: { operation_id: 'op-1' },
    }).requestDeviceExec({ command: 'ls', deviceId: 'public-of-b' })) as { requestId: string };

    // op-1 has no channelId, so channel scope is refused.
    await expect(
      caller('member-b').decideDeviceExec({
        decision: 'approve',
        deviceId: 'public-of-b',
        requestId,
        scope: 'channel',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    const decided = await caller('member-b').decideDeviceExec({
      decision: 'approve',
      deviceId: 'public-of-b',
      requestId,
      scope: 'operation',
    });
    expect(decided).toMatchObject({ id: requestId, scope: 'operation', status: 'approved' });
  });

  it('needs no request from a manager, and refuses a device the caller cannot operate', async () => {
    expect(await caller('member-b').requestDeviceExec({ deviceId: 'public-of-b' })).toEqual({
      status: 'approved',
    });
    await expect(
      caller('member-a').requestDeviceExec({ deviceId: 'private-of-b' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller('viewer-1', 'viewer').requestDeviceExec({ deviceId: 'public-of-b' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(notify).not.toHaveBeenCalled();
  });

  it('lets the enroller approve, and the requester see it', async () => {
    const { requestId } = (await caller('member-a').requestDeviceExec({
      deviceId: 'public-of-b',
    })) as { requestId: string };
    const status = () =>
      caller('member-a').getDeviceExecRequest({ deviceId: 'public-of-b', requestId });

    expect(await status()).toMatchObject({ status: 'pending' });
    await expect(
      caller('member-c').decideDeviceExec({
        decision: 'approve',
        deviceId: 'public-of-b',
        requestId,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await caller('member-b').decideDeviceExec({
      decision: 'approve',
      deviceId: 'public-of-b',
      requestId,
    });
    expect(await status()).toMatchObject({ status: 'approved' });
    await expect(
      caller('member-b').decideDeviceExec({
        decision: 'reject',
        deviceId: 'public-of-b',
        requestId,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it("hides one member's request from another", async () => {
    const { requestId } = (await caller('member-a').requestDeviceExec({
      deviceId: 'public-of-b',
    })) as { requestId: string };
    await expect(
      caller('member-c').getDeviceExecRequest({ deviceId: 'public-of-b', requestId }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
