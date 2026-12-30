import { HETERO_CALLER_SCOPES } from '@lobechat/const/apiKeyScope';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createCallerFactory, publicProcedure } from '@/libs/trpc/lambda';
import { trpc } from '@/libs/trpc/lambda/init';
import type * as CallerToken from '@/server/services/heterogeneousAgent/callerToken';

import { oidcAuth } from '../oidcAuth';

const { authorizeCaller } = vi.hoisted(() => ({ authorizeCaller: vi.fn() }));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(async () => ({})) }));
vi.mock('@/server/services/heterogeneousAgent/callerToken', async (importOriginal) => ({
  ...(await importOriginal<typeof CallerToken>()),
  authorizeHeteroCallerToken: authorizeCaller,
}));

// Minimal router that exercises oidcAuth
const testRouter = trpc.router({
  ping: trpc.procedure.use(oidcAuth).query(({ ctx }) => ctx.userId ?? null),
});

const createCaller = createCallerFactory(testRouter);

describe('oidcAuth middleware', () => {
  it('sets userId from sub when oidcAuth is a normal token', async () => {
    const caller = createCaller({
      oidcAuth: { purpose: 'cli-sandbox', sub: 'user-abc' },
    } as any);

    const result = await caller.ping();

    expect(result).toBe('user-abc');
  });

  it('sets userId when oidcAuth has no purpose field (standard OIDC token)', async () => {
    const caller = createCaller({
      oidcAuth: { sub: 'user-abc' },
    } as any);

    const result = await caller.ping();

    expect(result).toBe('user-abc');
  });

  it('passes through with null userId when oidcAuth is absent', async () => {
    const caller = createCaller({} as any);

    const result = await caller.ping();

    expect(result).toBeNull();
  });

  it('rejects hetero-operation tokens to block misuse on normal authed routes', async () => {
    const caller = createCaller({
      oidcAuth: { purpose: 'hetero-operation', sub: 'user-abc' },
    } as any);

    await expect(caller.ping()).rejects.toThrow(TRPCError);
    await expect(caller.ping()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });
});

/**
 * Regression: a device run's agent had only a token these routes refused, so it
 * fell back to the device's own login and wrote as whoever was logged in there.
 */
describe('oidcAuth with a device run caller token', () => {
  const callerToken = (overrides: Record<string, unknown> = {}) => ({
    aud: 'urn:lobehub:hetero-operation',
    capabilities: ['caller:act', 'hetero:ingest', 'hetero:finish'],
    exp: 2,
    iat: 1,
    iss: 'urn:lobehub:internal',
    jti: 'jti-1',
    operation_id: 'op-1',
    purpose: 'hetero-operation',
    sub: 'user-initiator',
    workspace_id: 'ws-team',
    ...overrides,
  });

  beforeEach(() => {
    authorizeCaller.mockReset();
    authorizeCaller.mockResolvedValue({ operationId: 'op-1', userId: 'user-initiator' });
  });

  it('acts as the user who started the run, in the requested workspace', async () => {
    const caller = createCaller({ oidcAuth: callerToken(), workspaceId: 'ws-team' } as any);

    await expect(caller.ping()).resolves.toBe('user-initiator');
    expect(authorizeCaller).toHaveBeenCalledWith(
      expect.objectContaining({
        claims: expect.objectContaining({ operation_id: 'op-1', sub: 'user-initiator' }),
        requestedWorkspaceId: 'ws-team',
      }),
    );
  });

  it('still refuses an operation token without caller:act, with the message lh recognizes', async () => {
    const caller = createCaller({
      oidcAuth: callerToken({ capabilities: ['hetero:ingest', 'hetero:finish'] }),
      workspaceId: 'ws-team',
    } as any);

    await expect(caller.ping()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'hetero-operation tokens are not accepted on this endpoint',
    });
    expect(authorizeCaller).not.toHaveBeenCalled();
  });

  it('reports an ended run as UNAUTHORIZED and another workspace as FORBIDDEN', async () => {
    const { HeteroCallerTokenError } =
      await import('@/server/services/heterogeneousAgent/callerToken');
    const caller = createCaller({ oidcAuth: callerToken(), workspaceId: 'ws-team' } as any);

    authorizeCaller.mockRejectedValueOnce(
      new HeteroCallerTokenError('This run has ended, so its token no longer works.', 401),
    );
    await expect(caller.ping()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'This run has ended, so its token no longer works.',
    });

    authorizeCaller.mockRejectedValueOnce(
      new HeteroCallerTokenError(
        "This run's token only works in workspace ws-team, not in workspace ws-other.",
        403,
      ),
    );
    await expect(caller.ping()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

/**
 * Public routes serve signed-out visitors and read `ctx.userId` for the signed-in
 * user's own data, so an operation token must not read there as its `sub`.
 */
describe('publicProcedure with an operation token', () => {
  const publicRouter = trpc.router({
    // namespace `message` needs `chat:read`, which HETERO_CALLER_SCOPES covers
    message: trpc.router({
      getMessages: publicProcedure.query(({ ctx }) => ({
        apiKeyScopes: ctx.apiKeyScopes ?? null,
        userId: ctx.userId ?? null,
      })),
    }),
    // a namespace a run's caller token is not allowed on
    market: trpc.router({
      creds: trpc.router({
        list: publicProcedure.query(({ ctx }) => ctx.userId ?? null),
      }),
    }),
  });
  const createPublicCaller = createCallerFactory(publicRouter);

  const operationToken = (overrides: Record<string, unknown> = {}) => ({
    aud: 'urn:lobehub:hetero-operation',
    capabilities: ['hetero:ingest', 'hetero:finish', 'work:write'],
    exp: 2,
    iat: 1,
    iss: 'urn:lobehub:internal',
    jti: 'jti-1',
    operation_id: 'op-1',
    purpose: 'hetero-operation',
    sub: 'user-owner',
    workspace_id: 'ws-team',
    ...overrides,
  });

  beforeEach(() => {
    authorizeCaller.mockReset();
    authorizeCaller.mockResolvedValue({ operationId: 'op-1', userId: 'user-owner' });
  });

  it('reads a token without caller:act as signed out', async () => {
    const caller = createPublicCaller({
      oidcAuth: operationToken(),
      userId: 'user-owner',
      workspaceId: 'ws-team',
    } as any);

    await expect(caller.message.getMessages()).resolves.toEqual({
      apiKeyScopes: null,
      userId: null,
    });
    await expect(caller.market.creds.list()).resolves.toBeNull();
    expect(authorizeCaller).not.toHaveBeenCalled();
  });

  it('reads a legacy token without operation claims as signed out', async () => {
    const caller = createPublicCaller({
      oidcAuth: { purpose: 'hetero-operation', sub: 'user-owner' },
      userId: 'user-owner',
    } as any);

    await expect(caller.message.getMessages()).resolves.toEqual({
      apiKeyScopes: null,
      userId: null,
    });
  });

  it("acts as a device run's caller within the run's scopes", async () => {
    const caller = createPublicCaller({
      oidcAuth: operationToken({ capabilities: ['caller:act', 'hetero:ingest'] }),
      userId: 'user-owner',
      workspaceId: 'ws-team',
    } as any);

    const result = await caller.message.getMessages();
    expect(result.userId).toBe('user-owner');
    expect(result.apiKeyScopes).toEqual([...HETERO_CALLER_SCOPES]);
    await expect(caller.market.creds.list()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('reads a caller token whose run has ended as signed out', async () => {
    const { HeteroCallerTokenError } =
      await import('@/server/services/heterogeneousAgent/callerToken');
    authorizeCaller.mockRejectedValue(
      new HeteroCallerTokenError('This run has ended, so its token no longer works.', 401),
    );
    const caller = createPublicCaller({
      oidcAuth: operationToken({ capabilities: ['caller:act', 'hetero:ingest'] }),
      userId: 'user-owner',
      workspaceId: 'ws-team',
    } as any);

    await expect(caller.message.getMessages()).resolves.toEqual({
      apiKeyScopes: null,
      userId: null,
    });
    await expect(caller.market.creds.list()).resolves.toBeNull();
  });

  it('leaves session and ordinary OIDC callers untouched', async () => {
    const session = createPublicCaller({ userId: 'user-a' } as any);
    await expect(session.message.getMessages()).resolves.toEqual({
      apiKeyScopes: null,
      userId: 'user-a',
    });

    const oidc = createPublicCaller({
      oidcAuth: { purpose: 'cli', sub: 'user-b' },
      userId: 'user-b',
    } as any);
    await expect(oidc.market.creds.list()).resolves.toBe('user-b');

    const anonymous = createPublicCaller({} as any);
    await expect(anonymous.message.getMessages()).resolves.toEqual({
      apiKeyScopes: null,
      userId: null,
    });
  });
});
