import { getTrpcClient } from '../../api/client';
import { hasOperationToken } from '../../api/workspace';

export { hasOperationToken };

/**
 * The Channel run this process acts for. A run token names its own; a person's own login (Lobot or
 * LobeHub desktop running the run's commands) names it with `LOBEHUB_OPERATION_ID`, which the
 * Channel procedures check is that person's running Channel run.
 */
export const channelRunOperationId = () =>
  hasOperationToken() ? undefined : process.env.LOBEHUB_OPERATION_ID?.trim() || undefined;

/** Whether this process runs inside a Channel run: with its run token, or a login naming the run. */
export const inChannelRun = () => hasOperationToken() || !!channelRunOperationId();

/**
 * The Goal reads `lh goal show` / `state` / `events` / `metric list` use,
 * picked by credential.
 *
 * A device or gateway planning run holds a `hetero-operation` JWT, and the
 * server's ordinary authed routes refuse that by design — so the same reads have
 * an operation-authenticated twin. Runs holding one are exactly the runs whose
 * refusal these commands exist to explain, so they must not be the ones that
 * cannot read.
 */
export const goalReads = async () => {
  const client = await getTrpcClient();
  return hasOperationToken()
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
