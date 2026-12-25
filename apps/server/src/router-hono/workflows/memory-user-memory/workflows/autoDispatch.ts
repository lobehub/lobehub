import { type WorkflowContext } from '@upstash/workflow';
import { chunk } from 'es-toolkit/compat';
import { z } from 'zod';

import { listAutoMemoryUserIds } from '@/business/server/autoMemory';
import { filterMemoryEnabledUserIds } from '@/database/models/userMemory/autoMemory';
import { getServerDB } from '@/database/server';
import { appEnv } from '@/envs/app';
import { parseMemoryExtractionConfig } from '@/server/globalConfig/parseMemoryExtractionConfig';
import { filterPersonaDue } from '@/server/services/memory/userMemory/auto/persona';
import { MemoryExtractionWorkflowService } from '@/server/services/memory/userMemory/extract';
import { runStep } from '@/server/workflows/step';

import { checkGuard, ensureWorkflowStarted } from './runGuard';

const WORKFLOW_PATH = 'api/workflows/memory-user-memory/auto/dispatch';
const STEP = 'memory:auto:dispatch';
const USER_PAGE_SIZE = 200;
const TRIGGER_BATCH_SIZE = 20;

const payloadSchema = z.object({
  /** With `userIds` and task `persona`: update these personas even when they are not due. */
  force: z.boolean().optional(),
  /**
   * `extract` (hourly) reads finished conversations into memories; `consolidate` (nightly) files
   * what was extracted into matters; `persona` (nightly, after consolidation) updates the personas
   * that are due, which is about once a week per user. Each has its own schedule on this one entry.
   */
  task: z.enum(['extract', 'consolidate', 'persona']),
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
  if (!parsed) return { error: 'task must be extract, consolidate or persona', users: 0 };

  const { upstashWorkflowExtraHeaders: extraHeaders, webhook } = parseMemoryExtractionConfig();
  const baseUrl = webhook.baseUrl || appEnv.INTERNAL_APP_URL || appEnv.APP_URL;
  const only = parsed.userIds ? new Set(parsed.userIds) : undefined;

  // Only for users named in the payload: a schedule must never rewrite every persona at once.
  const force = !!only && !!parsed.force;

  const trigger = (userId: string) => {
    switch (parsed.task) {
      case 'extract': {
        return MemoryExtractionWorkflowService.triggerAutoUser(userId, baseUrl, { extraHeaders });
      }
      case 'consolidate': {
        return MemoryExtractionWorkflowService.triggerConsolidation(userId, baseUrl, {
          automatic: true,
          extraHeaders,
        });
      }
      case 'persona': {
        return MemoryExtractionWorkflowService.triggerAutoPersona(userId, baseUrl, {
          extraHeaders,
          force,
        });
      }
    }
  };

  let users = 0;
  let afterUserId: string | undefined;
  for (let page = 0; ; page += 1) {
    const cursor = afterUserId;
    const batch = await runStep(context, `${STEP}:list-users:${page}`, async () => {
      const entitled = await listAutoMemoryUserIds({ afterUserId: cursor, limit: USER_PAGE_SIZE });
      const wanted = only ? entitled.filter((id) => only.has(id)) : entitled;
      const db = await getServerDB();
      const enabled = await filterMemoryEnabledUserIds(db, wanted);
      return {
        // The page is full before filtering, so the filters cannot end the listing early.
        next: entitled.length === USER_PAGE_SIZE ? entitled.at(-1) : undefined,
        userIds:
          parsed.task === 'persona' && !force ? await filterPersonaDue(db, enabled) : enabled,
      };
    });

    for (const [index, userIds] of chunk(batch.userIds, TRIGGER_BATCH_SIZE).entries()) {
      const stepName = `${STEP}:trigger:${page}:${index}`;
      const guard = await checkGuard(context, WORKFLOW_PATH, { response: { users }, stepName });
      if (!guard.result) return guard.response;

      await runStep(context, stepName, async () => {
        for (const userId of userIds) await trigger(userId);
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
