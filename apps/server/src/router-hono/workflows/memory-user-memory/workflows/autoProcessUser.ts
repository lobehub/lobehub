import { type WorkflowContext } from '@upstash/workflow';
import { z } from 'zod';

import { getServerDB } from '@/database/server';
import { AutoMemoryService } from '@/server/services/memory/userMemory/auto/service';
import { runStep } from '@/server/workflows/step';

import { checkGuard, ensureWorkflowStarted } from './runGuard';

const WORKFLOW_PATH = 'api/workflows/memory-user-memory/auto/process-user';
const STEP = 'memory:auto:process-user';

const payloadSchema = z.object({ userId: z.string().min(1) });

/** Reads one user's finished conversations into memories, one step per conversation. */
export const autoProcessUserHandler = async (context: WorkflowContext) => {
  await ensureWorkflowStarted(context, WORKFLOW_PATH);
  const totals = { created: 0, failed: 0, topics: 0, updated: 0 };

  // NOTICE: a guard match returns, never throws: a throw makes Upstash enqueue the run again.
  const entryGuard = await checkGuard(context, WORKFLOW_PATH, { response: totals });
  if (!entryGuard.result) return entryGuard.response;

  const payload = await runStep(context, `${STEP}:parse-payload`, () => {
    const result = payloadSchema.safeParse(context.requestPayload ?? {});
    return result.success ? result.data : null;
  });
  if (!payload) return { ...totals, error: 'userId is required' };

  const db = await getServerDB();
  const { listedAt, topics } = await runStep(context, `${STEP}:list-topics`, async () => {
    const now = new Date();
    return {
      listedAt: now.toISOString(),
      topics: await new AutoMemoryService(db, payload.userId).listTopics(now),
    };
  });

  for (const topic of topics) {
    const stepName = `${STEP}:topic:${topic.id}`;
    const guard = await checkGuard(context, WORKFLOW_PATH, { response: totals, stepName });
    if (!guard.result) return guard.response;

    const result = await runStep(context, stepName, () =>
      new AutoMemoryService(db, payload.userId).processTopic(topic, new Date(listedAt)),
    );
    totals.topics += 1;
    if (result.status === 'failed') totals.failed += 1;
    if (result.status === 'completed') {
      totals.created += result.created;
      totals.updated += result.updated;
    }
  }

  return totals;
};

// The trigger's per-user key only bounds the first delivery. This one bounds how many
// conversations are read at the same time across all users.
export const autoProcessUserWorkflowOptions = {
  flowControl: { key: 'memory-user-memory.auto.process-user', parallelism: 10 },
};
