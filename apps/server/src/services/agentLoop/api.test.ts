import { Code, ConnectError } from '@connectrpc/connect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loopApi, loopHttpApi } from './api';

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  command: vi.fn(),
  pending: vi.fn(),
  read: vi.fn(),
  refresh: vi.fn(),
  schedule: vi.fn(),
}));
vi.mock('@/server/routers/lambda/aiAgent/procedures', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return { aiAgentBaseProcedure: trpc.procedure };
});
vi.mock('@/business/server/trpc-middlewares/rbacPermission', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return { withScopedPermission: () => trpc.middleware((opts) => opts.next()) };
});
vi.mock('@/server/modules/AgentLoop/configuration', async (original) => ({
  ...(await original<object>()),
  requireLoopDeployment: () => ({}),
}));
vi.mock('./inbox', async (original) => ({
  ...(await original<object>()),
  scheduleCommand: mocks.schedule,
  submitCommand: mocks.command,
}));
vi.mock('./views', async (original) => ({
  ...(await original<object>()),
  authorizeProjection: mocks.authorize,
  pendingActions: mocks.pending,
}));
vi.mock('./sourceRefresh', async (original) => ({
  ...(await original<object>()),
  refreshPlan: mocks.refresh,
}));
vi.mock('./transaction', async (original) => ({
  ...(await original<object>()),
  readTurn: mocks.read,
  controlledTurn: async (
    _db: unknown,
    _config: unknown,
    id: string,
    _change: unknown,
    apply: (turn: unknown) => unknown,
  ) => apply({ id }),
}));
const ctx = { serverDB: {}, workspaceId: 'workspace', userId: 'owner' };
const client = loopApi.createCaller(ctx as never);
const turnId = 'op_go_opaque';
const receipt = { turnId, acceptedSeq: 3, duplicate: false };
describe('agentLoop tRPC surface', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.command.mockResolvedValue({ result: receipt, eventId: 'command' });
  });
  it('keeps device, external and timing callbacks out of the user router', () => {
    expect(Object.keys(loopHttpApi._def.procedures).sort()).toEqual([
      'browserTiming',
      'deviceMcp',
      'external',
      'ticket',
    ]);
    expect(Object.keys(loopApi._def.procedures).sort()).toEqual([
      'answerInput',
      'claim',
      'command',
      'compactContext',
      'contextSummary',
      'decision',
      'getInput',
      'pendingActions',
      'previewContext',
      'receipt',
      'view',
    ]);
  });
  it('passes an authenticated workspace and thread scope to reads', async () => {
    const query = { threadId: 'thread', topicId: 'topic' };
    await client.pendingActions(query);
    expect(mocks.pending).toHaveBeenCalledWith(
      ctx.serverDB,
      {},
      expect.objectContaining(ctx),
      query,
    );
  });
  it.each(['steer', 'queue', 'followUps'])(
    'rejects ad hoc %s commands at the public boundary',
    async (kind) => {
      await expect(
        client.command({ turnId, body: { kind, text: 'raw', commandId: 'ignored' } as never }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(mocks.command).not.toHaveBeenCalled();
    },
  );
  it('authorizes each command and refreshes switched routes only on the first application', async () => {
    const body = {
      commandId: 'switch',
      kind: 'switch' as const,
      model: 'next',
      provider: 'provider',
    };
    await expect(client.command({ turnId, body })).resolves.toEqual(receipt);
    expect(mocks.authorize).toHaveBeenCalledWith(
      { id: turnId },
      expect.objectContaining(ctx),
      true,
    );
    expect(mocks.command).toHaveBeenCalledWith({ id: turnId }, body, 'owner');
    expect(mocks.schedule).toHaveBeenCalledWith(ctx.serverDB, {}, 'command');
    mocks.command.mockResolvedValue({ result: { ...receipt, duplicate: true } });
    await client.command({ turnId, body });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });
  it.each([
    [Code.Aborted, 'CONFLICT'],
    [Code.FailedPrecondition, 'CONFLICT'],
    [Code.PermissionDenied, 'FORBIDDEN'],
    [Code.NotFound, 'NOT_FOUND'],
    [Code.InvalidArgument, 'BAD_REQUEST'],
    [Code.Unavailable, 'SERVICE_UNAVAILABLE'],
  ] as const)('maps worker code %s without returning a private error', async (code, expected) => {
    mocks.read.mockRejectedValue(new ConnectError('private', code));
    await expect(client.view(turnId)).rejects.toMatchObject({
      code: expected,
      message: expect.not.stringContaining('private'),
    });
  });
});
