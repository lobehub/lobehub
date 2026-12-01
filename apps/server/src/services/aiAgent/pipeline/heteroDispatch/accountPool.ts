import type { HeterogeneousAgentType } from '@lobechat/heterogeneous-agents';
import { isAccountPoolRouted } from '@lobechat/heterogeneous-agents/quota';
import type { AccountPoolUnavailableErrorData, LobeAgentAgencyConfig } from '@lobechat/types';
import { accountPoolProviderOf } from '@lobechat/types';
import debug from 'debug';

import {
  AgentAccountPoolService,
  type PoolScheduleResult,
} from '@/server/services/agentQuota/accountPool';
import { getAccountPoolFeatures } from '@/server/services/agentQuota/poolFeatures';

import type { DeviceAccessReason } from '../../deviceAccessPolicy';
import type { HeteroDispatchDeps } from './types';

const log = debug('lobe-server:ai-agent-service');

/**
 * Callers a pool may send to its shared machines: the agent's own users and
 * the owner's trusted bot contexts. A share visitor or a bot channel granted
 * the agent's device was granted THAT device only, so their runs keep it
 * instead of reaching every machine in the pool.
 */
const POOL_CALLERS = new Set<DeviceAccessReason>([
  'bot-owner',
  'bot-personal-platform',
  'bot-trusted',
  'first-party',
]);

/**
 * The agent config as this scope may run it: where account pools are closed (the flag is off,
 * or cannot be read) a persisted `accountPoolId` is dropped, so the agent runs on its own
 * device or target exactly as if it had never been bound.
 */
export const withoutClosedAccountPool = async <
  T extends { agencyConfig?: LobeAgentAgencyConfig | null },
>(
  deps: Pick<HeteroDispatchDeps, 'userId' | 'workspaceId'>,
  agentConfig: T,
): Promise<T> => {
  if (!agentConfig.agencyConfig?.accountPoolId) return agentConfig;
  const features = await getAccountPoolFeatures(deps.userId, deps.workspaceId).catch((error) => {
    // A failed read is not a closed flag: log it so degradation shows apart from a real "off".
    console.error('[AccountPool] feature gate read failed; ignoring the pool binding', {
      error,
      poolId: agentConfig.agencyConfig?.accountPoolId,
      workspaceId: deps.workspaceId,
    });
    return null;
  });
  if (features?.enabled) return agentConfig;
  return { ...agentConfig, agencyConfig: { ...agentConfig.agencyConfig, accountPoolId: null } };
};

/** Whether a caller may reach a pool's machines rather than only the agent's own device. */
export const isPoolCaller = (reason: DeviceAccessReason | undefined): boolean =>
  !!reason && POOL_CALLERS.has(reason);

/** A pool schedule that found no account and device for the run. */
export type PoolScheduleFailure = Extract<PoolScheduleResult, { ok: false }>;

/**
 * Schedule a run of an agent bound to a subscription account pool: the
 * account first, then a device signed in to it. `undefined` when the agent is
 * not bound to a pool (or its env picks its own login, which a pool cannot
 * route), so the run keeps its device binding.
 *
 * Claude Code and Codex are scheduled. A Codex run only goes to a device
 * whose client checks the routed account against its single login: an older
 * one would run on whichever account it holds. A failed read fails the run
 * (`error`): a pool-bound agent has no device of its own to fall back to.
 */
export const scheduleAccountPoolRun = async (
  deps: Pick<HeteroDispatchDeps, 'db' | 'userId' | 'workspaceId'>,
  params: {
    agencyConfig?: LobeAgentAgencyConfig;
    /** Gateway ids of the only devices the run may go to (the agent's device pool), best first. */
    allowedDeviceIds?: string[];
    deviceAccessReason?: DeviceAccessReason;
    heteroType: HeterogeneousAgentType;
    /** The device the conversation already runs on; read only for a pool-bound run. */
    preferDeviceId?: () => Promise<string | undefined>;
    shared?: boolean;
  },
): Promise<PoolScheduleResult | undefined> => {
  const poolId = params.agencyConfig?.accountPoolId;
  // The request's runtime decides, not only the stored provider: same rule otherwise.
  if (
    !poolId ||
    !accountPoolProviderOf(params.heteroType) ||
    !isAccountPoolRouted(params.agencyConfig)
  )
    return;
  // A caller whose access reason is unknown is not trusted with the pool.
  if (params.shared || !isPoolCaller(params.deviceAccessReason)) return;

  try {
    const result = await new AgentAccountPoolService(
      deps.db,
      deps.userId,
      deps.workspaceId,
    ).schedule(poolId, {
      allowedDeviceIds: params.allowedDeviceIds,
      preferDeviceId: await params.preferDeviceId?.(),
      provider: params.heteroType,
    });
    if (result.ok)
      log(
        'execAgent: account pool %s scheduled account=%s device=%s',
        poolId,
        result.assignment.accountId,
        result.assignment.deviceId,
      );
    else log('execAgent: account pool %s found no account: %s', poolId, result.reason);
    return result;
  } catch (error) {
    console.error('[AccountPool] scheduling failed', { error, poolId });
    return { ok: false, poolId, reason: 'error' };
  }
};

/** What the run error carries for its card: the pool, why, and when quota returns. */
export const poolUnavailableErrorData = (
  failure: PoolScheduleFailure,
): AccountPoolUnavailableErrorData => ({
  code: 'ACCOUNT_POOL_UNAVAILABLE',
  poolId: failure.poolId,
  reason: failure.reason,
  ...(failure.resetsAt !== undefined && { resetsAt: failure.resetsAt }),
});

/** `2026-11-29 14:00 UTC`: the server cannot know the reader's time zone. */
const formatResetTime = (at: number) =>
  `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** The run error shown when a pool has no account and device for the run. */
export const describePoolScheduleFailure = (failure: PoolScheduleFailure): string => {
  switch (failure.reason) {
    case 'not-found': {
      return 'The account pool this agent is bound to no longer exists. Bind the agent to another pool or a device.';
    }
    case 'provider-mismatch': {
      return 'The account pool holds accounts of another agent type. Bind the agent to a pool of its own type.';
    }
    case 'empty': {
      return 'The account pool has no active account. Add an account to the pool or resume a paused one.';
    }
    case 'error': {
      return 'The account pool could not be read. Try again in a moment.';
    }
    case 'offline': {
      return 'No device signed in to an account with quota left in the pool is online.';
    }
    case 'outdated': {
      return 'The devices signed in to the pool accounts run a LobeHub CLI or desktop app too old to route Codex accounts. Update it on those devices.';
    }
    case 'exhausted': {
      return failure.resetsAt
        ? `Every account in the pool is out of quota. The first one resets at ${formatResetTime(failure.resetsAt)}.`
        : 'Every account in the pool is out of quota.';
    }
  }
};
