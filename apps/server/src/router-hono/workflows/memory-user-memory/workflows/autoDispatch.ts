import { type WorkflowContext } from '@upstash/workflow';
import { chunk } from 'es-toolkit/compat';
import { z } from 'zod';

import { listAutoMemoryUserIds } from '@/business/server/autoMemory';
import { filterMemoryEnabledUserIds } from '@/database/models/userMemory/autoMemory';
import { getServerDB } from '@/database/server';
import { appEnv } from '@/envs/app';
import { parseMemoryExtractionConfig } from '@/server/globalConfig/parseMemoryExtractionConfig';
import { MemoryExtractionWorkflowService } from '@/server/services/memory/userMemory/extract';
import { runStep } from '@/server/workflows/step';

import { checkGuard, ensureWorkflowStarted } from './runGuard';

const WORKFLOW_PATH = 'api/workflows/memory-user-memory/auto/dispatch';
const STEP = 'memory:auto:dispatch';
const USER_PAGE_SIZE = 200;
const TRIGGER_BATCH_SIZE = 20;

const payloadSchema = z.object({
  /**
   * `extract` (hourly) reads finished conversations into memories; `consolidate` (nightly) files
   * what was extracted into matters. Each has its own schedule on this one entry.
   */
  task: z.enum(['extract', 'consolidate']),
  /** Limits the run to these users; they still have to be entitled. */
  userIds: z.array(z.string()).optional(),
});

/** Starts one automatic memory run for every entitled user. */
export const autoDispatchHandler = async (context: WorkflowContext) => {
  await ensureWorkflowStarted(context, WORKFLOW_PATH);

  // NOTICE: a guard match returns, never throws: a throw makes Upstash enqueue the run again.
  const entryGuard = await checkGuard(context, WORKFLOW_PATH, { response: { users: 0 } });
  if (!entryGuard.result) return entryGuard.response;

  const parsed = await runStep(context, `${STEP}:parse-payload`, () => {
    const result = payloadSchema.safeParse(context.requestPayload ?? {});
    return result.success ? result.data : null;
  });
  if (!parsed) return { error: 'task must be extract or consolidate', users: 0 };

  const { upstashWorkflowExtraHeaders: extraHeaders, webhook } = parseMemoryExtractionConfig();
  const baseUrl = webhook.baseUrl || appEnv.INTERNAL_APP_URL || appEnv.APP_URL;
  const only = parsed.userIds ? new Set(parsed.userIds) : undefined;

  let users = 0;
  let afterUserId: string | undefined;
  for (let page = 0; ; page += 1) {
    const cursor = afterUserId;
    const batch = await runStep(context, `${STEP}:list-users:${page}`, async () => {
      const entitled = await listAutoMemoryUserIds({ afterUserId: cursor, limit: USER_PAGE_SIZE });
      const wanted = only ? entitled.filter((id) => only.has(id)) : entitled;
      return {
        // The page is full before filtering, so the filters cannot end the listing early.
        next: entitled.length === USER_PAGE_SIZE ? entitled.at(-1) : undefined,
        userIds: await filterMemoryEnabledUserIds(await getServerDB(), wanted),
      };
    });

    for (const [index, userIds] of chunk(batch.userIds, TRIGGER_BATCH_SIZE).entries()) {
      const stepName = `${STEP}:trigger:${page}:${index}`;
      const guard = await checkGuard(context, WORKFLOW_PATH, { response: { users }, stepName });
      if (!guard.result) return guard.response;

      await runStep(context, stepName, async () => {
        for (const userId of userIds) {
          await (parsed.task === 'extract'
            ? MemoryExtractionWorkflowService.triggerAutoUser(userId, baseUrl, { extraHeaders })
            : MemoryExtractionWorkflowService.triggerConsolidation(userId, baseUrl, {
                automatic: true,
                extraHeaders,
              }));
        }
        return userIds.length;
      });
      users += userIds.length;
    }

    if (!batch.next) break;
    afterUserId = batch.next;
  }

  return { task: parsed.task, users };
};

export const autoDispatchWorkflowOptions = {
  flowControl: { key: 'memory-user-memory.auto.dispatch', parallelism: 1 },
};
