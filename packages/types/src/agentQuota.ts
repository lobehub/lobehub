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
 * - `untracked`: none of the agent's accounts is routed there, so the run uses
 *   the device's default login and its quota is not judged.
 */
export interface QuotaAgentAvailability {
  /** Accounts judged, as the dispatcher would try them; empty when `untracked`. */
  accountIds: string[];
  /** `pinned`: the run must use the one account; `balanced`: it may use any. */
  mode?: 'balanced' | 'pinned';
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
