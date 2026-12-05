import { describe, expect, it, vi } from 'vitest';

import { createTaskRuntime } from './task';

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://app.lobehub.com' } }));
vi.mock('@/server/routers/lambda/task', () => ({ taskRouter: { createCaller: vi.fn() } }));
vi.mock('@/server/services/task', () => ({ TaskService: vi.fn() }));

const setup = () => {
  const task = { id: 'task_1', identifier: 'T-1', status: 'running' };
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
  it('records a completion request instead of interrupting the running agent', async () => {
    const { runtime, updateContext, updateStatus } = setup();

    const result = await runtime.updateTaskStatus({ status: 'completed' });

    expect(result.success).toBe(true);
    expect(updateContext).toHaveBeenCalledWith('task_1', {
      completion: { requestedByOperationId: 'op_self' },
    });
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it('hands a cancel to updateStatus with the operation so the service can defer it', async () => {
    const { runtime, updateContext, updateStatus } = setup();
    updateStatus.mockResolvedValue({
      cancellationDeferred: true,
      data: { id: 'task_1', identifier: 'T-1' },
    });

    const result = await runtime.updateTaskStatus({ status: 'canceled' });

    expect(updateStatus).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'task_1', operationId: 'op_self', status: 'canceled' }),
    );
    expect(updateContext).not.toHaveBeenCalled();
    expect(result.content).toContain('cancellation requested');
  });
});
