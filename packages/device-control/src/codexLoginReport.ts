import type {
  CodexQuotaSnapshot,
  QuotaAccountIdentity,
  QuotaLimitReading,
} from '@lobechat/heterogeneous-agents/quota';

/**
 * Keeps the server's record of which Codex account this device is signed in
 * to current, so an account pool can route a Codex run to a device that holds
 * the chosen login.
 *
 * A device has a single Codex login (`$CODEX_HOME`). Each report samples it
 * once and, per gateway connection (the personal one and every workspace
 * share, each with its own device id):
 * - ingests the login with its quota readings, which creates the account,
 *   records the login on the device and feeds the pool's ranking;
 * - replaces the device's Codex logins with that one — or with none once the
 *   device signed out — so a login that left the machine stops counting.
 */

export const CODEX_LOGIN_REPORT_INTERVAL_MS = 15 * 60_000;

export interface CodexLoginReportTarget {
  /** Gateway device id of the connection. */
  deviceId: string;
  /** Workspace of a share connection; absent for the personal one. */
  workspaceId?: string;
}

export interface CodexLoginReporterOptions {
  /** `agentQuota.ingestSnapshot` in the target's scope. */
  ingestSnapshot: (
    input: {
      deviceId: string;
      identity: QuotaAccountIdentity;
      provider: 'codex';
      readings: QuotaLimitReading[];
    },
    workspaceId?: string,
  ) => Promise<unknown>;
  intervalMs?: number;
  /**
   * Whether a connection is still up; a closed one (a revoked workspace share,
   * a disconnected app) is dropped at the next interval instead of written to.
   */
  isActive?: (target: CodexLoginReportTarget) => boolean | Promise<boolean>;
  logger?: { warn: (message: string) => void };
  /** Sample the device's Codex login (identity from `auth.json` + live limits). */
  sample: () => Promise<CodexQuotaSnapshot>;
  /** `agentQuota.syncDeviceLogins` in the target's scope. */
  syncDeviceLogins: (
    input: { deviceId: string; externalAccountIds: string[]; provider: 'codex' },
    workspaceId?: string,
  ) => Promise<unknown>;
}

const targetKey = ({ workspaceId }: Pick<CodexLoginReportTarget, 'workspaceId'>) =>
  workspaceId ?? '';

export class CodexLoginReporter {
  private readonly options: CodexLoginReporterOptions;
  /** The connections to keep reporting to, by workspace (`''` = personal). */
  private readonly targets = new Map<string, CodexLoginReportTarget>();
  /** What each target last received, so a cached sample is not ingested twice. */
  private readonly published = new Map<string, { accountId: string; capturedAt: number }>();
  /** Targets whose last sample had no identity; a second one in a row means signed out. */
  private readonly missingIdentity = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: CodexLoginReporterOptions) {
    this.options = options;
  }

  /**
   * Report to a connection that just came up, and keep reporting to it on the
   * interval until `forget` / `stop`.
   */
  report = async (target: CodexLoginReportTarget): Promise<void> => {
    const key = targetKey(target);
    const previous = this.targets.get(key);
    // A reconnect may come back under another device id: start that one over.
    if (previous?.deviceId !== target.deviceId) {
      this.published.delete(key);
      this.missingIdentity.delete(key);
    }
    this.targets.set(key, target);
    this.ensureTimer();

    const snapshot = await this.sampleSafely();
    if (snapshot) await this.publish(target, snapshot);
  };

  /** Stop reporting to a connection that closed (e.g. a revoked workspace share). */
  forget = (workspaceId?: string): void => {
    const key = targetKey({ workspaceId });
    this.targets.delete(key);
    this.published.delete(key);
    this.missingIdentity.delete(key);
    if (this.targets.size === 0) this.clearTimer();
  };

  stop = (): void => {
    this.targets.clear();
    this.published.clear();
    this.missingIdentity.clear();
    this.clearTimer();
  };

  /** One sample, published to every connection. */
  tick = async (): Promise<void> => {
    const targets = await this.activeTargets();
    if (targets.length === 0) return;
    const snapshot = await this.sampleSafely();
    if (!snapshot) return;
    await Promise.all(targets.map((target) => this.publish(target, snapshot)));
  };

  private ensureTimer() {
    if (this.timer) return;
    this.timer = setInterval(
      () => void this.tick(),
      this.options.intervalMs ?? CODEX_LOGIN_REPORT_INTERVAL_MS,
    );
    // Never keep a process alive just to report.
    (this.timer as { unref?: () => void }).unref?.();
  }

  private clearTimer() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private activeTargets = async (): Promise<CodexLoginReportTarget[]> => {
    const { isActive } = this.options;
    const targets = [...this.targets.values()];
    if (!isActive) return targets;
    const active = await Promise.all(
      targets.map(async (target) => {
        try {
          return await isActive(target);
        } catch {
          return true;
        }
      }),
    );
    return targets.filter((target, index) => {
      if (!active[index]) this.forget(target.workspaceId);
      return active[index];
    });
  };

  private sampleSafely = async (): Promise<CodexQuotaSnapshot | undefined> => {
    try {
      return await this.options.sample();
    } catch (error) {
      this.options.logger?.warn(`Codex login sample failed: ${(error as Error).message}`);
      return undefined;
    }
  };

  private publish = async (
    target: CodexLoginReportTarget,
    snapshot: CodexQuotaSnapshot,
  ): Promise<void> => {
    const key = targetKey(target);
    const { deviceId, workspaceId } = target;
    // `identity` comes from `auth.json`: without one there is no ChatGPT login
    // here (signed out, or API-key auth), so the device holds no Codex account.
    // A sample also reads none while `auth.json` is being rewritten (a token
    // refresh, a login switch mid-sample), so a login already reported is only
    // cleared once a second sample in a row confirms it is gone.
    const identity = snapshot.identity;
    const accountId = identity?.externalAccountId;
    if (accountId) this.missingIdentity.delete(key);
    else if (this.published.has(key) && !this.missingIdentity.has(key)) {
      this.missingIdentity.add(key);
      return;
    }

    try {
      if (identity && accountId) {
        const last = this.published.get(key);
        const sameAccount = last?.accountId === accountId;
        const readings =
          snapshot.status === 'ok'
            ? (snapshot.readings ?? []).filter(
                (reading) => !sameAccount || reading.capturedAt > last.capturedAt,
              )
            : [];
        // A login seen before with nothing new to add is covered by the sync below.
        if (!sameAccount || readings.length > 0) {
          await this.options.ingestSnapshot(
            { deviceId, identity, provider: 'codex', readings },
            workspaceId,
          );
          const capturedAt = readings.reduce(
            (newest, reading) => Math.max(newest, reading.capturedAt),
            sameAccount ? last.capturedAt : 0,
          );
          this.published.set(key, { accountId, capturedAt });
        }
      } else {
        this.published.delete(key);
      }

      await this.options.syncDeviceLogins(
        { deviceId, externalAccountIds: accountId ? [accountId] : [], provider: 'codex' },
        workspaceId,
      );
    } catch (error) {
      // Best-effort: the next report retries; the ingest cursor only moved on success.
      this.options.logger?.warn(
        `Codex login report failed${workspaceId ? ` (${workspaceId})` : ''}: ${(error as Error).message}`,
      );
    }
  };
}
