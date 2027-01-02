// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { registerTaskChangeListener } from '../../utils/taskChanges';
import { TaskModel } from './index';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'task-announce-user';
const model = new TaskModel(serverDB, userId);

let announced: string[] = [];

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  announced = [];
  registerTaskChangeListener((change) => announced.push(change.taskId));
});

afterEach(async () => {
  registerTaskChangeListener(undefined);
  await serverDB.delete(users);
});

describe('TaskModel status change announcements', () => {
  it('announces every status write, so views showing the task can re-read', async () => {
    const task = await model.create({ instruction: 'announce' });
    announced = [];

    await model.updateStatus(task.id, 'running');
    expect(announced).toEqual([task.id]);

    announced = [];
    await model.updateStatusIfCurrent(task.id, 'running', 'paused');
    expect(announced).toEqual([task.id]);

    announced = [];
    await model.update(task.id, { status: 'scheduled' });
    expect(announced).toEqual([task.id]);

    announced = [];
    await model.updateStatusForIds([task.id], 'running');
    expect(announced).toEqual([task.id]);

    announced = [];
    await model.batchUpdateStatus([task.id], 'canceled');
    expect(announced).toEqual([task.id]);
  });

  it('announces deferred completion and cancellation writes', async () => {
    const completing = await model.create({ instruction: 'deferred completion' });
    await model.updateStatus(completing.id, 'running');
    await model.update(completing.id, {
      context: { completion: { requestedByOperationId: 'op-complete' } },
    });
    announced = [];

    await model.completeIfCompletionRequested(completing.id, 'op-complete');
    expect(announced).toEqual([completing.id]);

    const canceling = await model.create({ instruction: 'deferred cancellation' });
    await model.updateStatus(canceling.id, 'running');
    await model.update(canceling.id, {
      context: { cancellation: { requestedByOperationId: 'op-cancel' } },
    });
    announced = [];

    await model.cancelIfCancellationRequested(canceling.id, 'op-cancel');
    expect(announced).toEqual([canceling.id]);
  });

  it('announces nothing for a write that did not change status', async () => {
    const task = await model.create({ instruction: 'unchanged' });
    announced = [];

    await model.update(task.id, { priority: 2 });
    await model.updateStatusIfCurrent(task.id, 'completed', 'paused');
    await model.completeIfCompletionRequested(task.id, 'no-request');

    expect(announced).toEqual([]);
  });

  it('keeps writing when the listener throws', async () => {
    registerTaskChangeListener(() => {
      throw new Error('gateway down');
    });
    const task = await model.create({ instruction: 'throws' });

    await expect(model.updateStatus(task.id, 'running')).resolves.toMatchObject({
      status: 'running',
    });
  });
});
