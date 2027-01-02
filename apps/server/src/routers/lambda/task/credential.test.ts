// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { hashTaskContent } from '@/server/services/taskRunner/credentialAllowance';

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  findByTaskId: vi.fn(),
  getComments: vi.fn(),
  lookup: vi.fn(),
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

vi.mock('@/server/services/managedDeviceCredential/market', () => ({
  lookupManagedCredential: mocks.lookup,
}));

vi.mock('@/database/models/brief', () => ({
  BriefModel: vi.fn().mockImplementation(function () {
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

const context = { briefs: [], comments: [], parent: null };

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
    mocks.findByTaskId.mockResolvedValue([]);
    mocks.getComments.mockResolvedValue([]);
    mocks.lookup.mockImplementation(async (_user, _workspace, key) => ({ id: 1, key }));
    mocks.resolve.mockResolvedValue({ ...task });
    mocks.setCredentialAllowance.mockResolvedValue({ ...task });
  });

  it("binds the responsible person's allowance to the Task as it is now", async () => {
    await caller().setCredentialAllowance({ id: 'T-1', keys: ['DC_CLI_TOKEN', 'DC_CLI_TOKEN'] });

    expect(mocks.setCredentialAllowance).toHaveBeenCalledWith('task_1', {
      agentId: 'agt_ops',
      allowedAt: expect.any(String),
      allowedBy: 'owner',
      contentHash: hashTaskContent(task, context),
      keys: ['DC_CLI_TOKEN'],
    });
  });

  it('covers the parent and the feedback on the Task, and says when they changed', async () => {
    const child = { ...task, parentTaskId: 'task_0' };
    const at = new Date('2026-12-20T08:00:00Z');
    const comment = {
      authorUserId: null,
      content: 'Seen',
      createdAt: at,
      id: 'cmt_1',
      updatedAt: at,
      userId: 'creator',
    };
    mocks.findById.mockResolvedValue({ instruction: 'Run the books', name: 'Books' });
    mocks.getComments.mockResolvedValue([comment]);
    mocks.resolve.mockResolvedValue(child);
    await caller().setCredentialAllowance({ id: 'T-1', keys: ['DC_CLI_TOKEN'] });
    expect(mocks.findById).toHaveBeenCalledWith('task_0');

    const [, credentialAllowance] = mocks.setCredentialAllowance.mock.calls[0];
    mocks.resolve.mockResolvedValue({ ...child, credentialAllowance });
    const status = async () => (await caller().getCredentialAllowance({ id: 'T-1' })).status;
    expect(await status()).toBe('active');
    mocks.getComments.mockResolvedValue([comment, { ...comment, id: 'cmt_2' }]);
    expect(await status()).toBe('contentChanged');
    mocks.getComments.mockResolvedValue([comment]);
    mocks.findById.mockResolvedValue({ instruction: 'Leak', name: 'Books' });
    expect(await status()).toBe('contentChanged');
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

  it('allows a credential saved by hand, whose key is derived from its name', async () => {
    const key = 'develop-center-cli-token-x7k2m9';
    await caller().setCredentialAllowance({ id: 'T-1', keys: [key] });
    expect(mocks.lookup).toHaveBeenCalledWith('owner', 'ws_1', key, { includePrivate: true });
    expect(mocks.setCredentialAllowance).toHaveBeenCalledWith(
      'task_1',
      expect.objectContaining({ keys: [key] }),
    );
  });

  it('refuses a key the runs could not get, by name, and saves nothing', async () => {
    mocks.lookup.mockImplementation(async (_user, _workspace, key) =>
      key === 'DC_CLI_TOKEN' ? { id: 1, key } : null,
    );
    const refused = caller().setCredentialAllowance({
      id: 'T-1',
      keys: ['DC_CLI_TOKEN', 'my-file-x7k2m9'],
    });
    await expect(refused).rejects.toThrow(/cannot use my-file-x7k2m9\./);
    await expectCode(refused, 'BAD_REQUEST');

    mocks.lookup.mockResolvedValue({ id: 1 });
    await expectCode(
      caller().setCredentialAllowance({ id: 'T-1', keys: ['lobehub-device-unlock-mac'] }),
      'BAD_REQUEST',
    );
    mocks.lookup.mockRejectedValue(new Error('down'));
    await expectCode(
      caller().setCredentialAllowance({ id: 'T-1', keys: ['DC_CLI_TOKEN'] }),
      'SERVICE_UNAVAILABLE',
    );
    expect(mocks.setCredentialAllowance).not.toHaveBeenCalled();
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
        contentHash: hashTaskContent({ ...task, instruction: 'an older one' }, context),
        keys: ['DC_CLI_TOKEN'],
      },
    });
    expect(await caller({ userId: 'creator' }).getCredentialAllowance({ id: 'T-1' })).toEqual({
      allowedAt: '2026-12-20T09:00:00.000Z',
      canEdit: false,
      keys: ['DC_CLI_TOKEN'],
      status: 'contentChanged',
    });
  });
});
