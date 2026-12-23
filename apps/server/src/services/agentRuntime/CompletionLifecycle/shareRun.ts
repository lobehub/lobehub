import { RequestTrigger } from '@lobechat/types';

import { recordShareRunResult } from '@/server/services/aiAgent/shareGate/runMetrics';

import { isSuccessLikeCompletionReason } from '../completionReason';
import type { buildLifecycleEvent } from './lifecycleEvent';
import type { CompletionTransition } from './persistence';
import { isAgentShareRun } from './signals';

/**
 * Count a shared Agent run's terminal result, once: only the write that moved the row out of an
 * in-flight status counts, so a replayed completion (a retried hook delivery, a repeated device
 * finish) does not count the run again. The row's `trigger` identifies a share run on synthetic
 * terminals (a device dispatch failure, an abandonment) whose state carries no share visitor.
 *
 * Only the visitor's own top-level run counts: a sub-agent or group member it spawns is part of
 * that run, and counting it too would inflate both the total and the failure rate. A capped run
 * (`max_steps` and the like) that stopped without a reply is a failure the visitor saw, typed
 * by its cap.
 */
export const recordShareRunCompletion = (
  state: any,
  reason: string,
  event: {
    attachments?: unknown[];
    errorAttribution?: string;
    errorType?: string;
    lastAssistantContent?: string;
  },
  runOrigin: ReturnType<typeof buildLifecycleEvent>['origin'],
  transition: CompletionTransition | undefined,
) => {
  if (!transition) return;
  if (!isAgentShareRun(state) && transition.trigger !== RequestTrigger.AgentShare) return;
  if (
    transition.parentOperationId ||
    runOrigin.lineage?.parentOperationId ||
    runOrigin.lineage?.isSubAgent === true ||
    runOrigin.lineage?.orchestrationRole === 'member'
  )
    return;
  if (reason === 'done' || reason === 'interrupted') {
    recordShareRunResult({ outcome: reason === 'done' ? 'success' : 'interrupted', stage: 'run' });
    return;
  }
  if (isSuccessLikeCompletionReason(reason)) {
    const replied = !!event.lastAssistantContent?.trim() || !!event.attachments?.length;
    recordShareRunResult(
      replied
        ? { outcome: 'success', stage: 'run' }
        : { errorType: reason, outcome: 'error', stage: 'run' },
    );
    return;
  }
  if (reason === 'error')
    recordShareRunResult({
      attribution: event.errorAttribution,
      errorType: event.errorType,
      outcome: 'error',
      stage: 'run',
    });
};
