export interface ScheduleNextTopicParams {
  delay?: number; // delay in seconds, default 0
  taskId: string;
  tickToken?: string;
  userId: string;
}

export interface ScheduleRunQueueDrainParams {
  /** Seconds until the drain. With one, drains of the same queue due together are merged. */
  delay: number;
  userId: string;
  workspaceId?: string;
}

export interface TaskSchedulerImpl {
  cancelScheduled: (scheduleId: string) => Promise<void>;

  scheduleNextTopic: (params: ScheduleNextTopicParams) => Promise<string>;

  /** Starts the task runs waiting for a concurrent-run slot, once `delay` has passed. */
  scheduleRunQueueDrain: (params: ScheduleRunQueueDrainParams) => Promise<void>;
}
