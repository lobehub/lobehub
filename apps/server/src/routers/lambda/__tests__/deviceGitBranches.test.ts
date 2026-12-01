// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deviceRouter } from '../device';

const mocks = vi.hoisted(() => ({
  listGitBranches: vi.fn(),
  listGitRemoteBranches: vi.fn(),
}));

// These tests drive the device router with a synthetic workspace context; workspace
// membership itself is covered by the device workspace-scope regression test, so the
// workspace builders are plain procedures here and the file keeps testing the device
// behaviour it owns.
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { trpc } = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  const passThrough = trpc.middleware(async (opts: any) => opts.next());

  return {
    ...actual,
    lobeWorkspaceAuth: passThrough,
    requireWorkspaceRole: () => passThrough,
    wsCompatProcedure: trpc.procedure,
    wsProcedure: trpc.procedure,
  };
});

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn() }));
vi.mock('@/database/models/device', () => ({ DeviceModel: class {} }));
vi.mock('@/server/services/deviceGateway', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deviceGateway: {
    listGitBranches: mocks.listGitBranches,
    listGitRemoteBranches: mocks.listGitRemoteBranches,
  },
}));

/**
 * The branch-list procedures feed replicas that persist what they answer. A
 * device that could not answer must not look like a repository with no
 * branches (`[]`), and the response must stay an array for released clients
 * (no `null`): only a procedure error satisfies both.
 */
describe('device branch-list procedures', () => {
  const caller = deviceRouter.createCaller({ userId: 'user' } as never);
  const input = { deviceId: 'device', path: '/repo' };

  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['listGitBranches', () => caller.listGitBranches(input), mocks.listGitBranches],
    [
      'listGitRemoteBranches',
      () => caller.listGitRemoteBranches(input),
      mocks.listGitRemoteBranches,
    ],
  ] as const)('%s rejects when the device could not answer', async (_name, call, gateway) => {
    gateway.mockResolvedValue(undefined);

    const error = await call().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TRPCError);
    expect((error as TRPCError).code).toBe('BAD_GATEWAY');
  });

  it.each([
    ['listGitBranches', () => caller.listGitBranches(input), mocks.listGitBranches],
    [
      'listGitRemoteBranches',
      () => caller.listGitRemoteBranches(input),
      mocks.listGitRemoteBranches,
    ],
  ] as const)('%s returns an empty answer as an empty array', async (_name, call, gateway) => {
    gateway.mockResolvedValue([]);

    await expect(call()).resolves.toEqual([]);
  });
});
