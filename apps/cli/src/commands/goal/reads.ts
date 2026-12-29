import { getTrpcClient } from '../../api/client';
import { hasOperationToken } from '../../api/workspace';
import { parseJwtPayload } from '../../auth/source';

export { hasOperationToken };

/**
 * The run whose Channel commands this process executes. A run token names its own; a person's own login (Lobot or
 * LobeHub desktop running the run's commands) names it with `LOBEHUB_OPERATION_ID`, which the
 * server checks belongs to that person and supports the requested command.
 */
export const channelRunOperationId = () =>
  hasOperationToken() ? undefined : process.env.LOBEHUB_OPERATION_ID?.trim() || undefined;

/** Whether to use run-scoped Channel procedures. The server determines which run kind this is. */
export const inChannelRun = () => hasOperationToken() || !!channelRunOperationId();

/**
 * Goal run-specific read endpoints require hetero:ingest. Keep the existing
 * operation routing for planning/task tokens (including legacy tokens), but a
 * caller-only delegated shell has no ingestion authority. Its ordinary user
 * reads remain subject to server-side caller:act and scoped access checks.
 * Decoding here selects a route, never authorizes it.
 */
export const usesOperationGoalReads = () => {
  if (!hasOperationToken()) return false;
  const capabilities = parseJwtPayload(process.env.LOBEHUB_JWT ?? '')?.capabilities;
  return !(
    Array.isArray(capabilities) &&
    capabilities.includes('caller:act') &&
    !capabilities.includes('hetero:ingest')
  );
};

/** The Goal reads lh goal show / state / events / metric list use. */
export const goalReads = async () => {
  const client = await getTrpcClient();
  return usesOperationGoalReads()
    ? {
        events: client.goal.eventsOperation,
        graph: client.goal.graphOperation,
        metricState: client.goal.metricStateOperation,
        planContext: client.goal.planContextOperation,
      }
    : {
        events: client.goal.events,
        graph: client.goal.graph,
        metricState: client.goal.metricState,
        planContext: client.goal.planContext,
      };
};

export type GoalReads = Awaited<ReturnType<typeof goalReads>>;
