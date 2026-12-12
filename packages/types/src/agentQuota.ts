/**
 * The Claude Code account an agent uses on one device. A login only exists on
 * the machine it was signed in on, so the Manual pick is made per device;
 * `accountId: null` means that device runs in Auto mode.
 */
export interface QuotaDeviceAccount {
  accountId: string | null;
}

/**
 * Whether an agent would find quota where it runs, judged on the accounts the
 * dispatcher would route it to there (its device's pick, a legacy pin, or the
 * pool's candidates). Presence reads it; a scheduler can check it before
 * dispatching.
 *
 * - `available`: at least one of those accounts has headroom;
 * - `exhausted`: every one of them is spent;
 * - `untracked`: nothing decides the run's account, so its quota is not
 *   judged. When none of the agent's accounts is routed there, the run uses
 *   the device's default login, which is judged instead (`mode: 'default'`)
 *   when the device reports exactly one login of the provider.
 */
export interface QuotaAgentAvailability {
  /** Accounts judged, as the dispatcher would try them; empty when `untracked`. */
  accountIds: string[];
  /**
   * `pinned`: the run must use the one account; `balanced`: it may use any;
   * `default`: nothing is routed and the device's only reported login runs.
   */
  mode?: 'balanced' | 'default' | 'pinned';
  /**
   * When `exhausted`: the earliest moment one account comes back (ms epoch).
   * Absent when a limit that benches an account gives no reset time.
   */
  resetsAt?: number;
  status: 'available' | 'exhausted' | 'untracked';
}

/**
 * Device capability (in `supportedAgentRuntimes`) of a client that checks a
 * Codex run's routed account against its own login before spawning. A Codex
 * pool only schedules runs onto devices that advertise it: an older client
 * would ignore the routing and spend whichever account it is signed in to.
 */
export const CODEX_ACCOUNT_ROUTING_RUNTIME = 'codex-account-routing-v1';

/**
 * A subscription account pool row (`agent_account_pools`). Checked against the
 * table in `packages/database/src/schemas/agentAccountPoolRowTypes.check.ts`.
 */
export interface AccountPool {
  accessedAt: Date;
  createdAt: Date;
  description: string | null;
  id: string;
  name: string;
  /** Every account in the pool belongs to this provider, e.g. `claude-code`. */
  provider: string;
  updatedAt: Date;
  /** The member who created it; `null` once they deleted their account. */
  userId: string | null;
  workspaceId: string | null;
}

/** One account in a pool (`agent_account_pool_members`). */
export interface AccountPoolMember {
  accessedAt: Date;
  accountId: string;
  createdAt: Date;
  id: string;
  /** A paused account stays listed but is never picked. */
  paused: boolean;
  poolId: string;
  /** Lower = preferred when two accounts have the same headroom. */
  priority: number;
  updatedAt: Date;
  userId: string | null;
  workspaceId: string | null;
}

/**
 * Why a pool-bound run found no account and device:
 * - `not-found`: the bound pool was deleted or is outside the caller's scope;
 * - `provider-mismatch`: the pool holds accounts of another agent type;
 * - `empty`: no active account (none added, all paused or turned off);
 * - `offline`: an account has quota, but no device signed in to it is online;
 * - `exhausted`: every account is out of quota (`resetsAt` says until when);
 * - `error`: the pool could not be read.
 */
export type AccountPoolUnavailableReason =
  | 'empty'
  | 'error'
  | 'exhausted'
  | 'not-found'
  | 'offline'
  /** Every online device signed in to a runnable account runs a client too old to route it. */
  | 'outdated'
  | 'provider-mismatch';

/** Structured context of a run refused by its account pool (`AccountPoolUnavailable`). */
export interface AccountPoolUnavailableErrorData {
  code: 'ACCOUNT_POOL_UNAVAILABLE';
  poolId: string;
  reason: AccountPoolUnavailableReason;
  /** When `exhausted`: the earliest moment an account comes back (ms epoch). */
  resetsAt?: number;
}
