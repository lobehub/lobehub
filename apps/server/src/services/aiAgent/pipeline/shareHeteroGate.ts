import { isAgentShareVisitorHeteroType, isHeterogeneousAgentModelId } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import type { DeviceClient, LobeAgentAgencyConfig, RequestTrigger } from '@lobechat/types';
import {
  ChatErrorType,
  DENY_TOOL_PERMISSIONS_RUNTIME,
  HETERO_BRAIN_EXEC_RUNTIME,
  HETERO_BRAIN_LOCAL_PROXY_RUNTIME,
  HETERO_CALLER_TOOLS_RUNTIME,
  HETERO_HAND_PROXY_RUNTIME,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { resolveExecutionPlan } from '@/helpers/executionTarget';
import { findWakeableManagedDevices } from '@/server/services/deviceGateway/managedDeviceWake';
import { getScopedOnlineDevices } from '@/server/services/deviceGateway/scopedDevices';

import type { AgentShareGate } from '../shareGate/types';
import { type AgentRunSystemInfoRead, probeAgentRunRuntimes } from './codexDeviceRuntime';

export interface AssertShareHeteroAllowedParams {
  agencyConfig?: LobeAgentAgencyConfig;
  db: LobeChatDatabase;
  heterogeneousType?: string;
  model: string;
  /** The creator, whose devices the run uses. */
  ownerUserId: string;
  requestedDeviceId?: string;
  shareGate?: AgentShareGate;
  trigger?: string;
  workspaceId?: string;
}

/**
 * Share-visitor fail-closed gate for heterogeneous agents, checked BEFORE any
 * topic/message row is written (and so before the visitor's topic quota is
 * spent). A visitor may run a locally executed runtime (Claude Code, Codex and
 * the other local CLIs) only when the share grants
 * them the Agent's device (`shareGate.canUseDevice`), and only there: the CLI
 * then has a shell on the creator's machine, which is exactly what that grant
 * hands over. Remote platform runtimes (OpenClaw / Hermes), and every visitor without the
 * grant, is refused.
 *
 * The run goes to the Agent's device or nowhere — never the cloud sandbox,
 * which would hold creator credentials in a box the visitor's prompt
 * controls. An offline or unset device is a clear refusal the visitor can
 * retry, instead of a failed turn counted against the topic. A sleeping managed
 * cloud device is not a refusal: the dispatch wakes it, as it does for the
 * creator's own runs.
 *
 * Returns the device the share run goes to, so the dispatch routes there too:
 * an `auto` Agent's single online device is found only here, because the
 * dispatch does not look at online devices.
 */
export const assertShareHeteroAllowed = async ({
  agencyConfig,
  db,
  heterogeneousType,
  model,
  ownerUserId,
  requestedDeviceId,
  shareGate,
  trigger,
  workspaceId,
}: AssertShareHeteroAllowedParams): Promise<string | undefined> => {
  if (!shareGate) return;
  const type = heterogeneousType ?? (isHeterogeneousAgentModelId(model) ? model : undefined);
  if (!type) return;
  if (!shareGate.canUseDevice || !isAgentShareVisitorHeteroType(type))
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: ChatErrorType.ShareHeterogeneousAgentUnsupported,
    });

  // Online devices are passed in so an `auto` Agent with one online device
  // resolves to it.
  const onlineDeviceIds = (await getScopedOnlineDevices(db, ownerUserId, workspaceId))
    .filter((device) => device.online)
    .map((device) => device.deviceId);
  const wakeableDevices = await findWakeableManagedDevices(
    { db, userId: ownerUserId, workspaceId },
    [requestedDeviceId, agencyConfig?.boundDeviceId],
    onlineDeviceIds,
  );
  const plan = resolveExecutionPlan({
    agencyConfig,
    canUseDevice: true,
    clientExecutionAvailable: false,
    isHetero: true,
    onlineDeviceIds,
    requestedDeviceId,
    sandboxExecutionAvailable: false,
    trigger: trigger as RequestTrigger | undefined,
    wakeableDeviceIds: wakeableDevices.map((device) => device.deviceId),
  });
  if (plan.kind !== 'device' && plan.kind !== 'device-wakeable')
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: ChatErrorType.ShareHeteroDeviceUnavailable,
    });

  return plan.deviceId;
};

/** Whether a run that must deny tool permissions may go to the device, and on which client. */
export type DenyToolPermissionsSupport =
  /** Pin the dispatch to this client: it advertised the capability. */
  | { clientKinds: DeviceClient[]; kind: 'supported' }
  /** No client answered: the device is offline, or its connection did not reply. */
  | { kind: 'unreachable' }
  /** The client the run would reach is too old to deny permission requests. */
  | { kind: 'outdated' };

/**
 * Checks that the connection a share visitor's Claude Code run reaches honors
 * `denyToolPermissions`. An older `lh` ignores the flag and raises permission
 * cards the visitor could approve, on the owner's machine, so such a run must
 * not go out.
 *
 * Call stack:
 *
 * dispatchToCliDevice
 *   -> {@link checkDenyToolPermissionsSupport}
 *     -> probeAgentRunRuntimes
 */
export const checkDenyToolPermissionsSupport = async (
  read: (clientKinds: DeviceClient[]) => Promise<AgentRunSystemInfoRead>,
): Promise<DenyToolPermissionsSupport> => {
  const { clientKinds, runtimes } = await probeAgentRunRuntimes(read);
  if (!clientKinds) return { kind: 'unreachable' };
  return runtimes?.includes(DENY_TOOL_PERMISSIONS_RUNTIME)
    ? { clientKinds, kind: 'supported' }
    : { kind: 'outdated' };
};

/**
 * Checks that the connection a run with caller tools reaches mounts them: an
 * older `lh` would run the agent without the tools its caller waits on.
 */
export const checkCallerToolsSupport = async (
  read: (clientKinds: DeviceClient[]) => Promise<AgentRunSystemInfoRead>,
): Promise<DenyToolPermissionsSupport> => {
  const { clientKinds, runtimes } = await probeAgentRunRuntimes(read);
  if (!clientKinds) return { kind: 'unreachable' };
  return runtimes?.includes(HETERO_CALLER_TOOLS_RUNTIME)
    ? { clientKinds, kind: 'supported' }
    : { kind: 'outdated' };
};

/**
 * Checks that a Brain node enforces Brain-Hand lockdown (`--tools ""`,
 * `--setting-sources ""`, empty scratch cwd) and mounts direct Hand MCP tools
 * on `lobe_cc`. Fails closed when unreachable or outdated so an unlocked CLI
 * can never spawn with credentials on a Brain node.
 */
export const checkHandProxySupport = async (
  read: (clientKinds: DeviceClient[]) => Promise<AgentRunSystemInfoRead>,
  options?: {
    /** Every local-proxy capability the run's credential needs (`requiredLocalProxyRuntimesOf`). */
    localProxyRuntimes?: readonly string[];
  },
): Promise<DenyToolPermissionsSupport> => {
  const { clientKinds, runtimes } = await probeAgentRunRuntimes(read);
  if (!clientKinds) return { kind: 'unreachable' };
  const hasHandProxy = runtimes?.includes(HETERO_HAND_PROXY_RUNTIME);
  const required = options?.localProxyRuntimes ?? [];
  const hasLocalProxies = required.every((cap) => runtimes?.includes(cap));
  return hasHandProxy && hasLocalProxies
    ? { clientKinds, kind: 'supported' }
    : { kind: 'outdated' };
};

/**
 * Checks that a Brain node supports converged Brain-Hand `lh device exec` mode
 * (`hetero-brain-exec-v1`): runs native CLI harness in an isolated empty scratch
 * directory, pre-binds `sessionDevice` (deviceId + cwd + workspaceId), and
 * refuses raw OAuth credentials on `LOBEHUB_BRAIN_ONLY=1` nodes.
 *
 * When `localProxyRuntimes` / `localProxyRuntime` / `requireLocalProxy` is set,
 * requires every listed capability (e.g. `hetero-brain-local-proxy-v1` and,
 * when `egressProxy` is present, `hetero-brain-egress-proxy-v1`) so an older
 * client never runs without the expected proxy or egress isolation.
 */
export const checkBrainExecSupport = async (
  read: (clientKinds: DeviceClient[]) => Promise<AgentRunSystemInfoRead>,
  options?: {
    /** The local-proxy capability the run's credential needs (`localProxyRuntimeOf`). */
    localProxyRuntime?: string;
    /** Every local-proxy capability the run's credential needs (`requiredLocalProxyRuntimesOf`). */
    localProxyRuntimes?: readonly string[];
    /** @deprecated Use `localProxyRuntimes`; `true` means the Claude Code proxy. */
    requireLocalProxy?: boolean;
  },
): Promise<DenyToolPermissionsSupport> => {
  const { clientKinds, runtimes } = await probeAgentRunRuntimes(read);
  if (!clientKinds) return { kind: 'unreachable' };
  const hasBrainExec = runtimes?.includes(HETERO_BRAIN_EXEC_RUNTIME);
  const requiredProxies =
    options?.localProxyRuntimes ??
    (options?.localProxyRuntime
      ? [options.localProxyRuntime]
      : options?.requireLocalProxy
        ? [HETERO_BRAIN_LOCAL_PROXY_RUNTIME]
        : []);
  const hasLocalProxy = requiredProxies.every((cap) => runtimes?.includes(cap));
  return hasBrainExec && hasLocalProxy ? { clientKinds, kind: 'supported' } : { kind: 'outdated' };
};

/**
 * Checks that the connection a direct run reaches supports every local-proxy
 * capability its credential needs (e.g. `hetero-brain-local-proxy-v1` plus
 * `hetero-brain-egress-proxy-v1` when `egressProxy` is set), so an older client
 * never receives a credential it cannot isolate as requested.
 */
export const checkLocalProxySupport = async (
  read: (clientKinds: DeviceClient[]) => Promise<AgentRunSystemInfoRead>,
  runtime: string | readonly string[] = HETERO_BRAIN_LOCAL_PROXY_RUNTIME,
): Promise<DenyToolPermissionsSupport> => {
  const { clientKinds, runtimes } = await probeAgentRunRuntimes(read);
  if (!clientKinds) return { kind: 'unreachable' };
  const required = typeof runtime === 'string' ? [runtime] : runtime;
  return required.every((cap) => runtimes?.includes(cap))
    ? { clientKinds, kind: 'supported' }
    : { kind: 'outdated' };
};
