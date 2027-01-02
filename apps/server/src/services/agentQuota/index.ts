import {
  type AccountLoad,
  calibrateCapacity,
  type ClaudeCodeAccountRouting,
  type ClaudeCodeRoutedAccount,
  computeTurnCostUsd,
  currentUtilization,
  dropRetiredLimits,
  isScopedWeeklyLimit,
  isSessionLimit,
  isWeeklyAllLimit,
  type KimiCodeExtraUsage,
  MIN_CALIBRATION_SAMPLES,
  projectWindows,
  type QuotaAccountIdentity,
  type QuotaLimitReading,
  type QuotaTokenUsage,
  rankAccounts,
  selectAccount,
  summarizeAvailability,
  windowSecondsForKind,
  windowsToCalibrationIntervals,
} from '@lobechat/heterogeneous-agents/quota';
import type { QuotaAgentAvailability, RunAccountHeadroom, RunAccountSkip } from '@lobechat/types';
import debug from 'debug';
import pMap from 'p-map';

import type { AccountIdentityInput, SafeAccount } from '@/database/models/agentQuota';
import {
  AgentAccountBindingModel,
  AgentDeviceAccountBindingModel,
  AgentProviderAccountLoginModel,
  AgentProviderAccountModel,
  AgentQuotaCalibrationModel,
  AgentQuotaSnapshotModel,
  AgentQuotaUsageLedgerModel,
  AgentQuotaWindowModel,
} from '@/database/models/agentQuota';
import { DeviceModel } from '@/database/models/device';
import type { LobeChatDatabase } from '@/database/type';
import {
  type QuotaAccountCredentialRef,
  QuotaBindingRole,
  QuotaCostSource,
  QuotaCredentialMode,
} from '@/database/types/agentQuota';
import { publishResourceEvent } from '@/server/services/resourceEvents';

import { claudeModelPrice, codexModelPrice } from './pricing';
import {
  canReadQuotaAccount,
  type QuotaReadScope,
  type ReadableQuotaAccount,
  resolveReadableQuotaAccount,
} from './readAccess';
import { resolveDeviceRowId } from './resolveDeviceRowId';

const log = debug('lobe-server:agent-quota');

const readQuotaWindowMetadata = (raw: Record<string, unknown> | null) => ({
  ...(typeof raw?.windowMinutes === 'number' &&
  Number.isFinite(raw.windowMinutes) &&
  raw.windowMinutes > 0
    ? { windowMinutes: raw.windowMinutes }
    : {}),
  ...(typeof raw?.limitName === 'string' || raw?.limitName === null
    ? { limitName: raw.limitName }
    : {}),
});

export interface AccountLoadView extends AccountLoad {
  capacityUsd?: number;
  label?: string | null;
}

/** One assistant turn's spend, as the usage calendar consumes it. */
export interface QuotaUsageTurn {
  /** USD, or null when the model bank has no price for the model. */
  cost: number | null;
  model: string | null;
  occurredAt: number;
  /** All token classes summed — what "tokens burned" means to the user. */
  tokens: number;
}

/**
 * Server-side orchestration for the quota data layer: turns the append-only
 * snapshot + ledger facts into windows and calibrated capacity, and resolves
 * which account an agent should run on. The math all lives in the pure
 * `@lobechat/heterogeneous-agents/quota` module; this class only wires it to
 * the database models.
 */
interface SelectAccountOptions {
  /**
   * `devices.id` of the machine the run spawns on. Its own account choice
   * (`agent_device_account_bindings`) wins over the agent-wide pin.
   */
  deviceId?: string;
  modelScope?: string;
  now?: number;
  provider?: string;
  /**
   * Provider account ids the caller holds a local login for. Auto mode only
   * balances across these, and an agent-wide pin outside them is skipped (it
   * was chosen on another machine); omitted = every account is runnable.
   */
  runnableExternalAccountIds?: string[];
}

/** How recently a run must have billed an account to count as running on it. */
const ACTIVE_RUN_WINDOW_MS = 6 * 60 * 60 * 1000;

/** Postgres `foreign_key_violation`. */
const FOREIGN_KEY_VIOLATION = '23503';

/** The (account, device) pair of a device account choice is not a recorded login. */
export class AccountNotSignedInOnDeviceError extends Error {
  constructor() {
    super('The account is not signed in on this device');
    this.name = 'AccountNotSignedInOnDeviceError';
  }
}

const isForeignKeyViolation = (error: unknown): boolean => {
  for (let current: unknown = error; current; current = (current as { cause?: unknown }).cause) {
    if ((current as { code?: unknown }).code === FOREIGN_KEY_VIOLATION) return true;
  }
  return false;
};

/** Where a pin came from: the run's own device, or the legacy agent-wide pin. */
export type AccountPinScope = 'agent' | 'device';

/** An account a device can sign in with, and what the device is told to look for. */
interface RoutableAccount {
  id: string;
  routed: ClaudeCodeRoutedAccount;
}

export interface DeviceRunPlan {
  accountIds: string[];
  headroom?: RunAccountHeadroom;
  routing: ClaudeCodeAccountRouting | null;
  skipped: RunAccountSkip[];
}

const headroomOf = (load?: AccountLoad): RunAccountHeadroom | undefined => {
  if (!load) return;
  const headroom: RunAccountHeadroom = {
    ...(load.sessionUtil !== undefined && { session: Math.max(0, 100 - load.sessionUtil) }),
    ...(load.weeklyUtil !== undefined && { weekly: Math.max(0, 100 - load.weeklyUtil) }),
  };
  return Object.keys(headroom).length > 0 ? headroom : undefined;
};

/** The accounts a device run may use, before quota is weighed; see `planDeviceAccounts`. */
type DeviceAccountPlan =
  | { mode: 'pinned'; pin: RoutableAccount }
  | {
      mode: 'balanced';
      /** A legacy pin picked on another machine: tried first, whatever its load. */
      pinnedElsewhere?: RoutableAccount;
      pool: { account: RoutableAccount; priority: number }[];
    };

export class AgentQuotaService {
  private accounts: AgentProviderAccountModel;
  private bindings: AgentAccountBindingModel;
  private deviceBindings: AgentDeviceAccountBindingModel;
  private devices: DeviceModel;
  private logins: AgentProviderAccountLoginModel;
  private workspaceId?: string;
  private db: LobeChatDatabase;
  private userId: string;
  private snapshots: AgentQuotaSnapshotModel;
  private ledger: AgentQuotaUsageLedgerModel;
  private windows: AgentQuotaWindowModel;
  private calibrations: AgentQuotaCalibrationModel;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.accounts = new AgentProviderAccountModel(db, userId, workspaceId);
    this.bindings = new AgentAccountBindingModel(db, userId, workspaceId);
    this.deviceBindings = new AgentDeviceAccountBindingModel(db, userId, workspaceId);
    this.devices = new DeviceModel(db, userId, workspaceId);
    this.logins = new AgentProviderAccountLoginModel(db, userId, workspaceId);
    this.workspaceId = workspaceId;
    this.snapshots = new AgentQuotaSnapshotModel(db, userId, workspaceId);
    this.ledger = new AgentQuotaUsageLedgerModel(db, userId, workspaceId);
    this.windows = new AgentQuotaWindowModel(db, userId, workspaceId);
    this.calibrations = new AgentQuotaCalibrationModel(db, userId, workspaceId);
  }

  /**
   * Full desktop-sampler entry point: resolve (dedupe) the account by its real
   * identity, then persist the batch of readings. Returns the account so the
   * caller can wire bindings / show it in the switcher.
   */
  ingestSnapshot = async (params: {
    /** Custom CLI profile dir (e.g. `CLAUDE_CONFIG_DIR`) on `deviceId`; `null` = default profile. */
    configDir?: string | null;
    credentialRef?: QuotaAccountCredentialRef;
    deviceId?: string;
    extraUsage?: KimiCodeExtraUsage | null;
    identity: QuotaAccountIdentity;
    provider: string;
    readings: QuotaLimitReading[];
  }): Promise<SafeAccount | undefined> => {
    const account = await this.accounts.upsertByIdentity(
      params.provider,
      params.identity as AccountIdentityInput,
      params.credentialRef ? { credentialRef: params.credentialRef } : {},
    );
    // Another member's private account: the reading is dropped rather than
    // written into an account this member cannot see.
    if (!account) return undefined;
    // A sample read on a device proves the account is signed in there.
    if (params.deviceId) await this.logins.record(account.id, params.deviceId);
    // The wallet and per-device profile dir are not limit readings, so keep
    // them on the account row's metadata without a schema migration.
    const nextMetadata: Record<string, unknown> = { ...account.metadata };
    let metadataChanged = false;
    if (params.extraUsage !== undefined) {
      nextMetadata.extraUsage = params.extraUsage;
      metadataChanged = true;
    }
    if (params.deviceId && params.configDir !== undefined) {
      const prevDirs =
        account.metadata?.deviceConfigDirs &&
        typeof account.metadata.deviceConfigDirs === 'object' &&
        !Array.isArray(account.metadata.deviceConfigDirs)
          ? (account.metadata.deviceConfigDirs as Record<string, string | null>)
          : {};
      if (prevDirs[params.deviceId] !== params.configDir) {
        nextMetadata.deviceConfigDirs = { ...prevDirs, [params.deviceId]: params.configDir };
        metadataChanged = true;
      }
    }
    if (metadataChanged) {
      await this.accounts.update(account.id, { metadata: nextMetadata });
    }
    const readings = await this.dropStoredReadings(account.id, params.readings);
    await this.ingestReadings(account.id, readings, params.deviceId);
    // Ingestion is the only moment new evidence arrives, so it is also the only
    // sensible calibration trigger. Cheap and self-guarding: without enough clean
    // windows `recalibrate` writes nothing rather than guessing.
    if (readings.length > 0) {
      await this.recalibrate(account.id);
      void publishResourceEvent(
        { id: account.id, type: 'quotaAccount' },
        { actorId: this.userId, type: 'quota.updated' },
      );
    }
    return account;
  };

  /**
   * Drop readings already stored as a bucket's newest. Two reporters on one
   * machine (the desktop panel and its gateway connection) can hand in the
   * same cached sample, and snapshots are append-only.
   */
  private dropStoredReadings = async (
    accountId: string,
    readings: QuotaLimitReading[],
  ): Promise<QuotaLimitReading[]> => {
    if (readings.length === 0) return readings;
    const stored = new Set(
      (await this.snapshots.latestPerBucket(accountId)).map((row) =>
        JSON.stringify([row.limitType, row.scopeKey, row.capturedAt.getTime()]),
      ),
    );
    return readings.filter(
      (r) => !stored.has(JSON.stringify([r.limitType, r.scopeKey, r.capturedAt])),
    );
  };

  /**
   * Persist a batch of provider readings and refresh every window they touch.
   * `peakUtilization` merges via GREATEST in the model, so calling this with
   * partial/incremental batches is safe.
   */
  ingestReadings = async (
    accountId: string,
    readings: QuotaLimitReading[],
    deviceId?: string,
  ): Promise<void> => {
    if (readings.length === 0) return;

    await this.snapshots.append(
      readings.map((r) => ({
        accountId,
        capturedAt: new Date(r.capturedAt),
        deviceId,
        isActive: r.isActive,
        raw: { windowMinutes: r.windowMinutes, limitName: r.limitName },
        limitType: r.limitType,
        resetsAt: r.resetsAt == null ? null : new Date(r.resetsAt),
        scopeKey: r.scopeKey,
        severity: r.severity,
        utilization: r.utilization,
      })),
    );

    for (const w of projectWindows(readings)) {
      const windowStartAt = new Date(w.windowStartAt);
      const resetsAt = new Date(w.resetsAt);
      const observedCostUsd = await this.ledger.sumCostUsd(accountId, windowStartAt, resetsAt);
      await this.windows.upsert({
        accountId,
        contaminated: w.peakUtilization >= 3 && observedCostUsd < 0.5,
        firstSeenAt: new Date(w.firstSeenAt),
        lastSeenAt: new Date(w.lastSeenAt),
        lastUtilization: w.lastUtilization,
        limitType: w.limitType,
        observedCostUsd,
        peakUtilization: w.peakUtilization,
        rateLimitedAt: w.rateLimitedAt == null ? null : new Date(w.rateLimitedAt),
        resetsAt,
        scopeKey: w.scopeKey,
        windowSeconds: w.windowSeconds,
        windowStartAt,
      });
    }
  };

  /**
   * Re-estimate capacity for each (limitType, scopeKey) bucket of an account
   * from its clean windows, writing a new calibration row when there are enough
   * samples. This is the step that turns "% used" into "$ of capacity".
   */
  recalibrate = async (accountId: string): Promise<void> => {
    const windows = await this.windows.listByAccount(accountId, 400);
    // key on the JSON tuple and carry the pair alongside: a scopeKey holding the
    // separator can neither merge two buckets nor be mis-split on the way out
    type Bucket = { limitType: string; rows: typeof windows; scopeKey: string };
    const byBucket = new Map<string, Bucket>();
    for (const w of windows) {
      const key = JSON.stringify([w.limitType, w.scopeKey]);
      const bucket: Bucket = byBucket.get(key) ?? {
        limitType: w.limitType,
        rows: [],
        scopeKey: w.scopeKey,
      };
      bucket.rows.push(w);
      byBucket.set(key, bucket);
    }

    for (const { limitType, rows: list, scopeKey } of byBucket.values()) {
      const intervals = windowsToCalibrationIntervals(
        list.map((w) => ({
          contaminated: w.contaminated,
          observedCostUsd: w.observedCostUsd == null ? null : Number(w.observedCostUsd),
          peakUtilization: w.peakUtilization,
          rateLimitedAt: w.rateLimitedAt ? w.rateLimitedAt.getTime() : null,
        })),
      );
      if (intervals.length < MIN_CALIBRATION_SAMPLES) continue;

      const result = calibrateCapacity(intervals);
      if (!result) continue;

      await this.calibrations.insert({
        accountId,
        capacityUsd: result.capacityUsd,
        confidence: result.confidence,
        limitType,
        method: result.method,
        sampleCount: result.sampleCount,
        scopeKey,
        windowSeconds: list[0]?.windowSeconds ?? windowSecondsForKind(limitType),
      });
    }
  };

  /**
   * Record one assistant turn's consumption in the usage ledger — the "our own
   * spend" half of the Δutilization ↔ Δcost pair that calibration crosses.
   * Cost is computed here from token classes and the model bank's rates (cache
   * read/write price differently — that is why raw token counts are the wrong
   * unit); a model the bank doesn't know stores its tokens with a null cost
   * instead of a guessed one. Idempotent per `externalEventId` (message id), so
   * a replayed event cannot double-count.
   */
  recordUsage = async (params: {
    agentId?: string;
    /** Real provider account id resolved at spawn; attributes the row. */
    externalAccountId?: string;
    messageId?: string;
    model?: string;
    occurredAt?: number;
    operationId?: string;
    provider: string;
    topicId?: string;
    usage: QuotaTokenUsage;
  }): Promise<void> => {
    const externalEventId = params.messageId ?? params.operationId;
    if (!externalEventId) return;

    const account = params.externalAccountId
      ? ((await this.accounts.findByExternalId(params.provider, params.externalAccountId)) ??
        // A first-run turn can arrive before any snapshot ingestion created the
        // account row. Create it here or the turn is permanently unattributed —
        // later snapshot ingestion does not backfill existing ledger rows. The
        // remaining identity fields are enriched by the next snapshot upsert.
        (await this.accounts.upsertByIdentity(params.provider, {
          externalAccountId: params.externalAccountId,
        })))
      : null;

    const price = params.model
      ? params.provider === 'codex'
        ? codexModelPrice(params.model)
        : claudeModelPrice(params.model)
      : null;
    const costUsd = price ? computeTurnCostUsd(params.usage, price) : null;

    const row = {
      accountId: account?.id ?? null,
      cacheReadTokens: params.usage.cacheRead ?? null,
      cacheWriteTokens: params.usage.cacheWrite5m ?? params.usage.cacheWrite1h ?? null,
      costSource: costUsd == null ? null : QuotaCostSource.computed,
      costUsd,
      externalEventId,
      inputTokens: params.usage.input ?? null,
      model: params.model ?? null,
      occurredAt: new Date(params.occurredAt ?? Date.now()),
      outputTokens: params.usage.output ?? null,
      provider: params.provider,
      reasoningTokens: params.usage.reasoning ?? null,
    };

    const links = {
      agentId: params.agentId ?? null,
      messageId: params.messageId ?? null,
      operationId: params.operationId ?? null,
      topicId: params.topicId ?? null,
    };

    try {
      // The client races the message batcher, and a linked row may since be
      // deleted: `append` stores a link whose target is missing as NULL instead
      // of failing the insert on its foreign key.
      const [inserted] = await this.ledger.append({ ...row, ...links });
      const dropped = inserted
        ? (Object.keys(links) as (keyof typeof links)[]).filter(
            (key) => links[key] && !inserted[key],
          )
        : [];
      if (dropped.length > 0) {
        log('recordUsage %s: stored without missing %s', externalEventId, dropped.join(', '));
      }
    } catch {
      // A linked row deleted between that check and the insert. The spend
      // record itself is the valuable part — land it without the links (the
      // message id survives inside externalEventId) rather than lose the turn.
      await this.ledger.append(row);
    }
  };

  /**
   * The newest reading per limit bucket, as plain numbers. This is the display
   * read model: unlike `agent_quota_windows` it also carries limits the
   * provider reports without a `resets_at` (an untouched model-scoped weekly),
   * which have no window to be projected into. A limit the plan has since
   * dropped (a Max account upgraded to Ultra loses its 5-hour window) is left
   * out, so neither the cards nor the load balancer keep reading it.
   */
  listLatestReadings = async (accountId: string): Promise<QuotaLimitReading[]> => {
    const rows = await this.snapshots.latestPerBucket(accountId);

    return dropRetiredLimits(
      rows.map((row) => ({
        ...readQuotaWindowMetadata(row.raw),
        capturedAt: row.capturedAt.getTime(),
        isActive: row.isActive ?? undefined,
        limitType: row.limitType,
        resetsAt: row.resetsAt?.getTime() ?? null,
        scopeKey: row.scopeKey,
        severity: row.severity ?? undefined,
        utilization: row.utilization,
      })),
    );
  };

  /**
   * The full reading series since `since`, oldest first — the burn-down /
   * usage-calendar read model. Same plain-number mapping as
   * `listLatestReadings`.
   */
  listSnapshotSeries = async (accountId: string, since: Date): Promise<QuotaLimitReading[]> => {
    const rows = await this.snapshots.listRange(accountId, since);

    return rows.map((row) => ({
      ...readQuotaWindowMetadata(row.raw),
      capturedAt: row.capturedAt.getTime(),
      isActive: row.isActive ?? undefined,
      limitType: row.limitType,
      resetsAt: row.resetsAt?.getTime() ?? null,
      scopeKey: row.scopeKey,
      severity: row.severity ?? undefined,
      utilization: row.utilization,
    }));
  };

  /**
   * Per-turn spend since `since`, oldest first — the token/cost half of the
   * usage calendar. Returned as flat turns rather than pre-bucketed days: the
   * calendar groups by the *viewer's* local day, which the server cannot know.
   */
  listUsageTurns = async (accountId: string, since: Date): Promise<QuotaUsageTurn[]> => {
    const rows = await this.ledger.listSince(accountId, since);

    return rows.map((row) => ({
      cost: row.costUsd == null ? null : Number(row.costUsd),
      model: row.model,
      occurredAt: row.occurredAt.getTime(),
      tokens:
        (row.inputTokens ?? 0) +
        (row.outputTokens ?? 0) +
        (row.cacheReadTokens ?? 0) +
        (row.cacheWriteTokens ?? 0) +
        (row.reasoningTokens ?? 0),
    }));
  };

  /**
   * Agent runs still in flight on an account. Only runs that billed it within
   * the last few hours count: an operation left `running` by a crashed client
   * would otherwise stay listed forever.
   */
  listActiveRuns = async (accountId: string, now: number = Date.now()) => {
    const rows = await this.ledger.listActiveRuns(accountId, new Date(now - ACTIVE_RUN_WINDOW_MS));

    return rows.map((row) => ({
      ...row,
      lastTurnAt: row.lastTurnAt.getTime(),
      startedAt: row.startedAt?.getTime() ?? null,
    }));
  };

  /** Build the LB load view for a set of accounts from their latest readings. */
  resolveAccountLoads = async (
    accountIds: string[],
    now: number = Date.now(),
  ): Promise<AccountLoadView[]> => {
    const accounts = await this.accounts.list();
    const byId = new Map(accounts.map((a) => [a.id, a]));

    // An id the caller cannot see (another member's private account) gets no
    // load view: its readings inherit the account's visibility.
    return Promise.all(
      accountIds
        .filter((accountId) => byId.has(accountId))
        .map(async (accountId) => {
          const account = byId.get(accountId);
          const buckets = await this.listLatestReadings(accountId);
          const scopedWeeklyUtil: Record<string, number> = {};
          const scopedWeeklyResetsAt: Record<string, number | null> = {};
          let sessionUtil: number | undefined;
          let sessionResetsAt: number | null = null;
          let weeklyUtil: number | undefined;
          let weeklyResetsAt: number | null = null;
          let rateLimitedUntil: number | null = null;

          for (const b of buckets) {
            // A reading whose window has rolled over describes spend that has
            // since refilled; counting it would keep an account benched long
            // after its quota came back.
            const utilization = currentUtilization(b, now);

            if (isSessionLimit(b)) {
              sessionUtil = utilization;
              sessionResetsAt = b.resetsAt ?? null;
              // `utilization` is already 0 once the window rolled over, so a
              // stale 100% cannot bench the account past its own reset.
              if (utilization >= 100 && b.resetsAt) rateLimitedUntil = b.resetsAt;
            } else if (isScopedWeeklyLimit(b)) {
              scopedWeeklyUtil[b.scopeKey] = utilization;
              scopedWeeklyResetsAt[b.scopeKey] = b.resetsAt ?? null;
            } else if (
              isWeeklyAllLimit(b) &&
              (weeklyUtil === undefined || utilization >= weeklyUtil)
            ) {
              // The fullest weekly window decides when the account frees up.
              weeklyUtil = utilization;
              weeklyResetsAt = b.resetsAt ?? null;
            }
          }

          const calibration = await this.calibrations.latest(accountId, 'weekly_all');

          return {
            accountId,
            capacityUsd: calibration ? Number(calibration.capacityUsd) : undefined,
            enabled: account?.enabled ?? true,
            label: account?.label ?? null,
            priority: 0,
            rateLimitedUntil,
            scopedWeeklyResetsAt,
            scopedWeeklyUtil,
            sessionResetsAt,
            sessionUtil,
            weeklyResetsAt,
            weeklyUtil,
          } satisfies AccountLoadView;
        }),
    );
  };

  /** `devices.id` of a device known by its gateway id; see `resolveDeviceRowId`. */
  resolveDeviceRowId = (gatewayDeviceId?: string): Promise<string | undefined> =>
    resolveDeviceRowId(this.devices, this.workspaceId, gatewayDeviceId);

  /** Read-only authorization check for an account via visibility or device/agent access. */
  canReadAccount = (accountId: string, scope?: QuotaReadScope): Promise<boolean> =>
    canReadQuotaAccount(this.readAccessDeps(), accountId, scope);

  /** Resolve a read-only account handle for a provider via visibility or device/agent access. */
  resolveReadableAccount = (
    params: QuotaReadScope & { externalAccountId?: string; provider: string },
  ): Promise<ReadableQuotaAccount | null> =>
    resolveReadableQuotaAccount(this.readAccessDeps(), params);

  private readAccessDeps = () => ({
    accounts: this.accounts,
    bindings: this.bindings,
    db: this.db,
    deviceBindings: this.deviceBindings,
    devices: this.devices,
    logins: this.logins,
    userId: this.userId,
    workspaceId: this.workspaceId,
  });

  /**
   * Pick the account an agent should run on, in this order:
   *
   * 1. the agent's account choice on the run's device (`deviceId`);
   * 2. the agent-wide pin, unless the caller says it cannot run it here
   *    (`runnableExternalAccountIds`) — such a pin was picked on another
   *    machine, so this one balances instead of failing on it;
   * 3. the pool, ranked weekly-headroom-first, scope-aware.
   *
   * Returns the credential pointer alongside so the spawn side can act on the
   * choice (set `CLAUDE_CONFIG_DIR` for a config-dir profile, leave the default
   * login for keychain) without a second round-trip.
   */
  selectForAgent = async (
    agentId: string,
    options: SelectAccountOptions = {},
  ): Promise<{
    accountId: string;
    credentialMode: string;
    credentialRef: QuotaAccountCredentialRef | null;
    externalAccountId: string | null;
    pinScope?: AccountPinScope;
    reason: 'pinned' | 'balanced';
  } | null> => {
    const chosen = await this.selectAccountId(agentId, options);
    if (!chosen) return null;

    const account = await this.accounts.findById(chosen.accountId);
    if (!account) return null;

    return {
      accountId: account.id,
      credentialMode: account.credentialMode,
      credentialRef: account.credentialRef ?? null,
      externalAccountId: account.externalAccountId ?? null,
      ...(chosen.pinScope && { pinScope: chosen.pinScope }),
      reason: chosen.reason,
    };
  };

  /** The account an agent is set to use on one device; `null` = Auto there. */
  getDeviceAccount = async (agentId: string, deviceId: string): Promise<string | null> =>
    (await this.deviceBindings.find(agentId, deviceId))?.accountId ?? null;

  /**
   * Set (or clear, with `null`) the account an agent uses on one device.
   *
   * An agent-wide pin left over from before choices were per device is first
   * handed to every device that holds a login for it, then demoted to the
   * pool: from here on each device keeps its own choice, so changing this
   * device neither moves the others nor stays overridden by the old pin.
   *
   * Throws `AccountNotSignedInOnDeviceError` when the device holds no recorded
   * login for the account. Retiring the legacy pin and the choice commit
   * together, so a rejected choice leaves every device's routing as it was.
   */
  setDeviceAccount = async (
    agentId: string,
    deviceId: string,
    accountId: string | null,
  ): Promise<void> => {
    try {
      await this.db.transaction(async (tx) => {
        const scoped = new AgentQuotaService(tx as LobeChatDatabase, this.userId, this.workspaceId);
        await scoped.retireAgentPin(agentId);

        if (accountId) await scoped.deviceBindings.set(agentId, deviceId, accountId);
        else await scoped.deviceBindings.clear(agentId, deviceId);
      });
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new AccountNotSignedInOnDeviceError();
      throw error;
    }
  };

  /**
   * Replace the logins recorded for one provider on a device with the ones it
   * reports now. Accounts it no longer lists lose their login there, and with
   * it any device account choice made on them (FK cascade). Accounts without
   * a row in this scope are ignored: ingestion creates them first.
   */
  syncDeviceLogins = async (
    deviceId: string,
    provider: string,
    externalAccountIds: string[],
  ): Promise<void> => {
    const accounts = (await this.accounts.list()).filter((a) => a.provider === provider);
    const present = new Set(externalAccountIds);
    const signedInIds = new Set(
      accounts
        .filter((a) => a.externalAccountId && present.has(a.externalAccountId))
        .map((a) => a.id),
    );

    await pMap([...signedInIds], (accountId) => this.logins.record(accountId, deviceId), {
      concurrency: 8,
    });

    const providerIds = new Set(accounts.map((a) => a.id));
    const recorded = await this.logins.listByDevice(deviceId);
    await this.logins.removeOnDevice(
      deviceId,
      recorded
        .map((login) => login.accountId)
        .filter((id) => providerIds.has(id) && !signedInIds.has(id)),
    );
  };

  /**
   * The account choice for a run on an execution device, which picks the
   * login itself (only it knows which accounts it is signed in to): the pin,
   * or the whole eligible pool best-first. `null` = no routing, and the device
   * spawns on its default login as before. Which accounts count is
   * `planDeviceAccounts`; this only ranks them.
   */
  planDeviceRouting = async (
    agentId: string,
    options: Pick<SelectAccountOptions, 'deviceId' | 'modelScope' | 'now' | 'provider'> = {},
  ): Promise<ClaudeCodeAccountRouting | null> =>
    (await this.planDeviceRun(agentId, options))?.routing ?? null;

  planDeviceRun = async (
    agentId: string,
    options: Pick<SelectAccountOptions, 'deviceId' | 'modelScope' | 'now' | 'provider'> = {},
  ): Promise<DeviceRunPlan | null> => {
    const plan = await this.planDeviceAccounts(agentId, options);
    if (!plan) return null;
    const now = options.now ?? Date.now();
    if (plan.mode === 'pinned') {
      const [load] = await this.resolveAccountLoads([plan.pin.id], now);
      const headroom = headroomOf(load);
      return {
        accountIds: [plan.pin.id],
        ...(headroom && { headroom }),
        routing: { candidates: [plan.pin.routed], mode: 'pinned' },
        skipped: [],
      };
    }

    const loads = await this.poolLoads(plan.pool, now);
    const accountById = new Map(plan.pool.map(({ account }) => [account.id, account]));
    const ranked = rankAccounts(loads, { modelScope: options.modelScope, now });
    const accounts = ranked.flatMap((load) => accountById.get(load.accountId) ?? []);
    const elsewhere = plan.pinnedElsewhere;
    if (
      elsewhere &&
      !accounts.some((a) => a.routed.externalAccountId === elsewhere.routed.externalAccountId)
    )
      accounts.unshift(elsewhere);

    const rankedIds = new Set(ranked.map((load) => load.accountId));
    const skipped: RunAccountSkip[] = plan.pool
      .filter(({ account }) => !rankedIds.has(account.id))
      .map(({ account }) => ({ accountId: account.id, reason: 'exhausted' }));

    return {
      accountIds: accounts.map((a) => a.id),
      routing:
        accounts.length > 0
          ? { candidates: accounts.map((a) => a.routed), mode: 'balanced' }
          : null,
      skipped,
    };
  };

  /**
   * Whether a run of `agentId` would find quota on `deviceId`, judged on the
   * accounts `planDeviceAccounts` routes it to — the same ones the dispatcher
   * uses, so presence cannot read "idle" while every run lands on a spent
   * account.
   *
   * Auto mode is judged on the whole candidate list the dispatcher sends, not
   * narrowed to the logins recorded for the device: that record is no
   * inventory. Only a desktop syncs its own full set; a remote device has
   * just the accounts sampled there, and an emptied set reads like one never
   * reported. Which candidate the device can sign in with stays its call.
   */
  resolveAgentAvailability = async (
    agentId: string,
    options: Pick<SelectAccountOptions, 'deviceId' | 'modelScope' | 'now' | 'provider'> = {},
  ): Promise<QuotaAgentAvailability> => {
    const plan = await this.planDeviceAccounts(agentId, options);
    if (!plan) return this.resolveDefaultLoginAvailability(options);

    // A pin is sent to the device whatever the account's state, so its quota
    // decides; a disabled pool account is out of the rotation the dispatcher
    // ranks (`rankAccounts` drops it).
    const pins = new Set(
      plan.mode === 'pinned'
        ? [plan.pin.id]
        : plan.pinnedElsewhere
          ? [plan.pinnedElsewhere.id]
          : [],
    );
    const candidateIds = [
      ...new Set([
        ...pins,
        ...(plan.mode === 'balanced' ? plan.pool.map(({ account }) => account.id) : []),
      ]),
    ];

    const now = options.now ?? Date.now();
    const loads = (await this.resolveAccountLoads(candidateIds, now))
      .map((load) => (pins.has(load.accountId) ? { ...load, enabled: true } : load))
      .filter((load) => load.enabled);
    // Every account in the rotation is disabled: the dispatcher routes
    // nothing and the device's default login runs.
    if (loads.length === 0) return this.resolveDefaultLoginAvailability(options, plan.mode);

    const { available, resetsAt } = summarizeAvailability(loads, {
      modelScope: options.modelScope,
      now,
    });

    return {
      accountIds: loads.map((load) => load.accountId),
      mode: plan.mode,
      status: available ? 'available' : 'exhausted',
      ...(resetsAt !== undefined && { resetsAt }),
    };
  };

  /**
   * Quota of the login a device runs on when the dispatcher routes nothing:
   * the device's default login. A device reports its logins every 15 minutes
   * (`ClaudeLoginReporter`) but not which one is the default, so it is known
   * only when the device holds exactly one fresh login of the provider, as a
   * CLI device always does. With none, or with several (desktop profiles),
   * the run's account is unknown and stays `untracked`.
   */
  private resolveDefaultLoginAvailability = async (
    options: Pick<SelectAccountOptions, 'deviceId' | 'modelScope' | 'now' | 'provider'>,
    mode?: QuotaAgentAvailability['mode'],
  ): Promise<QuotaAgentAvailability> => {
    const untracked: QuotaAgentAvailability = {
      accountIds: [],
      ...(mode && { mode }),
      status: 'untracked',
    };
    if (!options.deviceId || !options.provider) return untracked;

    const now = options.now ?? Date.now();
    const providerById = new Map((await this.accounts.list()).map((a) => [a.id, a.provider]));
    const logins = (await this.logins.listFreshByDevice(options.deviceId, now)).filter(
      (login) => providerById.get(login.accountId) === options.provider,
    );
    if (logins.length !== 1) return untracked;

    // The default login runs whatever the account's rotation state.
    const loads = (await this.resolveAccountLoads([logins[0].accountId], now)).map((load) => ({
      ...load,
      enabled: true,
    }));
    if (loads.length === 0) return untracked;

    const { available, resetsAt } = summarizeAvailability(loads, {
      modelScope: options.modelScope,
      now,
    });
    return {
      accountIds: [logins[0].accountId],
      mode: 'default',
      status: available ? 'available' : 'exhausted',
      ...(resetsAt !== undefined && { resetsAt }),
    };
  };

  /**
   * The accounts a run of `agentId` on `deviceId` may use, before quota is
   * weighed. The dispatcher (`planDeviceRouting`) and the availability read
   * (`resolveAgentAvailability`) both start here, so they cannot disagree:
   *
   * 1. the device's own account choice, strict;
   * 2. a legacy agent-wide pin, strict where its login is recorded (or with no
   *    device named); elsewhere it was picked on another machine, so it
   *    becomes the first Auto candidate and the device falls through to
   *    the pool;
   * 3. the pool.
   *
   * Only `referenced` accounts map to a device login; a pin on any other
   * account keeps the default login, as on the desktop (`null`).
   */
  private planDeviceAccounts = async (
    agentId: string,
    options: Pick<SelectAccountOptions, 'deviceId' | 'provider'>,
  ): Promise<DeviceAccountPlan | null> => {
    const bindings = await this.enabledBindings(agentId, options.provider);
    const accounts = new Map((await this.accounts.list()).map((a) => [a.id, a]));
    const routable = (accountId: string): RoutableAccount | undefined => {
      const account = accounts.get(accountId);
      if (account?.credentialMode !== QuotaCredentialMode.referenced) return;
      if (!account.externalAccountId) return;
      const name = account.label || account.email;
      return {
        id: accountId,
        routed: { externalAccountId: account.externalAccountId, ...(name ? { name } : {}) },
      };
    };

    const deviceChoice = await this.deviceChoiceOf(agentId, bindings, options.deviceId);
    if (deviceChoice) {
      const pin = routable(deviceChoice);
      return pin ? { mode: 'pinned', pin } : null;
    }

    const pinned = bindings.find((b) => b.role === QuotaBindingRole.pinned);
    let pinnedElsewhere: RoutableAccount | undefined;
    if (pinned) {
      const pin = routable(pinned.accountId);
      if (!pin) return null;
      const strict =
        !options.deviceId ||
        (await this.logins.listByAccount(pinned.accountId)).some(
          (login) => login.deviceId === options.deviceId,
        );
      if (strict) return { mode: 'pinned', pin };
      pinnedElsewhere = pin;
    }

    const pool = bindings
      .filter((b) => b.role === QuotaBindingRole.pool)
      .flatMap((b) => {
        const account = routable(b.accountId);
        return account ? [{ account, priority: b.priority }] : [];
      });
    if (pool.length === 0 && !pinnedElsewhere) return null;

    return { mode: 'balanced', pinnedElsewhere, pool };
  };

  /** Load views of a plan's pool, carrying each binding's priority. */
  private poolLoads = async (
    pool: Extract<DeviceAccountPlan, { mode: 'balanced' }>['pool'],
    now: number,
  ) => {
    if (pool.length === 0) return [];
    const priorityById = new Map(pool.map(({ account, priority }) => [account.id, priority]));
    const loads = await this.resolveAccountLoads(
      pool.map(({ account }) => account.id),
      now,
    );
    return loads.map((l) => ({ ...l, priority: priorityById.get(l.accountId) ?? 0 }));
  };

  /**
   * The account the agent's choice on `deviceId` names, while it is still in
   * the agent's rotation (an account since dropped or disabled no longer
   * counts). `bindings` are the agent's enabled bindings for the provider.
   */
  private deviceChoiceOf = async (
    agentId: string,
    bindings: { accountId: string; role: string }[],
    deviceId?: string,
  ): Promise<string | undefined> => {
    if (!deviceId) return;
    const choice = await this.deviceBindings.find(agentId, deviceId);
    if (!choice) return;
    const usable = bindings.some(
      (b) => b.accountId === choice.accountId && b.role !== QuotaBindingRole.disabled,
    );
    return usable ? choice.accountId : undefined;
  };

  /** Move a legacy agent-wide pin onto the devices that can run it, then demote it. */
  private retireAgentPin = async (agentId: string) => {
    const pinned = (await this.bindings.listByAgent(agentId)).find(
      (b) => b.role === QuotaBindingRole.pinned,
    );
    if (!pinned) return;

    // Insert-if-absent rather than reading the choices first: another device's
    // first choice may commit concurrently, and the handed-down pin must not
    // replace it.
    const logins = await this.logins.listAllByAccount(pinned.accountId);
    await pMap(
      logins,
      (login) => this.deviceBindings.setIfAbsent(agentId, login.deviceId, pinned.accountId),
      { concurrency: 8 },
    );
    await this.bindings.upsert({
      accountId: pinned.accountId,
      agentId,
      enabled: pinned.enabled,
      priority: pinned.priority,
      role: QuotaBindingRole.pool,
      weight: pinned.weight,
    });
  };

  /**
   * The agent's enabled bindings. Bindings are written provider-blind; a
   * caller that names its provider must never be routed onto another
   * provider's account, pinned or pooled.
   */
  private enabledBindings = async (agentId: string, provider?: string) => {
    const bindings = (await this.bindings.listByAgent(agentId)).filter((b) => b.enabled);
    if (!provider) return bindings;

    // One read of the caller's accounts rather than a lookup per binding.
    const providerById = new Map((await this.accounts.list()).map((a) => [a.id, a.provider]));
    return bindings.filter((binding) => providerById.get(binding.accountId) === provider);
  };

  private selectAccountId = async (
    agentId: string,
    options: SelectAccountOptions,
  ): Promise<{
    accountId: string;
    pinScope?: AccountPinScope;
    reason: 'pinned' | 'balanced';
  } | null> => {
    const bindings = await this.enabledBindings(agentId, options.provider);

    // The device's own choice is returned even when the caller cannot run it:
    // the caller must say so rather than quietly run another account.
    const deviceChoice = await this.deviceChoiceOf(agentId, bindings, options.deviceId);
    if (deviceChoice) return { accountId: deviceChoice, pinScope: 'device', reason: 'pinned' };

    let canRun = (_accountId: string) => true;
    if (options.runnableExternalAccountIds) {
      const runnable = new Set(options.runnableExternalAccountIds);
      // One read of the caller's accounts rather than a lookup per binding.
      const externalIdById = new Map(
        (await this.accounts.list()).map((account) => [account.id, account.externalAccountId]),
      );
      canRun = (accountId) => {
        const externalId = externalIdById.get(accountId);
        return !!externalId && runnable.has(externalId);
      };
    }

    // A legacy agent-wide pin the caller cannot run was picked on another
    // machine: balance here instead of failing on it.
    const pinned = bindings.find((b) => b.role === QuotaBindingRole.pinned);
    if (pinned && canRun(pinned.accountId))
      return { accountId: pinned.accountId, pinScope: 'agent', reason: 'pinned' };

    // Auto mode may only land on an account the caller can actually run.
    const pool = bindings.filter((b) => b.role === QuotaBindingRole.pool && canRun(b.accountId));
    if (pool.length === 0) return null;

    const now = options.now ?? Date.now();
    const loads = await this.resolveAccountLoads(
      pool.map((b) => b.accountId),
      now,
    );
    const priorityById = new Map(pool.map((b) => [b.accountId, b.priority]));
    const withPriority = loads.map((l) => ({ ...l, priority: priorityById.get(l.accountId) ?? 0 }));

    const chosen = selectAccount(withPriority, { modelScope: options.modelScope, now });
    return chosen ? { accountId: chosen.accountId, reason: 'balanced' } : null;
  };
}
