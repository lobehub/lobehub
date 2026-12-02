import {
  type ClaudeCodeRoutedAccount,
  rankAccounts,
  summarizeAvailability,
} from '@lobechat/heterogeneous-agents/quota';
import type {
  AccountPoolAccountStatus,
  AccountPoolDevice,
  AccountPoolSkipReason,
  AccountPoolStatus,
  AccountPoolUnavailableReason,
} from '@lobechat/types';
import debug from 'debug';

import { AgentAccountPoolModel } from '@/database/models/agentAccountPool';
import type { SafeAccount } from '@/database/models/agentQuota';
import {
  AgentProviderAccountLoginModel,
  AgentProviderAccountModel,
} from '@/database/models/agentQuota';
import { DeviceModel } from '@/database/models/device';
import type { LobeChatDatabase } from '@/database/type';
import { QuotaCredentialMode } from '@/database/types/agentQuota';
import { deviceGateway } from '@/server/services/deviceGateway';

import { AgentQuotaService } from './index';

const log = debug('lobe-server:agent-quota');

/** Where a pool run goes: the account and a device signed in to it. */
export interface PoolAssignment {
  accountId: string;
  /** Gateway device id of the device the run is dispatched to. */
  deviceId: string;
  poolId: string;
  /** What the device is told to sign in with. */
  routed: ClaudeCodeRoutedAccount;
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
  /**
   * Gateway ids of the only devices a run may go to, best first: the online
   * devices of the agent's device pool when it is bound to one too. An account
   * signed in only elsewhere then reads `no-device`.
   */
  allowedDeviceIds?: string[];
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
 * Schedules runs of agents bound to an account pool. The order is inverted
 * from a device-bound agent: first the pool account the load balancer ranks
 * best (weekly headroom, model-scoped weekly, 5-hour window, rate limit, then
 * pool priority), then an online device that holds a login for it. An account
 * whose devices are all offline is skipped for the next one.
 *
 * Only devices the caller may dispatch to count: the workspace's visible
 * devices in a workspace, the caller's own devices in personal scope.
 */
export class AgentAccountPoolService {
  private accounts: AgentProviderAccountModel;
  private devices: DeviceModel;
  private logins: AgentProviderAccountLoginModel;
  private pools: AgentAccountPoolModel;
  private quota: AgentQuotaService;
  private userId: string;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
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
    const status = await this.getStatus(poolId, options);
    if (!status) return { ok: false, poolId, reason: 'not-found' };
    if (status.next) {
      const routed = await this.routedOf(status.next.accountId);
      if (routed) return { assignment: { ...status.next, poolId, routed }, ok: true };
    }

    const reasons = new Set(status.accounts.map((a) => a.skipReason));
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
  ): Promise<AccountPoolStatus | null> => {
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

    const [loads, devicesByAccount] = await Promise.all([
      this.quota.resolveAccountLoads(
        members.map((m) => m.accountId),
        now,
      ),
      this.devicesByAccount(
        members.map((m) => m.accountId),
        options.allowedDeviceIds,
      ),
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
    for (const load of ranked) {
      const devices = devicesByAccount.get(load.accountId) ?? [];
      const online = devices.find((d) => d.online);
      if (!online) {
        skipOf.set(load.accountId, devices.length > 0 ? 'offline' : 'no-device');
        continue;
      }
      rankOf.set(load.accountId, rank);
      rank += 1;
      // The conversation's own machine wins while one of its accounts can run.
      const preferred =
        options.preferDeviceId &&
        devices.find((d) => d.online && d.deviceId === options.preferDeviceId);
      runnable.push({ accountId: load.accountId, deviceId: (preferred || online).deviceId });
      if (preferred && !next) next = { accountId: load.accountId, deviceId: preferred.deviceId };
    }
    next ??= runnable[0];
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

    if (next) return { accounts, next };

    // Nothing runnable: when every account with a device is only benched by
    // its limits, say when the first one comes back.
    const { resetsAt } = summarizeAvailability(
      withPriority.filter((l) => (devicesByAccount.get(l.accountId) ?? []).length > 0),
      { modelScope: options.modelScope, now },
    );
    return { accounts, ...(resetsAt !== undefined && { resetsAt }) };
  };

  /** The devices each account is signed in on that the caller may dispatch to. */
  private devicesByAccount = async (
    accountIds: string[],
    allowedDeviceIds?: string[],
  ): Promise<Map<string, AccountPoolDevice[]>> => {
    const result = new Map<string, AccountPoolDevice[]>();
    if (accountIds.length === 0) return result;

    const [rows, online] = await Promise.all([
      this.workspaceId ? this.devices.queryWorkspaceDevices() : this.devices.queryPersonal(),
      deviceGateway
        .queryDeviceList(this.userId, this.workspaceId)
        .then((list) => new Set(list.map((d) => d.deviceId)))
        .catch((error) => {
          // Every device then reads offline, which is what the run will see too.
          log('account pool: device gateway list failed: %O', error);
          return new Set<string>();
        }),
    ]);
    const deviceByRowId = new Map(rows.map((row) => [row.id, row]));

    const allowedRank = allowedDeviceIds && new Map(allowedDeviceIds.map((id, i) => [id, i]));
    const logins = await this.logins.listByAccounts(accountIds);
    for (const accountId of accountIds) {
      let devices = logins
        .filter((login) => login.accountId === accountId)
        .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime())
        .flatMap((login) => {
          const device = deviceByRowId.get(login.deviceId);
          if (!device) return [];
          return [
            {
              deviceId: device.deviceId,
              name: device.friendlyName || device.hostname || device.deviceId,
              online: online.has(device.deviceId),
            },
          ];
        });
      // Only the allowed devices, in the order they were given.
      if (allowedRank)
        devices = devices
          .filter((d) => allowedRank.has(d.deviceId))
          .sort((a, b) => allowedRank.get(a.deviceId)! - allowedRank.get(b.deviceId)!);
      // Online devices first, keeping the most recent login first within each group.
      result.set(accountId, [
        ...devices.filter((d) => d.online),
        ...devices.filter((d) => !d.online),
      ]);
    }
    return result;
  };

  private routedOf = async (accountId: string): Promise<ClaudeCodeRoutedAccount | undefined> => {
    const account = await this.accounts.findById(accountId);
    if (!account?.externalAccountId) return;
    const name = accountName(account);
    return { externalAccountId: account.externalAccountId, ...(name ? { name } : {}) };
  };
}
