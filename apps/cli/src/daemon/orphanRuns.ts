import { isLocalHeterogeneousType } from '@lobechat/heterogeneous-agents';

import { onUnsettledAgentRunExit } from '../device/agentRunRegistry';
import { isProcessAlive } from './manager';
import { listTasks, removeTask, type TaskEntry } from './taskRegistry';

export interface OrphanRunDeps {
  info: (message: string) => void;
  /** The server's `aiAgent.interruptTask` for this entry's operation and topic. */
  interrupt: (
    entry: TaskEntry,
  ) => Promise<{ deviceCancellationConfirmed?: boolean; success?: boolean } | null | undefined>;
  isProcessAlive: (pid: number) => boolean;
  listTasks: () => TaskEntry[];
  removeTask: (taskId: string) => void;
}

/**
 * Settle runs whose wrapper process is gone without having ended them.
 *
 * A registry entry outlives its wrapper when the daemon that spawned it died
 * first (a service restart or upgrade, a crash, a reboot), or when the wrapper
 * itself was killed while the daemon kept running (see `agentRun.ts`). The run's own
 * `lh hetero exec` then either never reported an end or reported `cancelled`,
 * which the server treats as an intermediate stop awaiting the stopper's
 * terminal call. Nobody makes that call, so the conversation stays "running"
 * and queues every follow-up behind a process that no longer exists, until
 * the server's hour-long silence sweep retires it.
 *
 * Stopping the run through the server's own interrupt path settles it exactly
 * as the Stop button would: the server asks this device to cancel, the device
 * confirms the process gone, and the operation ends as interrupted. A wrapper
 * still alive keeps its entry — it is a run in progress, not an orphan.
 *
 * Only local CLI runs are swept. The server confirms a device's exit only for
 * those; a remote-platform run (Hermes, OpenClaw) answers an unconfirmed stop
 * exactly like a finished one, so its entry is left for a later Stop to find.
 *
 * The entry is dropped once the server has answered for the operation: stopped
 * now, or already finished (no running marker left to route a cancel to). It
 * stays only when the device could not confirm the exit — the connection that
 * owns the run is not up yet — or the call failed, so the next connection
 * retries it.
 */
export async function settleOrphanRuns(deps: OrphanRunDeps): Promise<number> {
  const orphans = deps
    .listTasks()
    .filter(
      (entry) => isLocalHeterogeneousType(entry.agentType) && !deps.isProcessAlive(entry.pid),
    );
  let settled = 0;

  for (const entry of orphans) {
    try {
      const result = await deps.interrupt(entry);
      if (result?.deviceCancellationConfirmed === false) continue;
      deps.removeTask(entry.taskId);
      if (result?.success) settled += 1;
    } catch (error) {
      deps.info(
        `Orphaned run ${entry.operationId} not settled yet: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (settled > 0) deps.info(`  Runs      : ${settled} run(s) whose process had exited stopped`);
  return settled;
}

/**
 * The daemon's sweep: call it on every gateway connection. Sweeps are chained
 * so two connections coming up together never interrupt the same run twice,
 * and a wrapper that dies while the daemon lives triggers one right away.
 * Disabled, it does nothing and killed wrappers drop their entries as before.
 */
export function createOrphanRunSweeper({
  enabled,
  info,
  interrupt,
}: Pick<OrphanRunDeps, 'info' | 'interrupt'> & { enabled: boolean }): () => void {
  if (!enabled) return () => {};
  let sweep: Promise<unknown> = Promise.resolve();
  const run = () => {
    sweep = sweep.then(() =>
      settleOrphanRuns({ info, interrupt, isProcessAlive, listTasks, removeTask }),
    );
  };
  onUnsettledAgentRunExit(run);
  return run;
}
