import { type WorkflowContext } from '@upstash/workflow';
import { z } from 'zod';

import { getServerDB } from '@/database/server';
import { AutoPersonaService } from '@/server/services/memory/userMemory/auto/persona';
import { runStep } from '@/server/workflows/step';

import { checkGuard, ensureWorkflowStarted } from './runGuard';

const WORKFLOW_PATH = 'api/workflows/memory-user-memory/auto/update-persona';
const STEP = 'memory:auto:update-persona';

const payloadSchema = z.object({
  force: z.boolean().optional(),
  userId: z.string().min(1),
});

/** Brings one user's persona up to date with what was remembered since it was last written. */
export const autoUpdatePersonaHandler = async (context: WorkflowContext) => {
  await ensureWorkflowStarted(context, WORKFLOW_PATH);

  // NOTICE: a guard match returns, never throws: a throw makes Upstash enqueue the run again.
  const guard = await checkGuard(context, WORKFLOW_PATH, { response: { status: 'skipped' } });
  if (!guard.result) return guard.response;

  const payload = await runStep(context, `${STEP}:parse-payload`, () => {
    const result = payloadSchema.safeParse(context.requestPayload ?? {});
    return result.success ? result.data : null;
  });
  if (!payload) return { error: 'userId is required', status: 'failed' };

  return runStep(context, `${STEP}:update`, async () =>
    new AutoPersonaService(await getServerDB(), payload.userId).update({ force: payload.force }),
  );
};

// The trigger's per-user key only bounds the first delivery. This one bounds how many personas
// are written at the same time across all users.
export const autoUpdatePersonaWorkflowOptions = {
  flowControl: { key: 'memory-user-memory.auto.update-persona', parallelism: 5 },
};
