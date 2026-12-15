import type { ChildProcess } from 'node:child_process';

/**
 * The PID of a just-spawned external agent, or the reason it never started.
 *
 * A spawn that fails (a registered command that was moved, lost its exec bit, or never existed)
 * has no PID and reports through `'error'` on the next tick. With no listener that event is
 * unhandled and takes the whole host down — the `lh connect` daemon or the desktop main process —
 * so the listener is attached for the child's whole life before the PID is read.
 */
export const waitForExternalAgentPid = async (
  child: Pick<ChildProcess, 'on' | 'pid'>,
  label: string,
  onError: (error: Error) => void,
): Promise<number> => {
  let spawnError: Error | undefined;
  child.on('error', (error: Error) => {
    spawnError ??= error;
    onError(error);
  });

  if (child.pid !== undefined) return child.pid;

  // Let the spawn failure land so the thrown error says why.
  await new Promise((resolve) => setTimeout(resolve, 0));
  throw new Error(`Failed to start ${label}: ${spawnError?.message ?? 'no PID'}`);
};
