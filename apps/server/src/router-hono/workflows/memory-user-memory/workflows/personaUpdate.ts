import { type WorkflowContext } from '@upstash/workflow';
import { z } from 'zod';

import { getServerDB } from '@/database/server';
import {
  describeError,
  isModelAccessRefusal,
} from '@/server/services/memory/userMemory/extract/errors';
import {
  buildUserPersonaJobInput,
  evaluateAutoPersonaEligibility,
  UserPersonaService,
} from '@/server/services/memory/userMemory/persona/service';
import { runStep } from '@/server/workflows/step';

import { checkGuard, ensureWorkflowStarted } from './runGuard';
import { isHourlyMemoryExtractionCancelled } from './utils';

const WORKFLOW_PATH = 'api/workflows/memory-user-memory/pipelines/persona/update-writing';

const workflowPayloadSchema = z.object({
  /** Set by the weekly auto-dispatch: uses the platform-paid locked writer model + weekly gating. */
  automatic: z.boolean().optional(),
  /** Bypasses the 7-day cadence and new-memory gates on an automatic run (still skips empty accounts). */
  force: z.boolean().optional(),
  hourlyTaskId: z.string().uuid().optional(),
  userIds: z.array(z.string()).optional(),
});

export const personaUpdateHandler = async (context: WorkflowContext) => {
  await ensureWorkflowStarted(context, WORKFLOW_PATH);

  // NOTICE: Return (never throw) on a guard match — a throw before the first step makes Upstash
  // re-enqueue the run, turning a "disable" guard into an infinite retry storm.
  const entryGuard = await checkGuard(context, WORKFLOW_PATH, {
    response: { processedUsers: 0 },
  });
  if (!entryGuard.result) return entryGuard.response;

  const parsePayloadStepName = 'memory:pipelines:persona:update-writing:parse-payload';
  const parsePayloadGuard = await checkGuard(context, WORKFLOW_PATH, {
    response: { processedUsers: 0 },
    stepName: parsePayloadStepName,
  });
  if (!parsePayloadGuard.result) return parsePayloadGuard.response;

  const payload = await runStep(context, parsePayloadStepName, () =>
    workflowPayloadSchema.parse(context.requestPayload || {}),
  );
  const db = await getServerDB();

  const userIds = Array.from(new Set(payload.userIds || [])).filter(Boolean);
  if (userIds.length === 0) {
    throw new Error('No user IDs provided for persona update.');
  }

  const service = new UserPersonaService(db);
  let processedUsers = 0;
  let skippedUsers = 0;

  for (const userId of userIds) {
    const hourlyCancellationStepName = `memory:pipelines:persona:update-writing:users:${userId}:cancel-check:hourly`;
    const hourlyCancellationGuard = await checkGuard(context, WORKFLOW_PATH, {
      response: { processedUsers: 0 },
      stepName: hourlyCancellationStepName,
    });
    if (!hourlyCancellationGuard.result) return hourlyCancellationGuard.response;

    const hourlyCancelled = await runStep(context, hourlyCancellationStepName, () =>
      isHourlyMemoryExtractionCancelled(payload.hourlyTaskId),
    );
    if (hourlyCancelled) continue;

    const stepName = `memory:pipelines:persona:update-writing:users:${userId}`;
    const guard = await checkGuard(context, WORKFLOW_PATH, {
      response: { processedUsers: 0 },
      stepName,
    });
    if (!guard.result) return guard.response;

    const stepResult = await runStep(context, stepName, async () => {
      let preserveUserEdits = false;
      if (payload.automatic) {
        const eligibility = await evaluateAutoPersonaEligibility(db, userId, {
          force: payload.force,
        });
        if (!eligibility.eligible) {
          return { reason: eligibility.reason, skipped: true as const, userId };
        }
        preserveUserEdits = eligibility.preserveUserEdits;
      }

      const jobInput = await buildUserPersonaJobInput(db, userId, { preserveUserEdits });
      try {
        const result = await service.composeWriting({
          ...jobInput,
          automatic: payload.automatic,
          operationId: context.workflowRunId,
          userId,
        });
        return {
          ...(result.backingDocumentId ? { backingDocumentId: result.backingDocumentId } : {}),
          diffId: result.diff?.id,
          documentId: result.document.id,
          ...(result.historyId ? { historyId: result.historyId } : {}),
          userId,
          version: result.document.version,
        };
      } catch (error) {
        // NOTICE: The persona writer model comes from the user's own setting
        // (`systemAgent.userMemoryPersonaWriter`) or the server default, and LobeHub refuses it
        // when the user's plan cannot use it (e.g. a Free user on a Pro-tier model). That refusal
        // is deterministic: throwing would answer 500 and make QStash retry the step for nothing,
        // and fail every other user in this batch with it. Record the user as skipped instead.
        // Anything else (timeouts, upstream 5xx) is rethrown and stays retryable.
        if (!isModelAccessRefusal(error)) throw error;

        const reason = describeError(error);
        console.warn(`[memory-user-memory:persona] skipped user ${userId}: ${reason}`);
        return { reason, skipped: true as const, userId };
      }
    });
    if ('skipped' in stepResult) {
      skippedUsers += 1;
      continue;
    }
    processedUsers += 1;
  }

  return {
    message: 'User persona processed via workflow.',
    processedUsers,
    ...(skippedUsers > 0 ? { skippedUsers } : {}),
  };
};

// NOTICE: Serve-side flow control governs this workflow's own step-continuation messages so they
// carry a flow-control key instead of falling into the shared "$" (unbound) bucket, which floods
// when steps retry. `triggerPersonaUpdate` sets a per-user key for the *initial* delivery; this
// static global key bounds concurrent step execution across users. Parallelism is a conservative
// global cap.
export const personaUpdateWorkflowOptions = {
  flowControl: {
    key: 'memory-user-memory.pipelines.persona.update-write',
    parallelism: 4,
  },
};
