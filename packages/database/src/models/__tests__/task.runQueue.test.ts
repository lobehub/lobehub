// @vitest-environment node
import type { TaskQueuedRun } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { tasks, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { TaskModel } from '../task';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'task-queue-user';
const userId2 = 'task-queue-user-2';
const workspaceId = 'task-queue-ws';
const ownUsers = [userId, userId2];

const model = new TaskModel(serverDB, userId);

const queuedAtMinute = (minute: number, overrides: Partial<TaskQueuedRun> = {}): TaskQueuedRun => ({
  id: `run-${minute}`,
  queuedAt: new Date(Date.UTC(2026, 11, 25, 0, minute)).toISOString(),
  status: 'backlog',
  trigger: 'manual',
  userId,
  ...overrides,
});

const queue = async (owner: TaskModel, minute: number) => {
  const task = await owner.create({ instruction: `queued at ${minute}` });
  await owner.queueRun(task.id, { status: task.status }, queuedAtMinute(minute));
  return task.id;
};

const idsQueued = async (owner: { userId: string; workspaceId?: string }, limit = 10) =>
  (await TaskModel.listQueuedRuns(serverDB, owner, limit)).map((task) => task.id);

beforeEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, ownUsers));
  await serverDB.insert(users).values(ownUsers.map((id) => ({ id })));
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'WS', primaryOwnerId: userId, slug: workspaceId });
});

afterEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, ownUsers));
});

describe('task run queue', () => {
  it('lists the longest waiting run first and stops at the limit', async () => {
    const second = await queue(model, 2);
    const first = await queue(model, 1);
    const third = await queue(model, 3);

    expect(await idsQueued({ userId })).toEqual([first, second, third]);
    expect(await idsQueued({ userId }, 2)).toEqual([first, second]);
  });

  it('keeps the queue of a user and of a workspace apart', async () => {
    const personal = await queue(model, 1);
    await queue(new TaskModel(serverDB, userId2), 1);
    const mine = await queue(new TaskModel(serverDB, userId, workspaceId), 2);
    const colleague = await queue(new TaskModel(serverDB, userId2, workspaceId), 3);

    expect(await idsQueued({ userId })).toEqual([personal]);
    expect((await TaskModel.findQueuedRun(serverDB, { userId }, personal))?.id).toBe(personal);
    expect(await TaskModel.findQueuedRun(serverDB, { userId }, mine)).toBeUndefined();
    expect(await idsQueued({ userId, workspaceId })).toEqual([mine, colleague]);
  });

  it('leaves out a deleted task', async () => {
    const id = await queue(model, 1);
    await serverDB.update(tasks).set({ isDeleted: true }).where(eq(tasks.id, id));

    expect(await idsQueued({ userId })).toEqual([]);
  });

  it('queues only while the task is as the caller read it, and keeps its context', async () => {
    const task = await model.create({
      context: { scheduler: { tickToken: 'tick-1' } },
      instruction: 'x',
    });
    const { status } = task;

    expect(await model.queueRun(task.id, { status: 'running' }, queuedAtMinute(1))).toBeNull();
    expect((await model.findById(task.id))?.context).not.toHaveProperty('queuedRun');

    await model.queueRun(task.id, { status }, queuedAtMinute(1, { extraPrompt: 'go' }));
    expect(await model.queueRun(task.id, { status }, queuedAtMinute(2))).toBeNull();
    expect((await model.findById(task.id))?.context).toMatchObject({
      queuedRun: { extraPrompt: 'go', trigger: 'manual' },
      scheduler: { tickToken: 'tick-1' },
    });

    const replaced = { queuedRunId: 'run-1', status };
    expect(await model.queueRun(task.id, replaced, queuedAtMinute(2))).not.toBeNull();
  });

  it('starts a task only while the waiting run the caller read still waits', async () => {
    const id = await queue(model, 1);
    const claim = (runId: string | null) =>
      model.updateStatusIfCurrent(id, 'backlog', 'running', undefined, runId);

    expect(await claim(null)).toBeNull();
    expect(await claim('run-2')).toBeNull();
    expect((await claim('run-1'))?.status).toBe('running');

    const plain = await model.create({ instruction: 'nothing waits' });
    expect(
      await model.updateStatusIfCurrent(plain.id, 'backlog', 'running', undefined, null),
    ).not.toBeNull();
  });

  it('cancels the waiting run until its start has claimed the task', async () => {
    const id = await queue(model, 1);
    await model.updateStatusIfCurrent(id, 'backlog', 'running');
    expect(await model.cancelQueuedRun(id)).toBe(false);

    await model.updateStatusIfCurrent(id, 'running', 'backlog');
    expect(await model.cancelQueuedRun(id)).toBe(true);
    expect(await model.cancelQueuedRun(id)).toBe(false);
    expect(await idsQueued({ userId })).toEqual([]);
  });

  it('takes only the given run off the task', async () => {
    const id = await queue(model, 1);

    expect(await model.clearQueuedRun(id, 'run-9')).toBe(false);
    expect(await idsQueued({ userId })).toEqual([id]);

    expect(await model.clearQueuedRun(id, 'run-1')).toBe(true);
    expect(await model.clearQueuedRun(id)).toBe(false);
    expect(await TaskModel.findQueuedRun(serverDB, { userId }, id)).toBeUndefined();
  });

  it('drops a run whose requester no longer sees the task', async () => {
    const owner = { userId, workspaceId };
    const colleague = new TaskModel(serverDB, userId2, workspaceId);
    const id = await queue(colleague, 1);
    await serverDB
      .update(tasks)
      .set({ createdByUserId: userId, visibility: 'private' })
      .where(eq(tasks.id, id));
    expect(await colleague.clearQueuedRun(id, 'run-1')).toBe(false);

    await TaskModel.dropQueuedRun(serverDB, owner, id, 'run-9');
    expect(await idsQueued(owner)).toEqual([id]);
    await TaskModel.dropQueuedRun(serverDB, owner, id, 'run-1');
    expect(await idsQueued(owner)).toEqual([]);
  });

  it('does not copy a waiting run along with its task', async () => {
    const id = await queue(model, 1);
    await model.updateContext(id, { origin: { topicId: 'tpc-1' } });
    expect(await idsQueued({ userId })).toEqual([id]);

    const copy = await model.copyToWorkspace(id, workspaceId, userId);

    expect(copy).toBeDefined();
    expect(await idsQueued({ userId, workspaceId })).toEqual([]);
  });

  it("does not touch another user's task", async () => {
    const id = await queue(model, 1);

    expect(await new TaskModel(serverDB, userId2).clearQueuedRun(id)).toBe(false);
    expect(await idsQueued({ userId })).toEqual([id]);
  });
});
