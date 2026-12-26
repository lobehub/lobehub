// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { failStuckTasks } from '@/server/services/taskLifecycle/failStuckTasks';

import { createTaskExecutionRouter } from './execution';

const mocks = vi.hoisted(() => ({ runOrQueueTask: vi.fn(), runTask: vi.fn() }));

vi.mock('@/server/services/taskRunner', () => ({
  TaskRunnerService: vi.fn().mockImplementation(function () {
    return { runOrQueueTask: mocks.runOrQueueTask, runTask: mocks.runTask };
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
    mocks.runOrQueueTask.mockReset();
    mocks.runOrQueueTask.mockResolvedValue({ success: true });
  });

  it('forwards a trimmed model and provider to the runner', async () => {
    await caller.run({ id: 'task_1', model: ' fixed-model ', provider: 'working' });

    expect(mocks.runOrQueueTask).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'fixed-model', provider: 'working', taskId: 'task_1' }),
    );
  });

  it('treats blank values as not passed', async () => {
    await caller.run({ id: 'task_1', model: '  ', provider: '' });

    expect(mocks.runOrQueueTask).toHaveBeenCalledWith(
      expect.objectContaining({ model: undefined, provider: undefined }),
    );
  });

  it('refuses a provider without a model before starting a run', async () => {
    await expect(caller.run({ id: 'task_1', provider: 'working' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });

    expect(mocks.runOrQueueTask).not.toHaveBeenCalled();
  });
});

describe('task.run at the concurrent-run cap', () => {
  const input = { id: 'task_1' };
  const ctx = {
    taskModel: { resolve: async (id: string) => ({ id }) },
    userId: 'user-1',
  } as never;

  beforeEach(() => {
    mocks.runOrQueueTask.mockReset().mockResolvedValue({ queued: true });
    mocks.runTask.mockReset().mockResolvedValue({ operationId: 'op-1' });
  });

  it('lets a run started from the product wait for a slot', async () => {
    await expect(createTaskExecutionRouter().createCaller(ctx).run(input)).resolves.toMatchObject({
      queued: true,
    });
    expect(mocks.runTask).not.toHaveBeenCalled();
  });

  it('never queues a dispatch that waits for its operation', async () => {
    await createTaskExecutionRouter(vi.fn()).createCaller(ctx).run(input);

    expect(mocks.runTask).toHaveBeenCalledTimes(1);
    expect(mocks.runOrQueueTask).not.toHaveBeenCalled();
  });
});

describe('task.cancelQueuedRun', () => {
  const callerFor = (task: Record<string, unknown>, cancelQueuedRunMock = vi.fn()) => ({
    caller: createTaskExecutionRouter().createCaller({
      taskModel: { cancelQueuedRun: cancelQueuedRunMock, resolve: async () => task },
      userId: 'user-1',
    } as never),
    cancelQueuedRunMock,
  });

  it('withdraws the waiting run', async () => {
    const { caller, cancelQueuedRunMock } = callerFor(
      { automationMode: null, id: 'task_1' },
      vi.fn().mockResolvedValue(true),
    );

    await expect(caller.cancelQueuedRun({ id: 'T-1' })).resolves.toEqual({
      canceled: true,
      success: true,
    });
    expect(cancelQueuedRunMock).toHaveBeenCalledWith('task_1');
  });

  it('keeps the waiting run of a recurring task, which would otherwise stop its loop', async () => {
    const { caller, cancelQueuedRunMock } = callerFor({
      automationMode: 'heartbeat',
      id: 'task_1',
    });

    await expect(caller.cancelQueuedRun({ id: 'T-1' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(cancelQueuedRunMock).not.toHaveBeenCalled();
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
