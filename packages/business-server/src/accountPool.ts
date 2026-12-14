import type { LobeChatDatabase } from '@lobechat/database';
import type { HeterogeneousAgentType } from '@lobechat/heterogeneous-agents';
import type { RoutedSubscriptionAccount } from '@lobechat/heterogeneous-agents/quota';
import type {
  AccountPoolUnavailableErrorData,
  DeviceClient,
  LobeAgentAgencyConfig,
  RunAccountHeadroom,
  RunAccountSkip,
} from '@lobechat/types';

import type { DeviceAccessReason } from '@/server/services/aiAgent/deviceAccessPolicy';
import type { ManagedDeviceTarget } from '@/server/services/deviceGateway/managedDeviceWake';

/**
 * Subscription account pools: an agent bound to a pool (`agencyConfig.accountPoolId`)
 * takes each run's account and device from the pool instead of its own binding.
 *
 * The open-source build has no pools: a stored binding is ignored and every run keeps the
 * agent's own device routing. Downstream builds can override this module through their own
 * `@/business/server/...` mapping.
 */

/** The account and device a pool picked for one run. */
export interface AccountPoolAssignment {
  accountId: string;
  /** The client connection the run must go to, when the pool checked it can route the account. */
  clientKinds?: DeviceClient[];
  /** Gateway device id the run is dispatched to. */
  deviceId: string;
  headroom?: RunAccountHeadroom;
  poolId: string;
  /** The account the device is told to sign in with. */
  routed: RoutedSubscriptionAccount;
  skipped?: RunAccountSkip[];
  /** Set when `deviceId` is an asleep managed device: the run wakes it before dispatching. */
  wake?: ManagedDeviceTarget;
}

/** A pool that found no account and device for the run: what the run error carries. */
export interface AccountPoolRunFailure {
  /** The run error's text. */
  detail: string;
  errorData: AccountPoolUnavailableErrorData;
  ok: false;
}

export type AccountPoolRunSchedule =
  { assignment: AccountPoolAssignment; ok: true } | AccountPoolRunFailure;

export interface AccountPoolScope {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/**
 * The agent config as this scope may run it: where pools are closed, a stored `accountPoolId`
 * is dropped so the agent runs exactly as if it had never been bound.
 */
export const withoutClosedAccountPool = async <
  T extends { agencyConfig?: LobeAgentAgencyConfig | null },
>(
  _scope: Pick<AccountPoolScope, 'userId' | 'workspaceId'>,
  agentConfig: T,
): Promise<T> =>
  agentConfig.agencyConfig?.accountPoolId
    ? { ...agentConfig, agencyConfig: { ...agentConfig.agencyConfig, accountPoolId: null } }
    : agentConfig;

/**
 * Schedule a run of a pool-bound agent: the account first, then a device signed in to it.
 * `undefined` when the run is not placed by a pool, so it keeps the agent's own routing.
 */
export const scheduleAccountPoolRun = async (
  _scope: AccountPoolScope,
  _params: {
    agencyConfig?: LobeAgentAgencyConfig;
    deviceAccessReason?: DeviceAccessReason;
    heteroType: HeterogeneousAgentType;
    /** The device the conversation already runs on; read only for a pool-placed run. */
    preferDeviceId?: () => Promise<string | undefined>;
    /** Agent runtimes the picked device's client must advertise for this run. */
    requiredRuntimes?: string[];
    shared?: boolean;
  },
): Promise<AccountPoolRunSchedule | undefined> => undefined;

/** Where a pool would place the next run of an agent, as the availability read reports it. */
export interface AccountPoolPlacement {
  /** The device the next run would land on, when one can take it. */
  deviceId?: string;
  online: boolean;
  poolId: string;
  /** Set when every account with a device is spent, with the first reset. */
  quota?: { exhausted: boolean; resetsAt?: number };
}

/**
 * The agents among `agents` whose runs a pool places, and where it would place the next one.
 * Agents absent from the result are judged by their own device binding.
 */
export const readAccountPoolPlacements = async (
  _scope: AccountPoolScope,
  _agents: { agencyConfig?: LobeAgentAgencyConfig | null; id: string }[],
  _now: number,
): Promise<Map<string, AccountPoolPlacement>> => new Map();
