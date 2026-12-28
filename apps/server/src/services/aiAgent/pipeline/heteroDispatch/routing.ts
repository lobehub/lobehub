import { isExternalAgentType } from '@lobechat/heterogeneous-agents';
import pMap from 'p-map';

import { resolveExecutionPlan, resolveWorkspaceScoped } from '@/helpers/executionTarget';
import { findWakeableManagedDevices } from '@/server/services/deviceGateway/managedDeviceWake';
import { getScopedOnlineDevices } from '@/server/services/deviceGateway/scopedDevices';

import { supportsCloudHeterogeneousSandbox } from '../../helpers/heteroErrors';
import type { ExecRunContext } from '../../types';
import type { HeteroDispatchDeps, HeteroDispatchInput } from './types';

/**
 * Legacy desktop-connected agents created before `ConnectAgent` persisted
 * `boundDeviceId` / `executionTarget` store only `{ heterogeneousProvider }`.
 * On server-dispatched runs (Channels, group conversations, web) with no
 * explicit target or device pin, route to the caller's sole online device
 * rather than falling back to cloud sandbox or failing with "No bound device".
 * Never guesses across multiple online devices, never overrides explicit
 * `sandbox`/`none`/`device`/`local`/`auto`, and never applies to share visitors.
 */
const resolveSoleOnlineUnboundDevice = async (
  deps: Pick<HeteroDispatchDeps, 'db' | 'userId' | 'workspaceId'>,
  params: {
    agencyConfig?: ExecRunContext['agentConfig']['agencyConfig'];
    canUseDevice: boolean;
    localDeviceId?: string;
    requestedDeviceId?: string;
    shareGate?: ExecRunContext['shareGate'];
  },
): Promise<string | undefined> => {
  if (
    params.shareGate ||
    !params.canUseDevice ||
    params.requestedDeviceId ||
    params.localDeviceId ||
    params.agencyConfig?.executionTarget !== undefined ||
    params.agencyConfig?.boundDeviceId ||
    params.agencyConfig?.executionTargetSelectionPolicy === 'fixed'
  ) {
    return undefined;
  }

  const scopes = deps.workspaceId ? [deps.workspaceId, undefined] : [undefined];
  const pools = await pMap(
    scopes,
    (scope) => getScopedOnlineDevices(deps.db, deps.userId, scope).catch(() => []),
    { concurrency: 2 },
  );
  const onlineIds = new Set<string>();
  for (const devices of pools) {
    for (const device of devices) {
      if (device.online) onlineIds.add(device.deviceId);
    }
  }
  return onlineIds.size === 1 ? [...onlineIds][0] : undefined;
};

/**
 * Where a hetero run goes: the platform device of a remote agent, or the
 * execution plan of a local CLI agent with the device it names. Reads only
 * the request and the device registry — never the prepared run — so it runs
 * alongside `prepareHeteroRun`.
 */
export const resolveHeteroRouting = async (
  deps: HeteroDispatchDeps,
  ctx: Pick<ExecRunContext, 'agentConfig' | 'canUseDevice' | 'shareGate'> &
    Partial<Pick<ExecRunContext, 'topicId'>>,
  input: Pick<
    HeteroDispatchInput,
    | 'builtinTools'
    | 'callerTools'
    | 'canManageAgent'
    | 'effectiveRequestedDeviceId'
    | 'heteroType'
    | 'isPublicWorkspaceAgent'
    | 'localDeviceId'
    | 'memberDeviceOverride'
    | 'requestTrigger'
    | 'requestedDeviceId'
  >,
) => {
  const { agentConfig, canUseDevice, shareGate } = ctx;
  const {
    canManageAgent,
    effectiveRequestedDeviceId,
    heteroType,
    isPublicWorkspaceAgent,
    localDeviceId,
    memberDeviceOverride,
    requestTrigger,
    requestedDeviceId,
  } = input;
  const isRemoteHetero = isExternalAgentType(heteroType);

  const soleOnlineDeviceId = await resolveSoleOnlineUnboundDevice(deps, {
    agencyConfig: agentConfig.agencyConfig,
    canUseDevice,
    localDeviceId,
    requestedDeviceId: isRemoteHetero ? effectiveRequestedDeviceId : requestedDeviceId,
    shareGate,
  });
  const effectiveAgencyConfig = soleOnlineDeviceId
    ? {
        ...agentConfig.agencyConfig,
        boundDeviceId: soleOnlineDeviceId,
        executionTarget: (isRemoteHetero ? 'device' : 'local') as 'device' | 'local',
      }
    : agentConfig.agencyConfig;

  const platformPlan = isRemoteHetero
    ? resolveExecutionPlan({
        agencyConfig: effectiveAgencyConfig,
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
      soleOnlineDeviceId === remoteDeviceId ||
      (platformPlan.target === 'local' &&
        effectiveAgencyConfig?.executionTargetSelectionPolicy !== 'fixed') ||
      (!canManageAgent && memberDeviceOverride?.boundDeviceId === remoteDeviceId));
  const remoteDeviceUserId = usesCallersPersonalDevice
    ? deps.userId
    : (agentConfig.userId ?? deps.userId);

  // Resolve CLI-device routing before persisting the marker. Cancellation
  // must address the same device even though local CLI agents use a different
  // dispatch transport from notify-based external agents.
  // A bound managed cloud device that is offline resolves to
  // `device-wakeable`: it is woken and the dispatch waits for it.
  const wakeableCliDevices =
    !isRemoteHetero && canUseDevice
      ? await findWakeableManagedDevices(
          { db: deps.db, userId: deps.userId, workspaceId: deps.workspaceId },
          [requestedDeviceId, effectiveAgencyConfig?.boundDeviceId],
        )
      : [];
  const cliPlanParams = {
    agencyConfig: effectiveAgencyConfig,
    clientExecutionAvailable: false,
    isHetero: true,
    requestedDeviceId,
    // A share visitor's run never falls back to the cloud sandbox: it would
    // hold the creator's credentials in a box the visitor's prompt controls.
    // Nor does a run with caller tools: the sandbox runner cannot mount them.
    // Codex there runs on the ChatGPT login kept for `deps.userId`, whose token
    // works outside of LobeHub too, so a sender who may not use their devices
    // (e.g. a stranger writing to the bot) does not get to prompt it either.
    sandboxExecutionAvailable:
      !shareGate &&
      !input.callerTools?.length &&
      input.builtinTools !== 'none' &&
      supportsCloudHeterogeneousSandbox(heteroType) &&
      (heteroType !== 'codex' || canUseDevice),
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
    remoteDeviceId,
    remoteDeviceUserId,
    remoteDeviceWorkspaceId,
    wakeableCliDevices,
  };
};
