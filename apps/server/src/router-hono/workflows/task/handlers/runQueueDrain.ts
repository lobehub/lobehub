import type { Context } from 'hono';

import { drainTaskRunQueue } from '@/server/services/taskRunner/runQueueDrain';

export interface RunQueueDrainPayload {
  userId: string;
  workspaceId?: string;
}

/** Starts the task runs of one concurrent-run cap that wait for a slot. */
export async function runQueueDrain(c: Context) {
  try {
    const { userId, workspaceId } = (await c.req.json()) as RunQueueDrainPayload;
    if (!userId) return c.json({ error: 'Missing required field: userId' }, 400);

    return c.json({ success: true, ...(await drainTaskRunQueue({ userId, workspaceId })) });
  } catch (error) {
    console.error('[task/run-queue-drain] Error:', error);
    return c.json({ error: error instanceof Error ? error.message : 'Internal error' }, 500);
  }
}
