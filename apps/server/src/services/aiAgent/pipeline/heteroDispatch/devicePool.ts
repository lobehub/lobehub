import type { HeterogeneousAgentType } from '@lobechat/heterogeneous-agents';
import { isDevicePoolRouted } from '@lobechat/heterogeneous-agents';
import { isAccountPoolRouted } from '@lobechat/heterogeneous-agents/quota';
import type { DevicePoolUnavailableErrorData, LobeAgentAgencyConfig } from '@lobechat/types';
import debug from 'debug';

import {
  AgentDevicePoolService,
  devicePoolFailureOf,
  type DevicePoolScheduleResult,
} from '@/server/services/agentDevicePool';
import type { PoolAssignment } from '@/server/services/agentQuota/accountPool';
import {
  findWakeableManagedDevices,
  type ManagedDeviceTarget,
} from '@/server/services/deviceGateway/managedDeviceWake';

import type { DeviceAccessReason } from '../../deviceAccessPolicy';
import { isPoolCaller, type PoolScheduleFailure, scheduleAccountPoolRun } from './accountPool';
import type { HeteroDispatchDeps } from './types';

const log = debug('lobe-server:ai-agent-service');

/** A device pool schedule that found no device for the run. */
export type DevicePoolScheduleFailure = Extract<DevicePoolScheduleResult, { ok: false }>;

/**
 * Where a device-pool run goes, decided before dispatch:
 * - `device`: an online pool device, with the account when the agent is
 *   bound to an account pool too;
 * - `wake`: no pool device is online, but a managed cloud device among them
 *   can be woken;
 * - `device-pool-failure` / `account-pool-failure`: no device for the run, and
 *   which pool says why.
 */
export type DevicePoolRunSchedule =
  | { accountAssignment?: PoolAssignment; deviceId: string; kind: 'device' }
  | { kind: 'wake'; target: ManagedDeviceTarget }
  | { failure: DevicePoolScheduleFailure; kind: 'device-pool-failure' }
  | { failure: PoolScheduleFailure; kind: 'account-pool-failure' };

/**
 * Schedule a run of an agent bound to a device pool. `undefined` when the
 * agent is not bound to one. A caller granted only the agent's own device (a
 * share visitor, a bot channel) keeps `boundDeviceId`, which must be in the pool.
 *
 * With an account pool too, the account pool picks the account among the
 * online pool devices only, so the run lands on a pool device signed in to
 * it. A failed read fails the run: a pool-bound agent has no device of its own
 * to fall back to.
 */
export const scheduleDevicePoolRun = async (
  deps: Pick<HeteroDispatchDeps, 'db' | 'userId' | 'workspaceId'>,
  params: {
    agencyConfig?: LobeAgentAgencyConfig;
    deviceAccessReason?: DeviceAccessReason;
    /**
     * A device the caller chose for this run (a Task pin, a project directory),
     * not a topic's previous device. It is honored as is: run there when it is
     * a runnable pool device, otherwise leave the pool so the device path runs
     * on it or rejects it — never swap it for another pool device.
     */
    explicitDeviceId?: string;
    heteroType: HeterogeneousAgentType;
    /** The device the conversation already runs on; read only for a pool-bound run. */
    preferDeviceId?: () => Promise<string | undefined>;
    shared?: boolean;
  },
): Promise<DevicePoolRunSchedule | undefined> => {
  const { agencyConfig } = params;
  const poolId = agencyConfig?.devicePoolId;
  // The request's runtime decides, not only the stored provider.
  if (
    !poolId ||
    !isDevicePoolRouted({
      devicePoolId: poolId,
      heterogeneousProvider: { type: params.heteroType },
    })
  )
    return;
  // A share visitor or bot channel was granted the agent's own device, not the
  // pool's machines, so it keeps that device — which the pool must still hold:
  // a pool-bound agent operates its pool's devices only.
  if (params.shared || !isPoolCaller(params.deviceAccessReason)) {
    const boundDeviceId = agencyConfig?.boundDeviceId;
    if (!boundDeviceId) return;
    try {
      const allowed = await new AgentDevicePoolService(
        deps.db,
        deps.userId,
        deps.workspaceId,
      ).memberDeviceIds(poolId);
      if (allowed?.has(boundDeviceId)) return;
      log('execAgent: device %s of a limited caller is outside pool %s', boundDeviceId, poolId);
      return {
        failure: { ok: false, poolId, reason: allowed ? 'device-not-in-pool' : 'not-found' },
        kind: 'device-pool-failure',
      };
    } catch (error) {
      console.error('[DevicePool] scheduling failed', { error, poolId });
      return { failure: { ok: false, poolId, reason: 'error' }, kind: 'device-pool-failure' };
    }
  }

  // Whether the account pool takes part in the run, by the request's runtime.
  const accountPoolRouted = isAccountPoolRouted({
    ...agencyConfig,
    heterogeneousProvider: { ...agencyConfig?.heterogeneousProvider, type: params.heteroType },
  });

  try {
    const preferDeviceId = params.explicitDeviceId ?? (await params.preferDeviceId?.());
    const service = new AgentDevicePoolService(deps.db, deps.userId, deps.workspaceId);
    const status = await service.getStatus(poolId, { preferDeviceId });
    const runnable = status?.devices.filter((d) => d.rank !== undefined).map((d) => d.deviceId);
    // The pool is the agent's whole device scope: a device outside it is refused.
    if (
      status &&
      params.explicitDeviceId &&
      !status.devices.some((d) => d.deviceId === params.explicitDeviceId)
    ) {
      log('execAgent: device %s is outside pool %s', params.explicitDeviceId, poolId);
      return {
        failure: { ok: false, poolId, reason: 'device-not-in-pool' },
        kind: 'device-pool-failure',
      };
    }
    if (params.explicitDeviceId && !runnable?.includes(params.explicitDeviceId)) {
      log(
        'execAgent: device pool %s skipped for the requested device %s',
        poolId,
        params.explicitDeviceId,
      );
      return;
    }

    // Both pools: the account pool picks among the online pool devices.
    if (runnable?.length) {
      const accountSchedule = await scheduleAccountPoolRun(deps, {
        agencyConfig,
        // An explicit device narrows the account pool to that device alone.
        allowedDeviceIds: params.explicitDeviceId ? [params.explicitDeviceId] : runnable,
        deviceAccessReason: params.deviceAccessReason,
        heteroType: params.heteroType,
        preferDeviceId: async () => preferDeviceId,
        shared: params.shared,
      });
      if (accountSchedule?.ok) {
        log(
          'execAgent: device pool %s with account pool scheduled device=%s account=%s',
          poolId,
          accountSchedule.assignment.deviceId,
          accountSchedule.assignment.accountId,
        );
        return {
          accountAssignment: accountSchedule.assignment,
          deviceId: accountSchedule.assignment.deviceId,
          kind: 'device',
        };
      }
      if (accountSchedule) {
        log('execAgent: device pool %s: account pool %s', poolId, accountSchedule.reason);
        // Accounts with quota exist, only not on an online pool device.
        return accountSchedule.reason === 'offline'
          ? { failure: { ok: false, poolId, reason: 'no-login' }, kind: 'device-pool-failure' }
          : { failure: accountSchedule, kind: 'account-pool-failure' };
      }
      const deviceId = params.explicitDeviceId ?? runnable[0];
      log('execAgent: device pool %s scheduled device=%s', poolId, deviceId);
      return { deviceId, kind: 'device' };
    }

    if (!status)
      return { failure: { ok: false, poolId, reason: 'not-found' }, kind: 'device-pool-failure' };
    const failure = devicePoolFailureOf(poolId, status);
    // An offline managed cloud device can be woken; with an account pool the
    // woken device would still need a login, so only a device-only pool wakes.
    if (failure.reason === 'offline' && failure.offlineDeviceIds?.length && !accountPoolRouted) {
      const [target] = await findWakeableManagedDevices(
        { db: deps.db, userId: deps.userId, workspaceId: deps.workspaceId },
        failure.offlineDeviceIds,
      );
      if (target) {
        log('execAgent: device pool %s waking device=%s', poolId, target.deviceId);
        return { kind: 'wake', target };
      }
    }
    log('execAgent: device pool %s found no device: %s', poolId, failure.reason);
    return { failure, kind: 'device-pool-failure' };
  } catch (error) {
    console.error('[DevicePool] scheduling failed', { error, poolId });
    return { failure: { ok: false, poolId, reason: 'error' }, kind: 'device-pool-failure' };
  }
};

/** What the run error carries for its card: the pool and why. */
export const devicePoolUnavailableErrorData = (
  failure: DevicePoolScheduleFailure,
): DevicePoolUnavailableErrorData => ({
  code: 'DEVICE_POOL_UNAVAILABLE',
  poolId: failure.poolId,
  reason: failure.reason,
});

/** The run error shown when a device pool has no device for the run. */
export const describeDevicePoolFailure = (failure: DevicePoolScheduleFailure): string => {
  switch (failure.reason) {
    case 'not-found': {
      return 'The device pool this agent is bound to no longer exists. Bind the agent to another pool or a device.';
    }
    case 'empty': {
      return 'The device pool has no device. Add a device to the pool.';
    }
    case 'all-paused': {
      return 'Every device in the device pool is paused. Resume a device in the pool.';
    }
    case 'offline': {
      return 'No device in the device pool is online. Start LobeHub or `lh connect` on one of them.';
    }
    case 'no-login': {
      return 'No online device in the device pool is signed in to an account of the account pool with quota left. Sign in to a pool account on one of them.';
    }
    case 'device-not-in-pool': {
      return "The requested device is not in this agent's device pool. Choose a device from the pool, or add it to the pool.";
    }
    case 'error': {
      return 'The device pool could not be read. Try again in a moment.';
    }
  }
};
