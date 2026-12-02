import { isRemoteHeterogeneousType } from '@lobechat/heterogeneous-agents';

import {
  type ExecutionPlan,
  resolveExecutionPlan,
  resolveWorkspaceScoped,
} from '@/helpers/executionTarget';
import { findWakeableManagedDevices } from '@/server/services/deviceGateway/managedDeviceWake';

import { supportsCloudHeterogeneousSandbox } from '../../helpers/heteroErrors';
import type { ExecRunContext } from '../../types';
import { scheduleAccountPoolRun } from './accountPool';
import { scheduleDevicePoolRun } from './devicePool';
import type { HeteroDispatchDeps, HeteroDispatchInput } from './types';

/**
 * Where a hetero run goes: the platform device of a remote agent, or the
 * execution plan of a local CLI agent with the device it names. Reads only
 * the request and the device registry — never the prepared run — so it runs
 * alongside `prepareHeteroRun`.
 */
export const resolveHeteroRouting = async (
  deps: HeteroDispatchDeps,
  ctx: Pick<ExecRunContext, 'agentConfig' | 'canUseDevice' | 'shareGate'> &
    Partial<Pick<ExecRunContext, 'deviceAccessReason' | 'topicId'>>,
  input: Pick<
    HeteroDispatchInput,
    | 'canManageAgent'
    | 'effectiveRequestedDeviceId'
    | 'explicitDeviceId'
    | 'heteroType'
    | 'isPublicWorkspaceAgent'
    | 'localDeviceId'
    | 'memberDeviceOverride'
    | 'requestTrigger'
    | 'requestedDeviceId'
  >,
) => {
  const { agentConfig, canUseDevice, deviceAccessReason, shareGate, topicId } = ctx;
  const {
    canManageAgent,
    effectiveRequestedDeviceId,
    explicitDeviceId,
    heteroType,
    isPublicWorkspaceAgent,
    localDeviceId,
    memberDeviceOverride,
    requestTrigger,
    requestedDeviceId,
  } = input;
  const isRemoteHetero = isRemoteHeterogeneousType(heteroType);

  const platformPlan = isRemoteHetero
    ? resolveExecutionPlan({
        agencyConfig: agentConfig.agencyConfig,
        canUseDevice,
        clientExecutionAvailable: Boolean(localDeviceId),
        isHetero: true,
        localDeviceId,
        requestedDeviceId: effectiveRequestedDeviceId,
        sandboxExecutionAvailable: false,
        trigger: requestTrigger,
        workspaceScoped: resolveWorkspaceScoped(
          isPublicWorkspaceAgent && !canManageAgent,
          memberDeviceOverride,
        ),
      })
    : undefined;
  const remoteDeviceId = platformPlan?.kind === 'device' ? platformPlan.deviceId : undefined;
  const remoteDeviceWorkspaceId = remoteDeviceId
    ? await deps.resolveDeviceWorkspaceId(remoteDeviceId)
    : undefined;
  const usesCallersPersonalDevice =
    platformPlan?.kind === 'device' &&
    !remoteDeviceWorkspaceId &&
    (effectiveRequestedDeviceId === remoteDeviceId ||
      (platformPlan.target === 'local' &&
        agentConfig.agencyConfig?.executionTargetSelectionPolicy !== 'fixed') ||
      (!canManageAgent && memberDeviceOverride?.boundDeviceId === remoteDeviceId));
  const remoteDeviceUserId = usesCallersPersonalDevice
    ? deps.userId
    : (agentConfig.userId ?? deps.userId);

  // The conversation's own machine, so it keeps its cwd and session. Read
  // from the topic itself: `turnSetup` only routes to the topic's device
  // for some targets (not `auto`, not a fixed policy).
  const preferDeviceId = async () =>
    effectiveRequestedDeviceId ??
    requestedDeviceId ??
    (topicId ? (await deps.topicModel.findById(topicId))?.metadata?.boundDeviceId : undefined) ??
    undefined;

  // An agent bound to a device pool names no device either: the pool picks an
  // online member (with an account pool too, one signed in to the picked
  // account). The same callers as the account pool's reach its machines.
  const devicePoolSchedule =
    !isRemoteHetero && canUseDevice
      ? await scheduleDevicePoolRun(deps, {
          agencyConfig: agentConfig.agencyConfig,
          deviceAccessReason,
          explicitDeviceId,
          heteroType,
          preferDeviceId,
          shared: !!shareGate,
        })
      : undefined;
  if (devicePoolSchedule) {
    const base = {
      deviceAccessDenied: false,
      remoteDeviceId,
      remoteDeviceUserId,
      remoteDeviceWorkspaceId,
    };
    switch (devicePoolSchedule.kind) {
      case 'device': {
        return {
          ...base,
          cliDeviceId: devicePoolSchedule.deviceId,
          cliDeviceWorkspaceId: await deps.resolveDeviceWorkspaceId(devicePoolSchedule.deviceId),
          deviceHeteroPlan: {
            deviceId: devicePoolSchedule.deviceId,
            kind: 'device',
            target: 'device',
          } satisfies ExecutionPlan,
          devicePoolFailure: undefined,
          poolAssignment: devicePoolSchedule.accountAssignment,
          poolFailure: undefined,
          wakeableCliDevices: [],
        };
      }
      case 'wake': {
        const { deviceId } = devicePoolSchedule.target;
        return {
          ...base,
          cliDeviceId: deviceId,
          cliDeviceWorkspaceId: await deps.resolveDeviceWorkspaceId(deviceId),
          deviceHeteroPlan: {
            deviceId,
            kind: 'device-wakeable',
            target: 'device',
          } satisfies ExecutionPlan,
          devicePoolFailure: undefined,
          poolAssignment: undefined,
          poolFailure: undefined,
          wakeableCliDevices: [devicePoolSchedule.target],
        };
      }
      default: {
        return {
          ...base,
          cliDeviceId: undefined,
          cliDeviceWorkspaceId: undefined,
          deviceHeteroPlan: {
            kind: 'device-unrouted',
            reason: 'no-bound-device',
            target: 'device',
          } satisfies ExecutionPlan,
          devicePoolFailure:
            devicePoolSchedule.kind === 'device-pool-failure'
              ? devicePoolSchedule.failure
              : undefined,
          poolAssignment: undefined,
          poolFailure:
            devicePoolSchedule.kind === 'account-pool-failure'
              ? devicePoolSchedule.failure
              : undefined,
          wakeableCliDevices: [],
        };
      }
    }
  }

  // An agent bound to an account pool names no device: the pool picks the
  // account first, then a device signed in to it. The pick replaces the
  // device binding for this run; with no account and device available the run
  // stays unrouted and fails with the pool's reason. A sender denied device
  // access never reaches the pool's machines, and one granted only the
  // agent's device (a share visitor, a bot channel) keeps that device.
  const poolSchedule =
    !isRemoteHetero && canUseDevice
      ? await scheduleAccountPoolRun(deps, {
          agencyConfig: agentConfig.agencyConfig,
          deviceAccessReason,
          heteroType,
          preferDeviceId,
          shared: !!shareGate,
        })
      : undefined;
  if (poolSchedule) {
    const poolAssignment = poolSchedule.ok ? poolSchedule.assignment : undefined;
    const deviceHeteroPlan: ExecutionPlan = poolAssignment
      ? { deviceId: poolAssignment.deviceId, kind: 'device', target: 'device' }
      : { kind: 'device-unrouted', reason: 'no-bound-device', target: 'device' };
    return {
      cliDeviceId: poolAssignment?.deviceId,
      cliDeviceWorkspaceId: poolAssignment
        ? await deps.resolveDeviceWorkspaceId(poolAssignment.deviceId)
        : undefined,
      deviceAccessDenied: false,
      deviceHeteroPlan,
      devicePoolFailure: undefined,
      poolAssignment,
      poolFailure: poolSchedule.ok ? undefined : poolSchedule,
      remoteDeviceId,
      remoteDeviceUserId,
      remoteDeviceWorkspaceId,
      wakeableCliDevices: [],
    };
  }

  // Resolve CLI-device routing before persisting the marker. Cancellation
  // must address the same device even though local CLI agents use a different
  // dispatch transport from notify-based platform agents.
  // A bound managed cloud device that is offline resolves to
  // `device-wakeable`: it is woken and the dispatch waits for it.
  const wakeableCliDevices =
    !isRemoteHetero && canUseDevice
      ? await findWakeableManagedDevices(
          { db: deps.db, userId: deps.userId, workspaceId: deps.workspaceId },
          [requestedDeviceId, agentConfig.agencyConfig?.boundDeviceId],
        )
      : [];
  const cliPlanParams = {
    agencyConfig: agentConfig.agencyConfig,
    clientExecutionAvailable: false,
    isHetero: true,
    requestedDeviceId,
    // A share visitor's run never falls back to the cloud sandbox: it would
    // hold the creator's credentials in a box the visitor's prompt controls.
    sandboxExecutionAvailable: !shareGate && supportsCloudHeterogeneousSandbox(heteroType),
    trigger: requestTrigger,
    wakeableDeviceIds: wakeableCliDevices.map((device) => device.deviceId),
  };
  const deviceHeteroPlan = !isRemoteHetero
    ? resolveExecutionPlan({ ...cliPlanParams, canUseDevice })
    : undefined;
  const cliDeviceId =
    deviceHeteroPlan?.kind === 'device' || deviceHeteroPlan?.kind === 'device-wakeable'
      ? deviceHeteroPlan.deviceId
      : undefined;
  // Whether the sandbox is a fallback for a sender denied the agent's device:
  // with access the same request would have routed to a device. Lets a failed
  // sandbox run tell the sender why it ran there instead.
  const deviceAccessDenied =
    deviceHeteroPlan?.kind === 'sandbox' &&
    !canUseDevice &&
    ['device', 'device-wakeable'].includes(
      resolveExecutionPlan({ ...cliPlanParams, canUseDevice: true }).kind,
    );
  const cliDeviceWorkspaceId = cliDeviceId
    ? await deps.resolveDeviceWorkspaceId(cliDeviceId)
    : undefined;

  return {
    cliDeviceId,
    cliDeviceWorkspaceId,
    deviceAccessDenied,
    deviceHeteroPlan,
    devicePoolFailure: undefined,
    poolAssignment: undefined,
    poolFailure: undefined,
    remoteDeviceId,
    remoteDeviceUserId,
    remoteDeviceWorkspaceId,
    wakeableCliDevices,
  };
};
