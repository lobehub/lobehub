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
 * Providers an account pool can hold. A pool holds accounts of exactly one
 * provider, chosen when it is created, and only agents of that heterogeneous
 * type may bind to it.
 */
export const ACCOUNT_POOL_PROVIDERS = ['claude-code', 'codex'] as const;

/**
 * Device capability (in `supportedAgentRuntimes`) of a client that checks a
 * Codex run's routed account against its own login before spawning. A Codex
 * pool only schedules runs onto devices that advertise it: an older client
 * would ignore the routing and spend whichever account it is signed in to.
 */
export const CODEX_ACCOUNT_ROUTING_RUNTIME = 'codex-account-routing-v1';
export type AccountPoolProvider = (typeof ACCOUNT_POOL_PROVIDERS)[number];

/** The pool provider an agent of `heteroType` binds to, if that type can use a pool. */
export const accountPoolProviderOf = (
  heteroType: string | null | undefined,
): AccountPoolProvider | undefined =>
  (ACCOUNT_POOL_PROVIDERS as readonly string[]).includes(heteroType ?? '')
    ? (heteroType as AccountPoolProvider)
    : undefined;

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

/** A pool with its members, ordered by priority. */
export interface AccountPoolWithMembers extends AccountPool {
  members: AccountPoolMember[];
}

/** An agent bound to a pool (its `agencyConfig.accountPoolId`), as the pool view lists it. */
export interface AccountPoolBoundAgent {
  avatar: string | null;
  backgroundColor: string | null;
  id: string;
  /** Display name; `title` is the fallback (see `agentDisplayName`). */
  name: string | null;
  title: string | null;
}

/** Who runs on a pool: the agents the caller can see, and how many private ones besides. */
export interface AccountPoolBindings {
  agents: AccountPoolBoundAgent[];
  /** Agents bound to the pool that are private to another member. */
  hiddenCount: number;
}

/** A pool row as the pool list returns it: members and the agents bound to it. */
/** Account pool features rolled out per scope (personal or workspace). */
export interface AccountPoolFeatures {
  /** Account pools are open to this scope at all; off, the pool surfaces stay hidden. */
  enabled: boolean;
  /** Members' priority is set by drag and drop; off, by a number per member. */
  reorder: boolean;
}

export interface AccountPoolListItem extends AccountPoolWithMembers {
  bindings: AccountPoolBindings;
}

/** A device holding a login for a pool account, as the pool view shows it. */
export interface AccountPoolDevice {
  /** Gateway device id (`devices.device_id`), the id dispatch addresses. */
  deviceId: string;
  name: string;
  online: boolean;
}

/**
 * Why a pool account cannot take the next run:
 * - `paused`: an admin paused it in the pool;
 * - `disabled`: the account itself is turned off;
 * - `exhausted`: a limit is spent or the account is cooling down after a 429;
 * - `offline`: it has quota, but no device signed in to it is online;
 * - `no-device`: no shared device has reported a login for it.
 */
export type AccountPoolSkipReason =
  | 'disabled'
  | 'exhausted'
  | 'no-device'
  | 'offline'
  /** Signed in only on online devices whose client is too old to route the account. */
  | 'outdated'
  | 'paused';

/** One account of a pool, with where it is signed in and how much it has left. */
export interface AccountPoolAccountStatus {
  accountId: string;
  devices: AccountPoolDevice[];
  /** Display name: the account label, else its email. */
  name: string | null;
  paused: boolean;
  priority: number;
  /** Position in the scheduler's order (0 = picked next); absent when skipped. */
  rank?: number;
  /** When the 5-hour window resets (ms epoch). */
  sessionResetsAt: number | null;
  sessionUtil: number;
  skipReason?: AccountPoolSkipReason;
  /** When the fullest weekly window resets (ms epoch). */
  weeklyResetsAt: number | null;
  weeklyUtil: number;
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

/** A pool with each account's state, in the order the scheduler tries them. */
export interface AccountPoolStatus {
  accounts: AccountPoolAccountStatus[];
  /** The account and device the next run would land on; absent when none can. */
  next?: { accountId: string; deviceId: string };
  /** When none can: the earliest moment one comes back (ms epoch). */
  resetsAt?: number;
}
