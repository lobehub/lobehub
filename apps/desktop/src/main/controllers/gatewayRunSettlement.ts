import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { isLocalHeterogeneousType } from '@lobechat/heterogeneous-agents';

import { createLogger } from '@/utils/logger';

import { callLambdaMutation } from './gatewayDeviceServerCalls';

const logger = createLogger('controllers:gatewayRunSettlement');

interface ServerAuth {
  serverUrl: string;
  token: string;
}

/** One `lh hetero exec` wrapper a gateway dispatch started on this desktop. */
export interface GatewayRunEntry {
  agentType: string;
  /** Settle attempts the server could not confirm yet. */
  attempts?: number;
  operationId: string;
  pid: number;
  /** ISO time the wrapper spawned. */
  startedAt: string;
  topicId: string;
  /** Workspace owning the run's topic; none for personal space. */
  workspaceId?: string;
}

/** What `aiAgent.interruptTask` answers. */
export interface GatewayRunInterruptResult {
  deviceCancellationConfirmed?: boolean;
  success?: boolean;
}

/** Unconfirmed settle attempts before an entry is left to the server's silence sweep. */
export const GATEWAY_RUN_MAX_ATTEMPTS = 5;

/** Past this the server's hour-long silence sweep has long retired the run. */
export const GATEWAY_RUN_MAX_AGE_MS = 48 * 60 * 60 * 1000;

/** How long a server-requested stop is remembered for the wrapper's exit. */
const STOP_REQUEST_RETENTION_MS = 5 * 60_000;

/**
 * Whether a wrapper exit left its run open on the server: killed by a signal
 * (a quit's SIGKILL escalation, OOM), or the CLI's own exit after catching
 * SIGINT/SIGTERM (130/143), which it reports only as `cancelled`.
 */
export const isUnsettledWrapperExit = (code: number | null, signal: NodeJS.Signals | null) =>
  signal !== null || code === 130 || code === 143;

/** Whether the wrapper's detached process group (or its leader) is still alive. */
const isProcessGroupAlive = (pid: number): boolean => {
  for (const target of process.platform === 'win32' ? [pid] : [-pid, pid]) {
    try {
      process.kill(target, 0);
      return true;
    } catch (error) {
      // EPERM: the pid exists but belongs to someone else, so it is alive.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return true;
    }
  }
  return false;
};

/** Stop a run the way the Stop button does, in the run's own scope (no workspace: personal). */
const interruptOnServer = (entry: GatewayRunEntry, auth: ServerAuth) =>
  callLambdaMutation<GatewayRunInterruptResult>(
    'aiAgent.interruptTask',
    { operationId: entry.operationId, topicId: entry.topicId },
    auth,
    entry.workspaceId,
  );

export interface GatewayRunSettlementDeps {
  getServerAuth: () => Promise<ServerAuth | null>;
  /** The app storage path the ledger file lives under. */
  getStorageDir: () => string;
  /** Test seam for the server call. */
  interrupt?: (
    entry: GatewayRunEntry,
    auth: ServerAuth,
  ) => Promise<GatewayRunInterruptResult | undefined>;
  /** Test seam for the process-group liveness probe. */
  isAlive?: (pid: number) => boolean;
  now?: () => number;
  /** Gateway runs this desktop process still tracks, by operation id. */
  platformTasks: ReadonlyMap<string, unknown>;
}

/**
 * Settles gateway-dispatched CLI runs that a desktop quit, update or crash
 * ended without a terminal callback. The desktop counterpart of `lh connect`'s
 * orphan-run sweep (`apps/cli/src/daemon/orphanRuns.ts`).
 *
 * Quitting the app (installing an update included) SIGTERMs every
 * `lh hetero exec`. The CLI then reports `cancelled`, which the server treats
 * as an intermediate stop awaiting the stopper's terminal call, or nothing at
 * all once the grace period escalates to SIGKILL. Nobody makes that call, so
 * the topic keeps its `runningOperation` marker and queues every follow-up
 * behind a dead run until the server's hour-long silence sweep retires it.
 *
 * Each wrapper is recorded in a small file under the app storage when it
 * spawns, and dropped when it exits on its own or on a stop the server asked
 * for. An entry left behind is stopped through `aiAgent.interruptTask` on the
 * next gateway connection, or right away when a wrapper dies while the app
 * keeps running: the server asks this device to cancel, the device proves the
 * process gone, and the run ends as interrupted, exactly like the Stop button.
 */
export class GatewayRunSettlement {
  private readonly stopRequests = new Set<string>();
  private sweeping: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: GatewayRunSettlementDeps) {}

  /** Record a wrapper that just spawned. Only local CLI runs: the server confirms only their exit. */
  spawned(entry: Omit<GatewayRunEntry, 'attempts' | 'startedAt'>): void {
    if (!isLocalHeterogeneousType(entry.agentType)) return;
    const runs = this.list().filter((item) => item.operationId !== entry.operationId);
    this.write([...runs, { ...entry, startedAt: new Date(this.now()).toISOString() }]);
  }

  /** The server asked this device to stop the run, so that stop settles its exit. */
  stopRequested(operationId: string): void {
    this.stopRequests.add(operationId);
    setTimeout(() => this.stopRequests.delete(operationId), STOP_REQUEST_RETENTION_MS).unref();
  }

  /** Forget a wrapper that settled its run, or settle it on the server when nobody else will. */
  exited(operationId: string, pid: number, code: number | null, signal: NodeJS.Signals | null) {
    // A newer run that reused the operation id owns the entry now.
    if (this.list().find((item) => item.operationId === operationId)?.pid !== pid) return;
    if (this.stopRequests.has(operationId) || !isUnsettledWrapperExit(code, signal)) {
      this.remove(operationId);
      return;
    }
    void this.sweep();
  }

  /** Stop every recorded run whose wrapper is gone. Chained, so no run is stopped twice at once. */
  sweep(): Promise<number> {
    const next = this.sweeping.then(() => this.settleOrphans());
    this.sweeping = next.catch(() => {});
    return next;
  }

  list(): GatewayRunEntry[] {
    const file = this.filePath();
    if (!file) return [];
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      return Array.isArray(parsed?.runs) ? (parsed.runs as GatewayRunEntry[]) : [];
    } catch {
      return [];
    }
  }

  private async settleOrphans(): Promise<number> {
    const isAlive = this.deps.isAlive ?? isProcessGroupAlive;
    let settled = 0;

    for (const entry of this.list()) {
      // Still running here, or a wrapper that outlived a crashed main and still
      // reports its own end.
      if (this.deps.platformTasks.has(entry.operationId) || isAlive(entry.pid)) continue;

      const startedAt = Date.parse(entry.startedAt);
      if (!Number.isFinite(startedAt) || this.now() - startedAt > GATEWAY_RUN_MAX_AGE_MS) {
        this.remove(entry.operationId);
        continue;
      }

      try {
        const auth = await this.deps.getServerAuth();
        // Signed out: the connection after the next sign-in retries.
        if (!auth) break;
        const result = await (this.deps.interrupt ?? interruptOnServer)(entry, auth);
        // The connection that owns the run is not up yet (a workspace share
        // connects on its own), so a later connection retries.
        if (result?.deviceCancellationConfirmed === false) {
          this.retryLater(entry);
          continue;
        }
        this.remove(entry.operationId);
        if (result?.success) settled += 1;
      } catch (error) {
        logger.warn('Gateway run %s not settled yet: %O', entry.operationId, error);
        this.retryLater(entry);
      }
    }

    if (settled > 0) logger.info('Stopped %d gateway run(s) whose process had exited', settled);
    return settled;
  }

  private retryLater(entry: GatewayRunEntry) {
    const attempts = (entry.attempts ?? 0) + 1;
    if (attempts >= GATEWAY_RUN_MAX_ATTEMPTS) {
      this.remove(entry.operationId);
      return;
    }
    this.write(
      this.list().map((item) =>
        item.operationId === entry.operationId ? { ...item, attempts } : item,
      ),
    );
  }

  private remove(operationId: string) {
    const runs = this.list();
    const next = runs.filter((item) => item.operationId !== operationId);
    if (next.length !== runs.length) this.write(next);
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  /** Best-effort: without a storage path there is just no ledger. */
  private filePath(): string | undefined {
    try {
      return path.join(this.deps.getStorageDir(), 'heteroAgent', 'gateway-runs.json');
    } catch {
      return undefined;
    }
  }

  /** Synchronous: exits are recorded from process handlers that may race app shutdown. */
  private write(runs: GatewayRunEntry[]) {
    const file = this.filePath();
    if (!file) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ runs, version: 1 }), 'utf8');
      renameSync(tmp, file);
    } catch (error) {
      logger.warn('Failed to write the gateway run ledger:', error);
    }
  }
}
