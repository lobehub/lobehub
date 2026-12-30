// Fixture: a QStash step worker. Nothing here answers an HTTP request; a thrown
// Error is recorded on the operation and retried, so bare Errors are fine.
import { type LobeChatDatabase } from '@lobechat/database';

import { TaskModel } from '@/database/models/task';

/**
 * Runs one scheduled task step. Invoked only by the `task/schedule-execute`
 * workflow worker; failures are recorded on the task row by the worker.
 */
export const runScheduledTaskStep = async (
  db: LobeChatDatabase,
  taskId: string,
  userId: string,
) => {
  const taskModel = new TaskModel(db, userId);
  const task = await taskModel.findById(taskId);
  if (!task) throw new Error(`Scheduled task ${taskId} not found`);

  if (task.status !== 'scheduled') {
    throw new Error(`Scheduled task ${taskId} is ${task.status}, not scheduled`);
  }

  await taskModel.update(taskId, { status: 'running' });
  return task;
};
