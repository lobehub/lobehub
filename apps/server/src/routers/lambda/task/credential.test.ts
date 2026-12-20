// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hashTaskInstruction } from '@/server/services/taskRunner/credentialAllowance';

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  setCredentialAllowance: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));
vi.mock('@/database/models/task', () => ({
  TaskModel: vi.fn().mockImplementation(function () {
    return mocks;
  }),
}));

// Through the router's entry, the way the app loads it: the Task procedures sit on an import cycle.
const { taskRouter } = await import('.');

const task = {
  assigneeAgentId: 'agt_ops',
  assigneeUserId: 'owner',
  createdByUserId: 'creator',
  credentialAllowance: null,
  id: 'task_1',
  instruction: 'Analyse new payments',
  workspaceId: 'ws_1',
};

const caller = (ctx: Record<string, unknown> = {}) =>
  taskRouter.createCaller({ serverDB: {}, userId: 'owner', ...ctx } as any);

const expectCode = async (promise: Promise<unknown>, code: TRPCError['code']) => {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(TRPCError);
  expect((error as TRPCError).code).toBe(code);
};

describe('task credential allowance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolve.mockResolvedValue({ ...task });
    mocks.setCredentialAllowance.mockResolvedValue({ ...task });
  });

  it("binds the responsible person's allowance to the Task as it is now", async () => {
    await caller().setCredentialAllowance({ id: 'T-1', keys: ['DC_CLI_TOKEN', 'DC_CLI_TOKEN'] });

    expect(mocks.setCredentialAllowance).toHaveBeenCalledWith('task_1', {
      agentId: 'agt_ops',
      allowedAt: expect.any(String),
      allowedBy: 'owner',
      instructionHash: hashTaskInstruction('Analyse new payments'),
      keys: ['DC_CLI_TOKEN'],
    });
  });

  it('clears the allowance with an empty list', async () => {
    await caller().setCredentialAllowance({ id: 'T-1', keys: [] });
    expect(mocks.setCredentialAllowance).toHaveBeenCalledWith('task_1', null);
  });

  it('refuses an API key, a run token or the CLI login an Agent shell can reach', async () => {
    await expectCode(
      caller({ apiKeyScopes: ['task:write'] }).setCredentialAllowance({
        id: 'T-1',
        keys: ['DC_CLI_TOKEN'],
      }),
      'FORBIDDEN',
    );
    await expectCode(
      caller({ oidcAuth: { sub: 'owner' }, oidcClientId: 'lobehub-cli' }).setCredentialAllowance({
        id: 'T-1',
        keys: ['DC_CLI_TOKEN'],
      }),
      'FORBIDDEN',
    );
    expect(mocks.setCredentialAllowance).not.toHaveBeenCalled();
  });

  it('refuses anyone but the responsible person, and a Task with no Agent to bind to', async () => {
    // The creator of a workspace Task assigned to someone else.
    await expectCode(
      caller({ userId: 'creator' }).setCredentialAllowance({ id: 'T-1', keys: ['DC_CLI_TOKEN'] }),
      'FORBIDDEN',
    );
    // A workspace Task nobody is assigned to has no responsible person.
    mocks.resolve.mockResolvedValue({ ...task, assigneeUserId: null });
    await expectCode(
      caller({ userId: 'creator' }).setCredentialAllowance({ id: 'T-1', keys: ['DC_CLI_TOKEN'] }),
      'FORBIDDEN',
    );
    mocks.resolve.mockResolvedValue({ ...task, assigneeAgentId: null });
    await expectCode(
      caller().setCredentialAllowance({ id: 'T-1', keys: ['DC_CLI_TOKEN'] }),
      'PRECONDITION_FAILED',
    );
    expect(mocks.setCredentialAllowance).not.toHaveBeenCalled();
  });

  it('lets the creator allow keys on a Task in their personal space', async () => {
    mocks.resolve.mockResolvedValue({ ...task, assigneeUserId: null, workspaceId: null });
    await caller({ userId: 'creator' }).setCredentialAllowance({
      id: 'T-1',
      keys: ['DC_CLI_TOKEN'],
    });
    expect(mocks.setCredentialAllowance).toHaveBeenCalledWith(
      'task_1',
      expect.objectContaining({ allowedBy: 'creator' }),
    );
  });

  it('refuses names a managed computer would never accept', async () => {
    await expectCode(
      caller().setCredentialAllowance({ id: 'T-1', keys: ['LD_PRELOAD'] }),
      'BAD_REQUEST',
    );
  });

  it('reports the allowance, whether it still reaches the runs, and who may change it', async () => {
    expect(await caller().getCredentialAllowance({ id: 'T-1' })).toEqual({
      canEdit: true,
      keys: [],
    });
    mocks.resolve.mockResolvedValue({
      ...task,
      credentialAllowance: {
        agentId: 'agt_ops',
        allowedAt: '2026-12-20T09:00:00.000Z',
        allowedBy: 'owner',
        instructionHash: hashTaskInstruction('an older instruction'),
        keys: ['DC_CLI_TOKEN'],
      },
    });
    expect(await caller({ userId: 'creator' }).getCredentialAllowance({ id: 'T-1' })).toEqual({
      allowedAt: '2026-12-20T09:00:00.000Z',
      canEdit: false,
      keys: ['DC_CLI_TOKEN'],
      status: 'instructionChanged',
    });
  });
});
