import { describe, expect, it, vi } from 'vitest';

import {
  canSettleUnsettledAgentRunExit,
  onUnsettledAgentRunExit,
} from '../device/agentRunRegistry';
import { createOrphanRunSweeper, type OrphanRunDeps, settleOrphanRuns } from './orphanRuns';
import type { TaskEntry } from './taskRegistry';

const entry = (
  id: string,
  pid: number,
  workspaceId?: string,
  agentType = 'antigravity',
): TaskEntry => ({
  agentType,
  operationId: `op-${id}`,
  pid,
  startedAt: '2026-12-02T07:37:22.637Z',
  taskId: `op-${id}`,
  topicId: `tpc-${id}`,
  workspaceId,
});

const setup = (tasks: TaskEntry[], overrides: Partial<OrphanRunDeps> = {}) => {
  const deps: OrphanRunDeps = {
    info: vi.fn(),
    interrupt: vi.fn(async () => ({ deviceCancellationConfirmed: true, success: true })),
    isProcessAlive: (pid) => pid === 1,
    listTasks: () => tasks,
    removeTask: vi.fn(),
    ...overrides,
  };
  return deps;
};

describe('settleOrphanRuns', () => {
  it('stops runs whose wrapper died with the previous daemon and leaves live runs alone', async () => {
    const deps = setup([entry('live', 1), entry('dead', 2, 'ws-1')]);

    await expect(settleOrphanRuns(deps)).resolves.toBe(1);

    expect(deps.interrupt).toHaveBeenCalledTimes(1);
    expect(deps.interrupt).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op-dead' }),
    );
    expect(deps.removeTask).toHaveBeenCalledWith('op-dead');
    expect(deps.removeTask).not.toHaveBeenCalledWith('op-live');
  });

  it('keeps the entry for a later connection when the device cannot confirm the exit yet', async () => {
    const deps = setup([entry('dead', 2, 'ws-1')], {
      interrupt: vi.fn(async () => ({ deviceCancellationConfirmed: false, success: false })),
    });

    await expect(settleOrphanRuns(deps)).resolves.toBe(0);
    expect(deps.removeTask).not.toHaveBeenCalled();
  });

  it('keeps the entry when the server call fails', async () => {
    const deps = setup([entry('dead', 2)], {
      interrupt: vi.fn(async () => {
        throw new Error('fetch failed');
      }),
    });

    await expect(settleOrphanRuns(deps)).resolves.toBe(0);
    expect(deps.removeTask).not.toHaveBeenCalled();
    expect(deps.info).toHaveBeenCalledWith(expect.stringContaining('fetch failed'));
  });

  it('leaves remote-platform runs alone, since the server cannot confirm their stop', async () => {
    const deps = setup([entry('remote', 2, 'ws-1', 'openclaw')]);

    await expect(settleOrphanRuns(deps)).resolves.toBe(0);
    expect(deps.interrupt).not.toHaveBeenCalled();
    expect(deps.removeTask).not.toHaveBeenCalled();
  });

  it('drops the entry of a run the server already finished', async () => {
    const deps = setup([entry('done', 2)], {
      interrupt: vi.fn(async () => ({ success: false })),
    });

    await expect(settleOrphanRuns(deps)).resolves.toBe(0);
    expect(deps.removeTask).toHaveBeenCalledWith('op-done');
  });
});

describe('createOrphanRunSweeper', () => {
  it('settles wrappers that die while the daemon lives only when enabled', () => {
    onUnsettledAgentRunExit(undefined);
    const interrupt = vi.fn();

    createOrphanRunSweeper({ enabled: false, info: vi.fn(), interrupt });
    expect(canSettleUnsettledAgentRunExit()).toBe(false);

    createOrphanRunSweeper({ enabled: true, info: vi.fn(), interrupt });
    expect(canSettleUnsettledAgentRunExit()).toBe(true);
    onUnsettledAgentRunExit(undefined);
  });
});
