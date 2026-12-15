// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { TaskModel } from '../task';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'task-cancellation-request-user';
const otherUserId = 'task-cancellation-request-user-2';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

/** A running task whose cancellation waits for `op-self` to end. */
const createPendingTask = async (model: TaskModel) => {
  const task = await model.create({ instruction: 'Close it' });
  await model.updateStatus(task.id, 'running');
  await model.updateContext(task.id, {
    cancellation: { requestedByOperationId: 'op-self' },
    scheduler: { tickMessageId: 'msg-1' },
  });
  return task;
};

describe('TaskModel.cancelIfCancellationRequested', () => {
  it('cancels the task and consumes the request in one write', async () => {
    const model = new TaskModel(serverDB, userId);
    const task = await createPendingTask(model);

    const canceled = await model.cancelIfCancellationRequested(task.id, 'op-self');

    expect(canceled?.status).toBe('canceled');
    // The consumed request is removed, not nulled, so the context keeps its typed shape.
    expect(canceled?.context).not.toHaveProperty('cancellation');
    // Other context namespaces survive.
    expect((canceled?.context as any)?.scheduler).toEqual({ tickMessageId: 'msg-1' });
  });

  it('ignores a request held by another run', async () => {
    const model = new TaskModel(serverDB, userId);
    const task = await createPendingTask(model);

    expect(await model.cancelIfCancellationRequested(task.id, 'op-other')).toBeNull();
    expect((await model.findById(task.id))?.status).toBe('running');
  });

  it('leaves a task that already left running alone', async () => {
    const model = new TaskModel(serverDB, userId);
    const task = await createPendingTask(model);
    await model.updateStatus(task.id, 'paused');

    expect(await model.cancelIfCancellationRequested(task.id, 'op-self')).toBeNull();
    expect((await model.findById(task.id))?.status).toBe('paused');
  });

  it("does not cancel another user's task", async () => {
    const task = await createPendingTask(new TaskModel(serverDB, otherUserId));

    expect(
      await new TaskModel(serverDB, userId).cancelIfCancellationRequested(task.id, 'op-self'),
    ).toBeNull();
  });
});
