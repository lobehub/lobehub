import type { Client } from '@upstash/qstash';
import debug from 'debug';

import type {
  ScheduleNextTopicParams,
  ScheduleRunQueueDrainParams,
  TaskSchedulerImpl,
} from './type';

const log = debug('task-scheduler:qstash');

const HEARTBEAT_TICK_PATH = '/api/workflows/task/heartbeat-tick';
const RUN_QUEUE_DRAIN_PATH = '/api/workflows/task/run-queue-drain';

export interface QStashTaskSchedulerConfig {
  /** Absolute base URL (e.g. `process.env.APP_URL`). Used to build the tick callback URL. */
  baseUrl: string;
  qstashClient: Client;
}

/**
 * QStash-backed task scheduler.
 *
 * Each `scheduleNextTopic` call publishes a one-shot delayed message; QStash will
 * POST `{ taskId, userId, tickToken }` to `/api/workflows/task/heartbeat-tick` after `delay`
 * seconds. The handler is responsible for re-checking task state (DB is the
 * authority — a tick may arrive after the user paused or canceled the task).
 */
export class QStashTaskScheduler implements TaskSchedulerImpl {
  private baseUrl: string;
  private qstashClient: Client;

  constructor(config: QStashTaskSchedulerConfig) {
    this.qstashClient = config.qstashClient;
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
  }

  async scheduleNextTopic(params: ScheduleNextTopicParams): Promise<string> {
    const { taskId, userId, delay = 0, tickToken } = params;
    const url = `${this.baseUrl}${HEARTBEAT_TICK_PATH}`;

    log('Publishing tick: task=%s delay=%ds url=%s', taskId, delay, url);

    const response = await this.qstashClient.publishJSON({
      body: { taskId, tickToken, userId },
      delay,
      url,
    });

    const messageId = 'messageId' in response ? response.messageId : '';
    log('Published tick messageId=%s', messageId);
    return messageId;
  }

  async scheduleRunQueueDrain({
    delay,
    userId,
    workspaceId,
  }: ScheduleRunQueueDrainParams): Promise<void> {
    await this.qstashClient.publishJSON({
      body: { userId, workspaceId },
      delay,
      url: `${this.baseUrl}${RUN_QUEUE_DRAIN_PATH}`,
      // Every run that starts waiting asks for a drain; one per interval is enough.
      ...(delay > 0 && {
        deduplicationId: `task-run-queue-${workspaceId ?? userId}-${Math.floor(Date.now() / 1000 / delay)}`,
      }),
    });
  }

  async cancelScheduled(messageId: string): Promise<void> {
    if (!messageId) return;
    try {
      await this.qstashClient.messages.delete(messageId);
      log('Canceled tick messageId=%s', messageId);
    } catch (error) {
      // Already delivered / not found — silent. The handler does idempotency
      // checks against DB state, so a stale tick will be ignored anyway.
      log('cancelScheduled noop (likely already delivered): %s, %O', messageId, error);
    }
  }
}
