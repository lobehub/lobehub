import { isProcessAlive } from '../../daemon/manager';
import { listTasks } from '../../daemon/taskRegistry';
import { WorkQueue } from '../../daemon/workQueue';
import { getUndeliveredTaskCount } from '../../tools/heteroTask';
import { getActiveShellCount } from '../../tools/shell';

interface TunnelConnection {
  readonly activeTunnelCount: number;
}

/** The work queue of one `lh connect` process, shared by every gateway connection it owns. */
export const createWork = ({
  client,
  shares,
  terminals,
}: {
  client: TunnelConnection;
  /** The workspace shares connected right now, next to the main connection. */
  shares: () => Iterable<{ client: TunnelConnection }>;
  terminals: { readonly liveCount: number };
}) =>
  new WorkQueue({
    'agent run': () =>
      listTasks().filter((task) => isProcessAlive(task.pid)).length + getUndeliveredTaskCount(),
    'shell': () => getActiveShellCount(),
    'terminal': () => terminals.liveCount,
    'tunnel': () =>
      [...shares()].reduce(
        (total, share) => total + share.client.activeTunnelCount,
        client.activeTunnelCount,
      ),
  });
