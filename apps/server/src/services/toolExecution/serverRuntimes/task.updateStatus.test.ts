import { describe, expect, it, vi } from 'vitest';

import { createTaskRuntime } from './task';

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.lobehub.com' } }));
vi.mock('@/server/routers/lambda/task', () => ({ taskRouter: { createCaller: vi.fn() } }));
vi.mock('@/server/services/task', () => ({ TaskService: vi.fn() }));

const setup = (status: string) => {
  const task = { id: 'task_1', identifier: 'T-1', status };
  const updateContext = vi.fn().mockResolvedValue(task);
  const updateStatus = vi.fn().mockResolvedValue({ data: task });
  const runtime = createTaskRuntime({
    agentModel: {} as never,
    operationId: 'op_self',
    taskCaller: { updateStatus } as never,
    taskId: 'task_1',
    taskModel: { resolve: async () => task, updateContext } as never,
    taskService: {} as never,
  });
  return { runtime, updateContext, updateStatus };
};

describe('updateTaskStatus on the task that owns the current operation', () => {
  it.each(['canceled', 'completed'] as const)(
    'records a %s request instead of interrupting the running agent',
    async (status) => {
      const { runtime, updateContext, updateStatus } = setup('running');

      const result = await runtime.updateTaskStatus({ status });

      expect(result.success).toBe(true);
      expect(updateContext).toHaveBeenCalledWith('task_1', {
        [status === 'canceled' ? 'cancellation' : 'completion']: {
          requestedByOperationId: 'op_self',
        },
      });
      expect(updateStatus).not.toHaveBeenCalled();
    },
  );

  it('cancels immediately when the task is not running, since no run end would consume a request', async () => {
    const { runtime, updateContext, updateStatus } = setup('paused');

    await runtime.updateTaskStatus({ status: 'canceled' });

    expect(updateContext).not.toHaveBeenCalled();
    expect(updateStatus).toHaveBeenCalledWith(expect.objectContaining({ status: 'canceled' }));
  });
});
