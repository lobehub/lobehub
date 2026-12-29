import { isProcessAlive } from '../../daemon/manager';
import { listTasks } from '../../daemon/taskRegistry';
import { WorkQueue } from '../../daemon/workQueue';
import { visitorFences } from '../../device/visitorFence';
import { getUndeliveredTaskCount } from '../../tools/heteroTask';
import { getActiveShellCount } from '../../tools/shell';

interface TunnelConnection {
  readonly activeTunnelCount: number;
}

/** Interactive shell I/O within this window keeps a managed cloud machine awake. */
export const TERMINAL_ACTIVITY_IDLE_MS = 15 * 60 * 1000;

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
    'shell': () => getActiveShellCount() + visitorFences.busyCount,
    'terminal': () => terminals.liveCount,
    'tunnel': () =>
      [...shares()].reduce(
        (total, share) => total + share.client.activeTunnelCount,
        client.activeTunnelCount,
      ),
  });

export const isManagedDeviceBusy = ({
  client,
  terminals,
  work,
}: {
  client: TunnelConnection;
  terminals: { getActiveSessionCount: (maxIdleMs?: number) => number };
  work: WorkQueue;
}) =>
  work.count('agent run', 'completion report', 'exec session', 'request', 'shell') > 0 ||
  client.activeTunnelCount > 0 ||
  terminals.getActiveSessionCount(TERMINAL_ACTIVITY_IDLE_MS) > 0;
