import type {
  ClaudeCodeLocalAccount,
  ClaudeCodeQuotaSnapshot,
  QuotaAccountIdentity,
  QuotaLimitReading,
} from '@lobechat/heterogeneous-agents/quota';

/**
 * Keeps the server's record of which Claude Code accounts this device is
 * signed in to current, so an account pool can route a run to a device that
 * holds the chosen login and rank accounts on fresh readings.
 *
 * Unlike Codex, a device may hold several Claude logins (the desktop keeps a
 * profile per account), so each report samples every login and, per gateway
 * connection (the personal one and every workspace share, each with its own
 * device id):
 * - ingests each login with its quota readings, which creates the account,
 *   records the login on the device and feeds the pool's ranking;
 * - replaces the device's Claude logins with that set — or with none once the
 *   device signed out — so a login that left the machine stops counting.
 */

export const CLAUDE_LOGIN_REPORT_INTERVAL_MS = 15 * 60_000;

export interface ClaudeLoginSample {
  /** Custom `CLAUDE_CONFIG_DIR` on this device, or `null` for the default `~/.claude` profile. */
  configDir?: string | null;
  identity: QuotaAccountIdentity & { externalAccountId: string };
  /** Empty when the usage call failed or could not be tied to this login. */
  readings: QuotaLimitReading[];
}

export interface ClaudeLoginReportTarget {
  /** Gateway device id of the connection. */
  deviceId: string;
  /** Workspace of a share connection; absent for the personal one. */
  workspaceId?: string;
}

export interface ClaudeLoginReporterOptions {
  /** `agentQuota.ingestSnapshot` in the target's scope. */
  ingestSnapshot: (
    input: {
      configDir?: string | null;
      deviceId: string;
      identity: QuotaAccountIdentity;
      provider: 'claude-code';
      readings: QuotaLimitReading[];
    },
    workspaceId?: string,
  ) => Promise<unknown>;
  intervalMs?: number;
  /** A closed connection is dropped at the next interval instead of written to. */
  isActive?: (target: ClaudeLoginReportTarget) => boolean | Promise<boolean>;
  logger?: { warn: (message: string) => void };
  /** Every Claude login on this device, each with its live readings. */
  sample: () => Promise<ClaudeLoginSample[]>;
  /** `agentQuota.syncDeviceLogins` in the target's scope. */
  syncDeviceLogins: (
    input: { deviceId: string; externalAccountIds: string[]; provider: 'claude-code' },
    workspaceId?: string,
  ) => Promise<unknown>;
}

const targetKey = ({ workspaceId }: Pick<ClaudeLoginReportTarget, 'workspaceId'>) =>
  workspaceId ?? '';

export class ClaudeLoginReporter {
  private readonly options: ClaudeLoginReporterOptions;
  private readonly targets = new Map<string, ClaudeLoginReportTarget>();
  /** Newest reading each target received per account, so a cached sample is not ingested twice. */
  private readonly published = new Map<string, Map<string, number>>();
  /** Targets whose last sample was empty; a second one in a row means signed out. */
  private readonly missingLogins = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: ClaudeLoginReporterOptions) {
    this.options = options;
  }

  /** Report to a connection that just came up, then keep reporting on the interval. */
  report = async (target: ClaudeLoginReportTarget): Promise<void> => {
    const key = targetKey(target);
    if (this.targets.get(key)?.deviceId !== target.deviceId) {
      this.published.delete(key);
      this.missingLogins.delete(key);
    }
    this.targets.set(key, target);
    this.ensureTimer();

    const samples = await this.sampleSafely();
    if (samples) await this.publish(target, samples);
  };

  /** Stop reporting to a connection that closed. */
  forget = (workspaceId?: string): void => {
    const key = targetKey({ workspaceId });
    this.targets.delete(key);
    this.published.delete(key);
    this.missingLogins.delete(key);
    if (this.targets.size === 0) this.clearTimer();
  };

  stop = (): void => {
    this.targets.clear();
    this.published.clear();
    this.missingLogins.clear();
    this.clearTimer();
  };

  /** One sample, published to every connection. */
  tick = async (): Promise<void> => {
    const targets = await this.activeTargets();
    if (targets.length === 0) return;
    const samples = await this.sampleSafely();
    if (!samples) return;
    await Promise.all(targets.map((target) => this.publish(target, samples)));
  };

  private ensureTimer() {
    if (this.timer) return;
    this.timer = setInterval(
      () => void this.tick(),
      this.options.intervalMs ?? CLAUDE_LOGIN_REPORT_INTERVAL_MS,
    );
    (this.timer as { unref?: () => void }).unref?.();
  }

  private clearTimer() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private activeTargets = async (): Promise<ClaudeLoginReportTarget[]> => {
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

  private sampleSafely = async (): Promise<ClaudeLoginSample[] | undefined> => {
    try {
      return await this.options.sample();
    } catch (error) {
      this.options.logger?.warn(`Claude login sample failed: ${(error as Error).message}`);
      return undefined;
    }
  };

  private publish = async (
    target: ClaudeLoginReportTarget,
    samples: ClaudeLoginSample[],
  ): Promise<void> => {
    const key = targetKey(target);
    const { deviceId, workspaceId } = target;

    // A listing reads empty while credentials are being rewritten (a token
    // refresh, a login switch), so a login already reported is only cleared
    // once a second sample in a row confirms it is gone.
    if (samples.length > 0) this.missingLogins.delete(key);
    else if (this.published.get(key)?.size && !this.missingLogins.has(key)) {
      this.missingLogins.add(key);
      return;
    }

    const cursors = this.published.get(key) ?? new Map<string, number>();
    const next = new Map<string, number>();
    try {
      for (const { configDir, identity, readings } of samples) {
        const accountId = identity.externalAccountId;
        const seen = cursors.get(accountId);
        const fresh = readings.filter((reading) => seen === undefined || reading.capturedAt > seen);
        // A login seen before with nothing new to add is covered by the sync below.
        if (seen === undefined || fresh.length > 0) {
          await this.options.ingestSnapshot(
            {
              ...(configDir !== undefined && { configDir }),
              deviceId,
              identity,
              provider: 'claude-code',
              readings: fresh,
            },
            workspaceId,
          );
        }
        next.set(
          accountId,
          fresh.reduce((newest, reading) => Math.max(newest, reading.capturedAt), seen ?? 0),
        );
        cursors.set(accountId, next.get(accountId)!);
      }

      await this.options.syncDeviceLogins(
        {
          deviceId,
          externalAccountIds: samples.map(({ identity }) => identity.externalAccountId),
          provider: 'claude-code',
        },
        workspaceId,
      );
      this.published.set(key, next);
    } catch (error) {
      // Best-effort: the next report retries; cursors of accounts that reached the server stay.
      this.published.set(key, cursors);
      this.options.logger?.warn(
        `Claude login report failed${workspaceId ? ` (${workspaceId})` : ''}: ${(error as Error).message}`,
      );
    }
  };
}

/**
 * Build the reporter's sample from a device's logins: each login's live
 * quota, falling back to a reading-less registration when the usage call
 * fails — a login must still show up as an account. An explicit
 * `identity: null` means the sampler could not tie the reading to this login
 * (e.g. a setup token shared by every profile), so its readings are dropped.
 */
export const sampleClaudeLogins = async ({
  getQuota,
  listLogins,
}: {
  getQuota: (login: ClaudeCodeLocalAccount) => Promise<ClaudeCodeQuotaSnapshot | null>;
  listLogins: () => Promise<ClaudeCodeLocalAccount[]>;
}): Promise<ClaudeLoginSample[]> => {
  const logins = await listLogins();
  const samples = await Promise.all(
    logins.map(async (login): Promise<ClaudeLoginSample | null> => {
      const live = await getQuota(login).catch(() => null);
      const identity = live?.identity ?? login.identity;
      if (!identity.externalAccountId) return null;
      const readings = live?.status === 'ok' && live.identity !== null ? (live.readings ?? []) : [];
      return {
        configDir: login.configDir,
        identity: { ...identity, externalAccountId: identity.externalAccountId },
        readings: readings.map((reading) => ({ ...reading, scopeKey: reading.scopeKey ?? '' })),
      };
    }),
  );
  return samples.filter((sample): sample is ClaudeLoginSample => !!sample);
};
