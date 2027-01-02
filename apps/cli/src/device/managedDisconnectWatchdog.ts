/**
 * Prolonged-disconnect self-heal watchdog for `lh connect --managed`.
 *
 * Inside a managed cloud Workspace Pod, `rc-kube` only restarts the resident
 * `device-agent` service when the process exits. If `lh connect --managed`
 * loses its gateway connection and stays disconnected continuously for longer
 * than {@link MANAGED_DISCONNECT_EXIT_MS} while idle (no active agent runs or
 * terminals), exiting with code 1 lets `rc-kube` respawn a fresh agent in a
 * couple of seconds instead of leaving the Pod as a false-online zombie.
 */

export const MANAGED_DISCONNECT_EXIT_MS = 180_000;
export const MANAGED_DISCONNECT_BUSY_RECHECK_MS = 30_000;

export interface ManagedDisconnectWatchdogOptions {
  /** Recheck interval when the disconnect deadline fires while local work is still active. */
  busyRecheckMs?: number;
  /** Continuous disconnected duration before exiting to let the platform restart the agent. */
  disconnectExitMs?: number;
  /** Returns true while local agent runs, terminals, or tunnels are active and must not be killed. */
  isBusy: () => boolean;
  logger?: { info?: (msg: string) => void; warn?: (msg: string) => void };
  now?: () => number;
  /** Called once when the watchdog decides to exit the process for a clean restart. */
  onExit: (reason: string) => void;
}

export class ManagedDisconnectWatchdog {
  private readonly busyRecheckMs: number;
  private readonly disconnectExitMs: number;
  private disconnectedAt: number | undefined;
  private exited = false;
  private readonly now: () => number;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: ManagedDisconnectWatchdogOptions) {
    this.disconnectExitMs = options.disconnectExitMs ?? MANAGED_DISCONNECT_EXIT_MS;
    this.busyRecheckMs = options.busyRecheckMs ?? MANAGED_DISCONNECT_BUSY_RECHECK_MS;
    this.now = options.now ?? Date.now;
  }

  /** Connection is healthy: clear any pending disconnect countdown. */
  markConnected(): void {
    this.disconnectedAt = undefined;
    this.clearTimer();
  }

  /** Connection is down (or initial connect started): arm the countdown once per outage. */
  markDisconnected(): void {
    if (this.stopped || this.exited) return;
    if (this.disconnectedAt !== undefined) return;
    this.disconnectedAt = this.now();
    this.scheduleCheck(this.disconnectExitMs);
  }

  stop(): void {
    this.stopped = true;
    this.disconnectedAt = undefined;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private scheduleCheck(delayMs: number): void {
    this.clearTimer();
    if (this.stopped || this.exited) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.handleTimer();
    }, delayMs);
    this.timer.unref?.();
  }

  private handleTimer(): void {
    if (this.stopped || this.exited || this.disconnectedAt === undefined) return;

    if (this.options.isBusy()) {
      this.options.logger?.info?.(
        `Managed device disconnected for ${Math.round((this.now() - this.disconnectedAt) / 1000)}s, deferring restart while local work is active`,
      );
      this.scheduleCheck(this.busyRecheckMs);
      return;
    }

    const elapsedSec = Math.round((this.now() - this.disconnectedAt) / 1000);
    this.exited = true;
    this.clearTimer();
    this.options.onExit(
      `Managed device stayed disconnected from the gateway for ${elapsedSec}s while idle; exiting for clean restart.`,
    );
  }
}
