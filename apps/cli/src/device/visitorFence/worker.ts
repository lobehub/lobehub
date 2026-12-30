import { Socket } from 'node:net';
import { createInterface } from 'node:readline';

import { executeDeviceRpc } from '@lobechat/device-control';
import { VISITOR_FENCED_RPC_METHODS } from '@lobechat/types';

import { runLocalSystemTool } from '../../tools/localSystemRuntime';
import { getActiveShellCount } from '../../tools/shell';

/** The descriptor the CLI outside the fence talks to this worker on. */
export const VISITOR_WORKER_CHANNEL_FD = 3;

/** One call into the fence. */
export interface VisitorWorkerRequest {
  id: number;
  kind: 'rpc' | 'tool';
  /** The tool api or RPC method. */
  name: string;
  params: Record<string, any>;
}

export type VisitorWorkerMessage =
  | { id: number; result: { data?: unknown; error?: string; success: boolean } }
  /** How many commands still run in the background, sent when it changes. */
  | { activeShells: number };

const execute = async ({ kind, name, params }: VisitorWorkerRequest) => {
  if (kind === 'rpc') {
    if (!(VISITOR_FENCED_RPC_METHODS as readonly string[]).includes(name))
      throw new Error(`A visitor session cannot call ${name}`);
    return executeDeviceRpc(name, params, {} as Parameters<typeof executeDeviceRpc>[2]);
  }
  // Only file, search and shell tools live here. The CLI's own tools (agent runs, credentials,
  // computer use) act for the machine's owner and have no meaning inside the fence.
  const result = await runLocalSystemTool(name, params);
  if (!result) throw new Error(`A visitor session cannot use ${name}`);
  const { error } = result;
  return {
    content: result.content,
    error: error instanceof Error ? error.message : typeof error === 'string' ? error : undefined,
    state: result.state,
    success: result.success,
  };
};

/**
 * The process that serves one visitor's calls. It only ever runs behind the
 * fence the supervisor put up before starting it, so everything it opens or
 * starts is fenced too; it stays alive between calls to keep the visitor's
 * background commands.
 *
 * Call stack:
 *
 * VisitorFenceManager.call -> visitorFenceSupervisor -> lh visitor-worker
 *   -> {@link runVisitorWorker}
 */
export const runVisitorWorker = async (): Promise<void> => {
  const channel = new Socket({ fd: VISITOR_WORKER_CHANNEL_FD, readable: true, writable: true });
  const send = (message: VisitorWorkerMessage) => channel.write(`${JSON.stringify(message)}\n`);

  let reported = 0;
  const reportShells = () => {
    const activeShells = getActiveShellCount();
    if (activeShells === reported) return;
    reported = activeShells;
    send({ activeShells });
  };
  setInterval(reportShells, 1000).unref();

  const lines = createInterface({ crlfDelay: Infinity, input: channel });
  lines.on('line', (line) => {
    const request = JSON.parse(line) as VisitorWorkerRequest;
    void execute(request)
      .then((data) => ({ data, success: true }))
      .catch((error: unknown) => ({
        error: error instanceof Error ? error.message : String(error),
        success: false,
      }))
      .then((result) => {
        reportShells();
        send({ id: request.id, result });
      });
  });
  await new Promise<void>((resolve) => {
    channel.once('close', resolve);
    channel.once('error', () => resolve());
  });
};
