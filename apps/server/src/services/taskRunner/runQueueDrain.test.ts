// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskModel } from '@/database/models/task';

import { runHeartbeatTick } from './heartbeatTick';
import { TaskRunnerService } from './index';
import { drainTaskRunQueue } from './runQueueDrain';
import { runScheduleTick } from './scheduleTick';

const mocks = vi.hoisted(() => ({
  dropQueuedRun: vi.fn(),
  getMember: vi.fn(),
  runOrQueueTask: vi.fn(),
  scheduleNextTopic: vi.fn(),
  scheduleRunQueueDrain: vi.fn(),
  updateStatusIfCurrent: vi.fn(),
}));

vi.mock('@/database/server', () => ({ getServerDB: vi.fn().mockResolvedValue({}) }));
vi.mock('@/database/models/task', () => ({
  TaskModel: Object.assign(
    vi.fn(function () {
      return { updateStatusIfCurrent: mocks.updateStatusIfCurrent };
    }),
    { dropQueuedRun: mocks.dropQueuedRun, findQueuedRun: vi.fn(), listQueuedRuns: vi.fn() },
  ),
}));
vi.mock('@/database/models/workspaceMember', () => ({
  WorkspaceMemberModel: vi.fn(function () {
    return { getMember: mocks.getMember };
  }),
}));
vi.mock('@/server/services/taskScheduler', () => ({
  createTaskSchedulerModule: () => ({
    scheduleNextTopic: mocks.scheduleNextTopic,
    scheduleRunQueueDrain: mocks.scheduleRunQueueDrain,
  }),
}));
vi.mock('./index', () => ({
  TaskRunnerService: vi.fn(function () {
    return { runOrQueueTask: mocks.runOrQueueTask };
  }),
}));
vi.mock('./heartbeatTick', () => ({ runHeartbeatTick: vi.fn() }));
vi.mock('./scheduleTick', () => ({ runScheduleTick: vi.fn() }));

const waitingTask = (
  id: string,
  { context, run, ...task }: { context?: object; run?: object; [key: string]: unknown } = {},
) => ({
  archivedAt: null,
  context: {
    ...context,
    queuedRun: {
      id: `run-${id}`,
      queuedAt: `2026-12-25T00:00:00.00${id.length}Z`,
      status: 'backlog',
      trigger: 'manual',
      userId: 'starter',
      ...run,
    },
  },
  createdByUserId: 'creator',
  id,
  identifier: id.toUpperCase(),
  status: 'backlog',
  workspaceId: null,
  ...task,
});

const queueOf = (...tasks: { id: string }[]) => {
  vi.mocked(TaskModel.listQueuedRuns).mockResolvedValue(tasks as any);
  vi.mocked(TaskModel.findQueuedRun).mockImplementation(
    async (_db, _owner, id) => tasks.find((task) => task.id === id) as any,
  );
};

const owner = { userId: 'creator' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getMember.mockResolvedValue({ role: 'member' });
  mocks.runOrQueueTask.mockResolvedValue({ operationId: 'op' });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('drainTaskRunQueue', () => {
  it('starts the waiting runs as they were asked for, by the person who asked', async () => {
    queueOf(waitingTask('t1', { run: { extraPrompt: 'go' }, workspaceId: 'ws-1' }));

    await expect(drainTaskRunQueue(owner)).resolves.toEqual({
      dropped: 0,
      started: 1,
      waiting: false,
    });
    expect(TaskRunnerService).toHaveBeenCalledWith({}, 'starter', 'ws-1');
    expect(mocks.runOrQueueTask).toHaveBeenCalledWith({
      extraPrompt: 'go',
      queuedRunId: 'run-t1',
      taskId: 't1',
      trigger: 'manual',
    });
    expect(mocks.scheduleRunQueueDrain).not.toHaveBeenCalled();
  });

  it('starts nothing for someone who left the workspace', async () => {
    mocks.getMember.mockResolvedValue(undefined);
    queueOf(waitingTask('t1', { workspaceId: 'ws-1' }));

    await expect(drainTaskRunQueue(owner)).resolves.toMatchObject({ dropped: 1, started: 0 });
    expect(mocks.getMember).toHaveBeenCalledWith('ws-1', 'starter');
    expect(mocks.runOrQueueTask).not.toHaveBeenCalled();
  });

  it('stops at the first run that finds no slot and looks again shortly', async () => {
    queueOf(waitingTask('t1'), waitingTask('t2'), waitingTask('t3'));
    mocks.runOrQueueTask
      .mockResolvedValueOnce({ operationId: 'op' })
      .mockResolvedValueOnce({ queued: true });

    await expect(drainTaskRunQueue(owner)).resolves.toEqual({
      dropped: 0,
      started: 1,
      waiting: true,
    });
    expect(mocks.runOrQueueTask).toHaveBeenCalledTimes(2);
    expect(mocks.dropQueuedRun).not.toHaveBeenCalled();
    expect(mocks.scheduleRunQueueDrain).toHaveBeenCalledWith({
      delay: 30,
      userId: 'creator',
      workspaceId: undefined,
    });
  });

  it('hands a longer queue on right away', async () => {
    queueOf(...Array.from({ length: 10 }, (_, index) => waitingTask(`t${index}`)));

    await drainTaskRunQueue(owner);

    expect(mocks.scheduleRunQueueDrain).toHaveBeenCalledWith(expect.objectContaining({ delay: 0 }));
  });

  it.each([
    ['paused', { status: 'paused' }],
    ['archived', { archivedAt: new Date() }],
  ])('withdraws the run of a task %s since', async (_, change) => {
    queueOf(waitingTask('t1', change));

    await expect(drainTaskRunQueue(owner)).resolves.toMatchObject({ dropped: 1, started: 0 });
    expect(mocks.runOrQueueTask).not.toHaveBeenCalled();
    expect(mocks.dropQueuedRun).toHaveBeenCalledWith({}, owner, 't1', 'run-t1');
  });

  it("puts a waiting tick through the tick's own checks again", async () => {
    vi.mocked(runScheduleTick).mockResolvedValue({ ran: true, taskIdentifier: 'T1' });
    vi.mocked(runHeartbeatTick).mockResolvedValue({ ran: false, reason: 'human-waiting' });
    queueOf(
      waitingTask('t1', { run: { trigger: 'schedule' } }),
      waitingTask('t2', {
        context: { scheduler: { tickToken: 'tick-1' } },
        run: { trigger: 'heartbeat' },
      }),
    );

    await expect(drainTaskRunQueue(owner)).resolves.toMatchObject({ dropped: 1, started: 1 });
    expect(runScheduleTick).toHaveBeenCalledWith('t1', 'creator');
    expect(runHeartbeatTick).toHaveBeenCalledWith('t2', 'creator', 'tick-1');
    expect(mocks.runOrQueueTask).not.toHaveBeenCalled();
  });

  it('shows a start that failed on the task and goes on with the next', async () => {
    queueOf(waitingTask('t1'), waitingTask('t2'));
    mocks.runOrQueueTask.mockRejectedValueOnce(new Error('budget is used up'));

    await expect(drainTaskRunQueue(owner)).resolves.toMatchObject({ dropped: 1, started: 1 });
    expect(mocks.updateStatusIfCurrent).toHaveBeenCalledWith('t1', 'backlog', 'paused', {
      error: 'budget is used up',
    });
  });

  it('does not start again what another drain started since this one listed it', async () => {
    queueOf(waitingTask('t1'));
    vi.mocked(TaskModel.findQueuedRun).mockResolvedValue(undefined);

    await expect(drainTaskRunQueue(owner)).resolves.toMatchObject({ dropped: 0, started: 0 });
    expect(mocks.runOrQueueTask).not.toHaveBeenCalled();
  });

  it.each([
    ['claimed already', { startedAt: new Date(), status: 'running' }, 0],
    ['claimed at the same moment', {}, 1],
  ])('leaves the waiting run on a task %s, which marks it as starting', async (_, now, calls) => {
    queueOf(waitingTask('t1', now), waitingTask('t2', now));
    mocks.runOrQueueTask.mockRejectedValue(new TRPCError({ code: 'CONFLICT' }));

    await expect(drainTaskRunQueue(owner)).resolves.toMatchObject({ dropped: 0, waiting: true });
    expect(mocks.runOrQueueTask).toHaveBeenCalledTimes(calls * 2);
    expect(mocks.updateStatusIfCurrent).not.toHaveBeenCalled();
    expect(mocks.dropQueuedRun).not.toHaveBeenCalled();
    expect(mocks.scheduleRunQueueDrain).toHaveBeenCalledWith(
      expect.objectContaining({ delay: 30 }),
    );
  });

  it('withdraws the run of a task whose starter was lost', async () => {
    const startedAt = new Date(Date.now() - 10 * 60_000);
    queueOf(waitingTask('t1', { startedAt, status: 'running' }));

    await expect(drainTaskRunQueue(owner)).resolves.toMatchObject({ dropped: 1, waiting: false });
    expect(mocks.dropQueuedRun).toHaveBeenCalled();
  });

  it('keeps a heartbeat going when its waiting run fails to start', async () => {
    queueOf(
      waitingTask('t1', {
        automationMode: 'heartbeat',
        context: { scheduler: { tickToken: 'tick-1' } },
        heartbeatInterval: 600,
        run: { status: 'scheduled', trigger: 'heartbeat' },
        status: 'scheduled',
      }),
    );
    vi.mocked(runHeartbeatTick).mockRejectedValue(new Error('no model'));

    await drainTaskRunQueue(owner);

    expect(mocks.scheduleNextTopic).toHaveBeenCalledWith({
      delay: 600,
      taskId: 't1',
      tickToken: 'tick-1',
      userId: 'creator',
    });
    expect(mocks.updateStatusIfCurrent).not.toHaveBeenCalled();
  });
});
