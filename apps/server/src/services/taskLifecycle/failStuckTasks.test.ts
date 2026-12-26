// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { failStuckTasks } from './failStuckTasks';

const mocks = vi.hoisted(() => ({
  constructed: [] as unknown[][],
  findOwnStuckTasks: vi.fn(),
  findStuckTasks: vi.fn(),
  updateStatus: vi.fn(),
}));

vi.mock('@/database/models/task', () => ({
  TaskModel: Object.assign(
    vi.fn().mockImplementation(function (...args: unknown[]) {
      mocks.constructed.push(args);
      return { findOwnStuckTasks: mocks.findOwnStuckTasks, updateStatus: mocks.updateStatus };
    }),
    { findStuckTasks: mocks.findStuckTasks },
  ),
}));
vi.mock('@/business/server/task/notifyTaskRunFailed', () => ({
  notifyTaskRunFailed: vi.fn().mockResolvedValue(undefined),
}));

const stuck = {
  assigneeAgentId: null,
  createdByUserId: 'user-1',
  id: 'task_1',
  identifier: 'T-1',
  name: null,
  workspaceId: null,
};

describe('failStuckTasks', () => {
  beforeEach(() => {
    mocks.constructed.length = 0;
    mocks.findOwnStuckTasks.mockReset().mockResolvedValue([stuck]);
    mocks.findStuckTasks.mockReset().mockResolvedValue([stuck]);
    mocks.updateStatus.mockReset().mockResolvedValue(undefined);
  });

  it('only scans the scoped caller tasks when a scope is given', async () => {
    const result = await failStuckTasks('db' as never, { userId: 'user-1', workspaceId: 'ws-1' });

    expect(mocks.constructed[0]).toEqual(['db', 'user-1', 'ws-1']);
    expect(mocks.findOwnStuckTasks).toHaveBeenCalledTimes(1);
    expect(mocks.findStuckTasks).not.toHaveBeenCalled();
    expect(result.failed).toEqual(['T-1']);
  });

  it('scans every task without a scope (cron sweep)', async () => {
    await failStuckTasks('db' as never);

    expect(mocks.findStuckTasks).toHaveBeenCalledWith('db');
    expect(mocks.findOwnStuckTasks).not.toHaveBeenCalled();
  });
});
