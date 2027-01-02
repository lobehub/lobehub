/**
 * Told about a task whose status changed, with the write timestamp, so clients showing it
 * (favorites, task lists) can re-read once the write is visible. The database package cannot
 * reach the realtime layer, so the server registers one at startup; without it (scripts, tests)
 * nothing is announced.
 *
 * Writers call it inside their transaction, before it commits: the listener holds the notice
 * until the row reflects this timestamp.
 */
export interface TaskChange {
  taskId: string;
  updatedAt: number;
}

export type TaskChangeListener = (change: TaskChange) => void;

let taskChangeListener: TaskChangeListener | undefined;

export const registerTaskChangeListener = (listener: TaskChangeListener | undefined) => {
  taskChangeListener = listener;
};

/** Hand a changed task to the registered listener. Never throws: the write already happened. */
export const announceTaskChange = (taskId: string, updatedAt: Date) => {
  if (!taskChangeListener) return;
  try {
    taskChangeListener({ taskId, updatedAt: updatedAt.getTime() });
  } catch (error) {
    console.error('[TaskChanges] failed to announce a task change:', error);
  }
};
