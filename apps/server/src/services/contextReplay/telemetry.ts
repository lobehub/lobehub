import type { ContextReplayHistoryReport } from '@lobechat/context-engine';
import { metrics } from '@lobechat/observability-otel/api';
import type { ContextReplaySnapshot } from '@lobechat/types';

/**
 * Where context history was lost. `build` drops it silently for the turn being built,
 * `compression` and `dispatch` abort, so only `build` is invisible without this log.
 */
export type ContextHistoryLossPath = 'build' | 'compression' | 'dispatch';

/** A topic with at least this much history that reaches the model with one message lost it. */
export const SUSPECTED_CONTEXT_LOSS_MIN_HISTORY = 5;
export const SUSPECTED_CONTEXT_LOSS_MAX_KEPT = 1;

const meter = metrics.getMeter('agent-context-replay');

const invalidatedCounter = meter.createCounter('agent_context_history_invalidated_total', {
  description:
    'Context history dropped or refused because a replay source was judged revoked, by path and reason.',
  unit: '{event}',
});

const suspectedLossCounter = meter.createCounter('agent_context_suspected_loss_total', {
  description:
    'Model calls whose topic had enough history but reached the model with almost none, without compression.',
  unit: '{event}',
});

/**
 * Logs never carry a source's id or name: only its kind, and whether the id was empty,
 * which is how a mount that resolves to nothing shows up (`file:(empty)`).
 */
export const describeContextSource = (source: string) => {
  const separator = source.indexOf(':');
  if (separator < 0) return `${source}:(empty)`;
  return `${source.slice(0, separator)}:${separator === source.length - 1 ? '(empty)' : ''}`;
};

export const countContextSources = (sources: Iterable<string>) => {
  const counts: Record<string, number> = {};
  for (const source of new Set(sources)) {
    const kind = describeContextSource(source);
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
};

export interface ContextReplayInvalidation {
  /** Ids of the invalidated snapshots, i.e. the messages whose context was cleared. */
  snapshotIds: string[];
  /** The revoked sources that invalidated at least one snapshot. */
  sources: string[];
}

/** What `redactRevokedSnapshots` cleared; undefined when nothing was invalidated. */
export const summarizeInvalidation = (
  redacted: Record<string, ContextReplaySnapshot>,
  original: Record<string, ContextReplaySnapshot>,
  revoked: string[],
): ContextReplayInvalidation | undefined => {
  const denied = new Set(revoked);
  const snapshotIds = Object.keys(redacted).filter((id) => redacted[id].invalidated);
  if (!snapshotIds.length) return;
  const sources = new Set(
    snapshotIds.flatMap((id) => original[id]?.sourceIds.filter((source) => denied.has(source))),
  );
  return { snapshotIds, sources: [...sources] };
};

export interface ContextTelemetryScope {
  operationId?: string;
  stepIndex?: number;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

interface ContextHistoryInvalidatedEvent extends ContextTelemetryScope {
  invalidation?: ContextReplayInvalidation;
  /** The invocation being built; its own snapshot is not a lost history message. */
  invocationId?: string;
  /** `aborted` when the turn failed instead of running with less history. */
  outcome: 'aborted' | 'reset';
  path: ContextHistoryLossPath;
  report?: ContextReplayHistoryReport;
  /** Sources revoked outside snapshot invalidation, e.g. right before dispatch. */
  revokedSources?: string[];
}

/** One line per decision that drops or refuses history. Alert on any occurrence. */
export const reportContextHistoryInvalidated = (event: ContextHistoryInvalidatedEvent) => {
  const { invalidation, invocationId, operationId, outcome, path, report, stepIndex } = event;
  const reasons = report?.reasons.length
    ? report.reasons
    : invalidation
      ? ['invalidated_snapshot']
      : ['revoked_source'];
  const invalidatedMessages =
    invalidation?.snapshotIds.filter((id) => id !== invocationId).length ?? 0;

  invalidatedCounter.add(1, { outcome, path, reason: reasons.join('+') });
  console.warn(
    '[%s][%d] context history invalidated: %s',
    operationId ?? '-',
    stepIndex ?? -1,
    JSON.stringify({
      event: 'context_history_invalidated',
      path,
      outcome,
      reasons,
      userId: event.userId,
      workspaceId: event.workspaceId ?? null,
      topicId: event.topicId ?? null,
      operationId: operationId ?? null,
      stepIndex: stepIndex ?? null,
      sources: countContextSources([
        ...(invalidation?.sources ?? []),
        ...(report?.revokedSources ?? []),
        ...(event.revokedSources ?? []),
      ]),
      invalidatedSnapshots: invalidation?.snapshotIds.length ?? 0,
      invalidatedMessages,
      ...(report && {
        historyBefore: report.historyBefore,
        historyAfter: report.historyAfter,
        droppedUserMessages: report.droppedUserMessages,
      }),
    }),
  );
};

export const isSuspectedContextLoss = (report: ContextReplayHistoryReport) =>
  report.historyBefore >= SUSPECTED_CONTEXT_LOSS_MIN_HISTORY &&
  report.historyAfter <= SUSPECTED_CONTEXT_LOSS_MAX_KEPT;

/**
 * Result-side net: catches history loss whatever caused it, including a sticky
 * `historyStartId` boundary that no revocation explains. Turns that read a compressed
 * group are skipped: compression shortens the history on purpose.
 */
export const reportSuspectedContextLoss = (
  scope: ContextTelemetryScope & { compressed: boolean; report: ContextReplayHistoryReport },
) => {
  const { compressed, operationId, report, stepIndex } = scope;
  if (compressed || !isSuspectedContextLoss(report)) return;
  suspectedLossCounter.add(1, { boundary: report.boundaryApplied, reset: report.reset });
  console.warn(
    '[%s][%d] suspected context loss: %s',
    operationId ?? '-',
    stepIndex ?? -1,
    JSON.stringify({
      event: 'suspected_context_loss',
      userId: scope.userId,
      workspaceId: scope.workspaceId ?? null,
      topicId: scope.topicId ?? null,
      operationId: operationId ?? null,
      stepIndex: stepIndex ?? null,
      historyBefore: report.historyBefore,
      historyAfter: report.historyAfter,
      droppedUserMessages: report.droppedUserMessages,
      boundaryApplied: report.boundaryApplied,
      reset: report.reset,
      reasons: report.reasons,
    }),
  );
};
