// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { failStuckTasks } from '@/server/services/taskLifecycle/failStuckTasks';

import { createTaskExecutionRouter } from './execution';

const mocks = vi.hoisted(() => ({ runTask: vi.fn() }));

vi.mock('@/server/services/taskRunner', () => ({
  TaskRunnerService: vi.fn().mockImplementation(function () {
    return { runTask: mocks.runTask };
  }),
}));
vi.mock('@/server/services/taskLifecycle/failStuckTasks', () => ({ failStuckTasks: vi.fn() }));
vi.mock('./procedures', async () => {
  const { z } = await import('zod');
  const { publicProcedure } = await import('@/libs/trpc/lambda');
  return {
    idInput: z.object({ id: z.string() }),
    taskProcedure: publicProcedure,
    taskProcedureWrite: publicProcedure,
  };
});

describe('task.run model override', () => {
  const caller = createTaskExecutionRouter().createCaller({
    taskModel: { resolve: async (id: string) => ({ id }) },
    userId: 'user-1',
  } as never);

  beforeEach(() => {
    mocks.runTask.mockReset();
    mocks.runTask.mockResolvedValue({ success: true });
  });

  it('forwards a trimmed model and provider to the runner', async () => {
    await caller.run({ id: 'task_1', model: ' fixed-model ', provider: 'working' });

    expect(mocks.runTask).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'fixed-model', provider: 'working', taskId: 'task_1' }),
    );
  });

  it('treats blank values as not passed', async () => {
    await caller.run({ id: 'task_1', model: '  ', provider: '' });

    expect(mocks.runTask).toHaveBeenCalledWith(
      expect.objectContaining({ model: undefined, provider: undefined }),
    );
  });

  it('refuses a provider without a model before starting a run', async () => {
    await expect(caller.run({ id: 'task_1', provider: 'working' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });

    expect(mocks.runTask).not.toHaveBeenCalled();
  });
});

describe('task.run started by a person', () => {
  const startedByPerson = async (ctx: Record<string, unknown>, flag?: boolean) => {
    mocks.runTask.mockReset();
    mocks.runTask.mockResolvedValue({ success: true });
    await createTaskExecutionRouter()
      .createCaller({
        taskModel: { resolve: async (id: string) => ({ id }) },
        userId: 'user-1',
        ...ctx,
      } as never)
      .run({ id: 'task_1', startedByPerson: flag });
    return mocks.runTask.mock.calls[0][0].startedByPerson;
  };

  it('takes the run buttons at their word only in a person session', async () => {
    expect(await startedByPerson({}, true)).toBe(true);
    expect(await startedByPerson({ apiKeyScopes: null }, true)).toBe(false);
    expect(
      await startedByPerson({ oidcAuth: { sub: 'user-1' }, oidcClientId: 'lobehub-cli' }, true),
    ).toBe(false);
  });

  it("does not count an Agent tool's in-process call, which carries no login", async () => {
    expect(await startedByPerson({ actingAgentId: 'agt_1' })).toBe(false);
  });
});

describe('task.watchdog', () => {
  beforeEach(() => {
    vi.mocked(failStuckTasks).mockReset();
    vi.mocked(failStuckTasks).mockResolvedValue({ checked: 0, failed: [], failedTasks: [] });
  });

  it("sweeps only the caller's own tasks", async () => {
    const caller = createTaskExecutionRouter().createCaller({
      serverDB: 'db',
      userId: 'user-1',
    } as never);

    await caller.watchdog();

    expect(failStuckTasks).toHaveBeenCalledWith('db', { userId: 'user-1', workspaceId: undefined });
  });

  it('keeps the sweep inside the active workspace', async () => {
    const caller = createTaskExecutionRouter().createCaller({
      serverDB: 'db',
      userId: 'user-1',
      workspaceId: 'ws-1',
    } as never);

    await caller.watchdog();

    expect(failStuckTasks).toHaveBeenCalledWith('db', { userId: 'user-1', workspaceId: 'ws-1' });
  });
});
