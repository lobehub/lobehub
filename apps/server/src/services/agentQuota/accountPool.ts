import {
  rankAccounts,
  type RoutedSubscriptionAccount,
  summarizeAvailability,
} from '@lobechat/heterogeneous-agents/quota';
import type {
  AccountPoolAccountStatus,
  AccountPoolDevice,
  AccountPoolSkipReason,
  AccountPoolStatus,
  AccountPoolUnavailableReason,
  DeviceClient,
} from '@lobechat/types';
import { CODEX_ACCOUNT_ROUTING_RUNTIME } from '@lobechat/types';
import { baseDeviceName, labelDevices } from '@lobechat/utils/deviceLabel';
import pMap from 'p-map';

import { AgentAccountPoolModel } from '@/database/models/agentAccountPool';
import type { SafeAccount } from '@/database/models/agentQuota';
import {
  AgentProviderAccountLoginModel,
  AgentProviderAccountModel,
} from '@/database/models/agentQuota';
import { DeviceModel } from '@/database/models/device';
import type { LobeChatDatabase } from '@/database/type';
import { QuotaCredentialMode } from '@/database/types/agentQuota';
import { probeAgentRunRuntimes } from '@/server/services/aiAgent/pipeline/codexDeviceRuntime';
import { deviceGateway } from '@/server/services/deviceGateway';
import {
  findWakeableManagedDevices,
  type ManagedDeviceTarget,
} from '@/server/services/deviceGateway/managedDeviceWake';

import { AgentQuotaService } from './index';

/** Where a pool run goes: the account and a device signed in to it. */
export interface PoolAssignment {
  accountId: string;
  /**
   * The client connection the run must go to, when the pool checked that
   * connection can route the account (a Codex pool); otherwise the gateway's
   * own order picks it.
   */
  clientKinds?: DeviceClient[];
  /** Gateway device id of the device the run is dispatched to. */
  deviceId: string;
  poolId: string;
  /** What the device is told to sign in with. */
  routed: RoutedSubscriptionAccount;
  /**
   * Set when `deviceId` is a managed cloud device that is asleep: the run
   * wakes it and waits for it to connect before dispatching.
   */
  wake?: ManagedDeviceTarget;
}

export type PoolScheduleResult =
  | { assignment: PoolAssignment; ok: true }
  | {
      ok: false;
      poolId: string;
      reason: AccountPoolUnavailableReason;
      /** When `exhausted`: the earliest moment an account comes back (ms epoch). */
      resetsAt?: number;
    };

interface ScheduleOptions {
  modelScope?: string;
  now?: number;
  /**
   * Gateway id of the device the conversation already runs on. While an
   * account signed in there can still take the run, the run stays there: its
   * working directory and CLI session only exist on that machine. It moves
   * only once that account is spent, paused or its device is offline.
   */
  preferDeviceId?: string;
}

interface ScheduleRunOptions extends ScheduleOptions {
  /** The agent's type: a pool only runs agents of the provider its accounts belong to. */
  provider?: string;
}

const accountName = (account: SafeAccount) => account.label || account.email || null;

/**
 * How long one device's capability read may take before it counts as
 * unanswered. A client with a cold runtime cache answers only after its own
 * native Codex probe (`lh connect` up to 6 s, the desktop app's bundled CLI up
 * to 9 s), so the deadline covers that budget; reads run in parallel.
 */
const CAPABILITY_PROBE_TIMEOUT_MS = 12_000;
/** Capability reads in flight at once: one gateway round-trip per online device. */
const CAPABILITY_PROBE_CONCURRENCY = 8;

/**
 * How many times the gateway's online-device list is read before the pool
 * gives up on it. A failed read must not read as "every device is offline".
 */
const DEVICE_LIST_ATTEMPTS = 2;

/**
 * Whether a device can take a pool run, as far as its client is concerned:
 * `unknown` when it did not answer, which reads as offline; `outdated` when it
 * answered without the capability (including clients that predate the field).
 */
type DeviceRouting =
  { clientKinds?: DeviceClient[]; kind: 'eligible' } | { kind: 'outdated' } | { kind: 'unknown' };

/**
 * Providers whose devices hold one login and only check the routed account
 * against it: a client too old to check would run on whichever account it is
 * signed in to, so the pool only uses devices advertising the capability.
 */
const REQUIRED_RUNTIME: Partial<Record<string, string>> = {
  codex: CODEX_ACCOUNT_ROUTING_RUNTIME,
};

/**
 * Schedules runs of agents bound to an account pool. The order is inverted
 * from a device-bound agent: first the pool account the load balancer ranks
 * best (weekly headroom, model-scoped weekly, 5-hour window, rate limit, then
 * pool priority), then an online device that holds a login for it. An account
 * whose devices are all offline is skipped for the next one.
 *
 * When no account has an online device, the best-ranked account signed in on
 * an asleep managed cloud device takes the run: that device is woken, the same
 * way a run bound to it directly wakes it. Managed devices sleep when idle, so
 * without this an account whose only device is one would be unusable whenever
 * it sleeps.
 *
 * Only devices the caller may dispatch to count: the workspace's visible
 * devices in a workspace, the caller's own devices in personal scope.
 */
export class AgentAccountPoolService {
  private accounts: AgentProviderAccountModel;
  private db: LobeChatDatabase;
  private devices: DeviceModel;
  private logins: AgentProviderAccountLoginModel;
  private pools: AgentAccountPoolModel;
  private quota: AgentQuotaService;
  private userId: string;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.accounts = new AgentProviderAccountModel(db, userId, workspaceId);
    this.devices = new DeviceModel(db, userId, workspaceId);
    this.logins = new AgentProviderAccountLoginModel(db, userId, workspaceId);
    this.pools = new AgentAccountPoolModel(db, userId, workspaceId);
    this.quota = new AgentQuotaService(db, userId, workspaceId);
  }

  /** Pick the account and device for the next run of an agent bound to `poolId`. */
  schedule = async (
    poolId: string,
    { provider, ...options }: ScheduleRunOptions = {},
  ): Promise<PoolScheduleResult> => {
    if (provider) {
      const pool = await this.pools.findById(poolId);
      if (!pool) return { ok: false, poolId, reason: 'not-found' };
      if (pool.provider !== provider) return { ok: false, poolId, reason: 'provider-mismatch' };
    }
    const computed = await this.computeStatus(poolId, options);
    if (!computed) return { ok: false, poolId, reason: 'not-found' };
    const { gatewayFailed, routing, status, wake } = computed;
    if (status.next) {
      const routed = await this.routedOf(status.next.accountId);
      const target = routing.get(status.next.deviceId);
      const clientKinds = target?.kind === 'eligible' ? target.clientKinds : undefined;
      if (routed)
        return {
          assignment: {
            ...status.next,
            ...(clientKinds && { clientKinds }),
            poolId,
            routed,
            ...(wake && { wake }),
          },
          ok: true,
        };
    }
    // The gateway never said which devices are online: "offline" would be a guess.
    if (gatewayFailed) return { ok: false, poolId, reason: 'error' };

    const reasons = new Set(status.accounts.map((a) => a.skipReason));
    // Accounts with quota are only online on clients too old to route them.
    if (reasons.has('outdated') && !reasons.has('offline'))
      return { ok: false, poolId, reason: 'outdated' };
    // An account with quota but no machine online to run it on.
    if (reasons.has('offline') || reasons.has('no-device'))
      return { ok: false, poolId, reason: 'offline' };
    if (!reasons.has('exhausted')) return { ok: false, poolId, reason: 'empty' };
    return {
      ok: false,
      poolId,
      reason: 'exhausted',
      ...(status.resetsAt !== undefined && { resetsAt: status.resetsAt }),
    };
  };

  /**
   * Every account of the pool in the order the scheduler tries them, with the
   * devices it is signed in on and why it would be skipped. `null` when the
   * pool is outside the caller's scope.
   */
  getStatus = async (
    poolId: string,
    options: ScheduleOptions = {},
  ): Promise<AccountPoolStatus | null> =>
    (await this.computeStatus(poolId, options))?.status ?? null;

  /**
   * `getStatus`, plus what each online device's client can route, the asleep
   * managed device to wake for the picked account, and whether the gateway's
   * online list could not be read.
   */
  private computeStatus = async (
    poolId: string,
    options: ScheduleOptions,
  ): Promise<{
    gatewayFailed: boolean;
    routing: Map<string, DeviceRouting>;
    status: AccountPoolStatus;
    wake?: ManagedDeviceTarget;
  } | null> => {
    const pool = await this.pools.findById(poolId);
    if (!pool) return null;
    const now = options.now ?? Date.now();

    const accountsById = new Map((await this.accounts.list()).map((a) => [a.id, a]));
    // Only accounts a device can sign in with: a pool member the caller cannot
    // see (since made private) or one without a device login is not runnable.
    const members = pool.members.filter((m) => {
      const account = accountsById.get(m.accountId);
      if (!account || account.provider !== pool.provider) return false;
      if (this.workspaceId && account.visibility !== 'public') return false;
      return true;
    });

    const [loads, { byAccount: devicesByAccount, gatewayFailed, onlineIds }] = await Promise.all([
      this.quota.resolveAccountLoads(
        members.map((m) => m.accountId),
        now,
      ),
      this.devicesByAccount(members.map((m) => m.accountId)),
    ]);
    const memberById = new Map(members.map((m) => [m.accountId, m]));
    const withPriority = loads.map((load) => ({
      ...load,
      enabled:
        load.enabled &&
        !memberById.get(load.accountId)?.paused &&
        accountsById.get(load.accountId)?.credentialMode === QuotaCredentialMode.referenced &&
        !!accountsById.get(load.accountId)?.externalAccountId,
      priority: memberById.get(load.accountId)?.priority ?? 0,
    }));

    const ranked = rankAccounts(withPriority, { modelScope: options.modelScope, now });
    const rankedIndex = new Map(ranked.map((l, index) => [l.accountId, index]));

    let next: AccountPoolStatus['next'];
    let rank = 0;
    const rankOf = new Map<string, number>();
    const skipOf = new Map<string, AccountPoolSkipReason>();
    const runnable: { accountId: string; deviceId: string }[] = [];
    const routing = await this.probeDevices(
      REQUIRED_RUNTIME[pool.provider],
      ranked.flatMap((load) => devicesByAccount.get(load.accountId) ?? []),
    );
    const usable = (device: AccountPoolDevice) =>
      device.online &&
      routing.get(device.deviceId)?.kind !== 'outdated' &&
      routing.get(device.deviceId)?.kind !== 'unknown';
    for (const load of ranked) {
      const devices = devicesByAccount.get(load.accountId) ?? [];
      const online = devices.find(usable);
      if (!online) {
        // Online, but only on clients that cannot route the account.
        const outdated = devices.some(
          (d) => d.online && routing.get(d.deviceId)?.kind === 'outdated',
        );
        skipOf.set(
          load.accountId,
          outdated ? 'outdated' : devices.length > 0 ? 'offline' : 'no-device',
        );
        continue;
      }
      rankOf.set(load.accountId, rank);
      rank += 1;
      // The conversation's own machine wins while one of its accounts can run.
      const preferred =
        options.preferDeviceId &&
        devices.find((d) => usable(d) && d.deviceId === options.preferDeviceId);
      runnable.push({ accountId: load.accountId, deviceId: (preferred || online).deviceId });
      if (preferred && !next) next = { accountId: load.accountId, deviceId: preferred.deviceId };
    }
    next ??= runnable[0];

    // Nothing online: wake an asleep managed device of the best account that has one.
    let wake: ManagedDeviceTarget | undefined;
    if (!next && !gatewayFailed && !REQUIRED_RUNTIME[pool.provider]) {
      const picked = await this.pickWakeable(
        ranked
          .filter((load) => skipOf.get(load.accountId) === 'offline')
          .map((load) => ({
            accountId: load.accountId,
            devices: devicesByAccount.get(load.accountId) ?? [],
          })),
        onlineIds,
        options.preferDeviceId,
      );
      if (picked) {
        next = { accountId: picked.accountId, deviceId: picked.target.deviceId };
        wake = picked.target;
        skipOf.delete(picked.accountId);
        rankOf.set(picked.accountId, 0);
      }
    }
    // The picked account leads the order the view shows.
    if (next && rankOf.get(next.accountId) !== 0) {
      const picked = rankOf.get(next.accountId)!;
      for (const [accountId, value] of rankOf) if (value < picked) rankOf.set(accountId, value + 1);
      rankOf.set(next.accountId, 0);
    }
    for (const load of withPriority) {
      if (rankedIndex.has(load.accountId)) continue;
      const member = memberById.get(load.accountId);
      skipOf.set(
        load.accountId,
        member?.paused ? 'paused' : load.enabled ? 'exhausted' : 'disabled',
      );
    }

    // Runnable accounts in scheduler order, then benched-but-ranked ones, then
    // the rest by pool priority.
    const order = (accountId: string) =>
      rankOf.get(accountId) ??
      (rankedIndex.has(accountId)
        ? 1000 + rankedIndex.get(accountId)!
        : 2000 + (memberById.get(accountId)?.priority ?? 0));

    const accounts: AccountPoolAccountStatus[] = withPriority
      .map((load) => {
        const account = accountsById.get(load.accountId)!;
        const member = memberById.get(load.accountId)!;
        return {
          accountId: load.accountId,
          devices: devicesByAccount.get(load.accountId) ?? [],
          name: accountName(account),
          paused: member.paused,
          priority: member.priority,
          ...(rankOf.has(load.accountId) && { rank: rankOf.get(load.accountId) }),
          sessionResetsAt: load.sessionResetsAt ?? null,
          sessionUtil: load.sessionUtil ?? 0,
          ...(skipOf.has(load.accountId) && { skipReason: skipOf.get(load.accountId) }),
          weeklyResetsAt: load.weeklyResetsAt ?? null,
          weeklyUtil: load.weeklyUtil ?? 0,
        };
      })
      .sort((a, b) => order(a.accountId) - order(b.accountId));

    if (next) return { gatewayFailed, routing, status: { accounts, next }, ...(wake && { wake }) };

    // Nothing runnable: when every account with a device is only benched by
    // its limits, say when the first one comes back.
    const { resetsAt } = summarizeAvailability(
      withPriority.filter((l) => (devicesByAccount.get(l.accountId) ?? []).length > 0),
      { modelScope: options.modelScope, now },
    );
    return {
      gatewayFailed,
      routing,
      status: { accounts, ...(resetsAt !== undefined && { resetsAt }) },
    };
  };

  /**
   * The first of `candidates` (in the order given) signed in on an offline
   * managed cloud device that can be woken. The conversation's own device
   * wins while one of the candidates can use it, as for an online pick.
   */
  private pickWakeable = async (
    candidates: { accountId: string; devices: AccountPoolDevice[] }[],
    onlineIds: Set<string>,
    preferDeviceId?: string,
  ): Promise<{ accountId: string; target: ManagedDeviceTarget } | undefined> => {
    const deviceIds = candidates.flatMap(({ devices }) =>
      devices.filter((d) => !d.online).map((d) => d.deviceId),
    );
    if (deviceIds.length === 0) return;
    const wakeable = new Map(
      (
        await findWakeableManagedDevices(
          { db: this.db, userId: this.userId, workspaceId: this.workspaceId },
          deviceIds,
          [...onlineIds],
        )
      ).map((target) => [target.deviceId, target]),
    );
    if (wakeable.size === 0) return;

    if (preferDeviceId && wakeable.has(preferDeviceId)) {
      const preferred = candidates.find(({ devices }) =>
        devices.some((d) => d.deviceId === preferDeviceId),
      );
      if (preferred)
        return { accountId: preferred.accountId, target: wakeable.get(preferDeviceId)! };
    }
    for (const { accountId, devices } of candidates) {
      const device = devices.find((d) => wakeable.has(d.deviceId));
      if (device) return { accountId, target: wakeable.get(device.deviceId)! };
    }
    return;
  };

  /**
   * The gateway ids of the caller's online devices, read again once on a
   * failure. `undefined` when no read succeeded.
   */
  private readOnlineDeviceIds = async (): Promise<Set<string> | undefined> => {
    for (let attempt = 1; attempt <= DEVICE_LIST_ATTEMPTS; attempt += 1) {
      try {
        const list = await deviceGateway.queryDeviceList(this.userId, this.workspaceId);
        return new Set(list.map((d) => d.deviceId));
      } catch (error) {
        console.warn('[AccountPool] device gateway list failed', {
          attempt,
          error: error instanceof Error ? error.message : String(error),
          workspaceId: this.workspaceId,
        });
      }
    }
    return;
  };

  /**
   * The devices each account is signed in on that the caller may dispatch to,
   * the online ones among all of them, and whether the online list could not
   * be read (every device then reads offline, which is not what it is).
   */
  private devicesByAccount = async (
    accountIds: string[],
  ): Promise<{
    byAccount: Map<string, AccountPoolDevice[]>;
    gatewayFailed: boolean;
    onlineIds: Set<string>;
  }> => {
    const result = new Map<string, AccountPoolDevice[]>();
    if (accountIds.length === 0)
      return { byAccount: result, gatewayFailed: false, onlineIds: new Set() };

    const [rows, onlineRead] = await Promise.all([
      this.workspaceId ? this.devices.queryWorkspaceDevices() : this.devices.queryPersonal(),
      this.readOnlineDeviceIds(),
    ]);
    const online = onlineRead ?? new Set<string>();
    const deviceByRowId = new Map(rows.map((row) => [row.id, row]));

    const logins = await this.logins.listByAccounts(accountIds);
    for (const accountId of accountIds) {
      const devices = logins
        .filter((login) => login.accountId === accountId)
        .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
        .flatMap((login) => {
          const device = deviceByRowId.get(login.deviceId);
          if (!device) return [];
          return [
            {
              deviceId: device.deviceId,
              name: baseDeviceName(device),
              online: online.has(device.deviceId),
            },
          ];
        });
      // Online devices first, keeping the most recent login first within each group.
      result.set(accountId, [
        ...devices.filter((d) => d.online),
        ...devices.filter((d) => !d.online),
      ]);
    }
    // Connections on one host share a hostname: tell them apart across the pool.
    const labels = labelDevices(
      [...deviceByRowId.values()].filter((row) =>
        [...result.values()].some((list) => list.some((d) => d.deviceId === row.deviceId)),
      ),
    );
    for (const list of result.values()) {
      for (const device of list) device.name = labels.get(device.deviceId) ?? device.name;
    }
    return { byAccount: result, gatewayFailed: !onlineRead, onlineIds: online };
  };

  /**
   * Read, in parallel and once each, whether the online devices' agent-run
   * connection (`lh connect` first, then the desktop app — the order the
   * gateway routes a run) advertises `runtime`. No requirement: every device
   * is eligible and nothing is read.
   */
  private probeDevices = async (
    runtime: string | undefined,
    devices: AccountPoolDevice[],
  ): Promise<Map<string, DeviceRouting>> => {
    const result = new Map<string, DeviceRouting>();
    if (!runtime) return result;
    const ids = [...new Set(devices.filter((d) => d.online).map((d) => d.deviceId))];
    await pMap(
      ids,
      async (deviceId) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<DeviceRouting>((resolve) => {
          timer = setTimeout(() => resolve({ kind: 'unknown' }), CAPABILITY_PROBE_TIMEOUT_MS);
        });
        const read = probeAgentRunRuntimes((clientKinds) =>
          deviceGateway.readDeviceSystemInfo(this.userId, deviceId, this.workspaceId, {
            clientKinds,
          }),
        ).then(({ clientKinds, runtimes }): DeviceRouting => {
          // A read that succeeded without `supportedAgentRuntimes` is an older client
          // (it answered, `clientKinds` is set); only a missing answer is unknown.
          if (!runtimes) return clientKinds ? { kind: 'outdated' } : { kind: 'unknown' };
          return runtimes.includes(runtime)
            ? { clientKinds, kind: 'eligible' }
            : { kind: 'outdated' };
        });
        try {
          result.set(
            deviceId,
            await Promise.race([read.catch((): DeviceRouting => ({ kind: 'unknown' })), timeout]),
          );
        } finally {
          clearTimeout(timer);
        }
      },
      { concurrency: CAPABILITY_PROBE_CONCURRENCY },
    );
    return result;
  };

  private routedOf = async (accountId: string): Promise<RoutedSubscriptionAccount | undefined> => {
    const account = await this.accounts.findById(accountId);
    if (!account?.externalAccountId) return;
    const name = accountName(account);
    return { externalAccountId: account.externalAccountId, ...(name ? { name } : {}) };
  };
}
