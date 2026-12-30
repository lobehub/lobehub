import type { TaskItem } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TaskServiceDeps } from './deps';
import { requestRunSkip } from './runSkip';

const task = (overrides: Partial<TaskItem> = {}) =>
  ({
    automationMode: 'schedule',
    context: {},
    id: 'task-1',
    identifier: 'T-1',
    status: 'running',
    ...overrides,
  }) as TaskItem;

describe('requestRunSkip', () => {
  let deps: TaskServiceDeps;
  let updateContext: ReturnType<typeof vi.fn>;
  let findByTaskId: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    updateContext = vi.fn().mockImplementation(async () => task());
    findByTaskId = vi.fn().mockResolvedValue([{ operationId: 'op-1', status: 'running' }]);
    deps = {
      taskModel: { findById: vi.fn().mockResolvedValue(task()), updateContext },
      taskTopicModel: { findByTaskId },
    } as unknown as TaskServiceDeps;
  });

  it("records the skip against the caller's own running run", async () => {
    await requestRunSkip(deps, { id: 'task-1', operationId: 'op-1' });

    expect(updateContext).toHaveBeenCalledWith('task-1', {
      skip: { requestedByOperationId: 'op-1' },
    });
  });

  it('refuses a task without automation', async () => {
    (deps.taskModel.findById as ReturnType<typeof vi.fn>).mockResolvedValue(
      task({ automationMode: null }),
    );

    await expect(requestRunSkip(deps, { id: 'task-1', operationId: 'op-1' })).rejects.toThrow(
      TRPCError,
    );
    expect(updateContext).not.toHaveBeenCalled();
  });

  it('refuses an operation that is not a running run of the task', async () => {
    findByTaskId.mockResolvedValue([
      { operationId: 'op-1', status: 'completed' },
      { operationId: 'op-2', status: 'running' },
    ]);

    await expect(requestRunSkip(deps, { id: 'task-1', operationId: 'op-1' })).rejects.toThrow(
      /only be skipped from inside that run/,
    );
    expect(updateContext).not.toHaveBeenCalled();
  });
});
