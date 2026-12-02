import { isDesktop, isHeterogeneousAgentModelId } from '@lobechat/const';
import type { LobeAgentAgencyConfig } from '@lobechat/types';

import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { getAgentOwnDevice, projectTopicFallsBackToSandbox } from '@/helpers/agentOwnDevice';
import {
  applySoleOwnDeviceDefault,
  applyTopicDeviceBinding,
  getTopicBoundDeviceId,
  isTopicDeviceUnknown,
  resolveCallerAgencyConfig,
  resolveWorkspaceScoped,
} from '@/helpers/executionTarget';
import { useIsGatewayModeEnabled } from '@/helpers/gatewayMode';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { deviceSelectors, useDeviceStore } from '@/store/device';
import { useElectronStore } from '@/store/electron';
import { useUserStore } from '@/store/user';

export interface UseEffectiveAgencyConfigResult {
  /**
   * Shared `agents.agencyConfig` merged with the caller's per-agent override,
   * then pinned to the topic's machine when that conversation already ran on
   * one (see `applyTopicDeviceBinding`).
   */
  agencyConfig: LobeAgentAgencyConfig | undefined;
  /** Whether the execution target is ready to be shown as an effective runtime summary. */
  canDisplayExecutionTarget: boolean;
  /** Whether this caller may open the execution-target selector. */
  canSelectExecutionTarget: boolean;
  /**
   * The device this caller had picked was removed, so `agencyConfig` shows the
   * fallback (the shared target, or the platform default) instead.
   */
  deviceBindingRemoved: boolean;
  /**
   * The caller's own per-agent execution target applies instead of the shared
   * default: a member's pick under the member-selection policy, or a manager's
   * this-machine pick (always kept per user). Ignores the topic binding.
   */
  executionTargetOverridden: boolean;
  /**
   * The workspace preference fetch is still in flight. Until it settles, a
   * workspace agent's `agencyConfig` may reflect only the shared row — callers
   * that act on `boundDeviceId` / `executionTarget` (device guards, defaults)
   * should wait instead of acting on a value that may flip.
   */
  isPreferenceLoading: boolean;
  /**
   * The conversation holds a cwd but no recorded machine, so `agencyConfig`
   * fell back to the agent default — which may not be where that cwd lives.
   */
  topicDeviceUnknown: boolean;
  /**
   * The effective config still comes from the workspace-shared fallback because
   * this member has not explicitly selected an execution target. Callers must
   * preserve workspace coercion so a legacy shared `local` value cannot execute
   * on whichever member happens to open the agent.
   */
  workspaceScoped: boolean;
}

export interface UseEffectiveAgencyConfigOptions {
  /**
   * The conversation whose machine binding applies. Defaults to the active
   * topic; pass `null` for agent-level surfaces (e.g. the profile editor) that
   * must show the default for new conversations.
   */
  topicId?: string | null;
}

/**
 * The agent's EFFECTIVE `agencyConfig` for the current caller.
 *
 * The workspace-shared `agents.agencyConfig` is one row per agent, but each
 * member picks their own execution device after the Agent is public
 * — that pick lives in
 * `workspace_user_settings.preference.agentDeviceOverrides[agentId]` and must
 * be merged over the shared row via `resolveAgentAgencyConfig` at read time.
 * Reading the shared row alone shows whichever device landed there (usually
 * the creator's machine) instead of this member's choice.
 *
 * The member policy applies only to public Workspace Agents, but the caller's
 * override merges for every workspace agent: managers and private-agent
 * owners also keep their `local` / this-machine pick in the override (the
 * shared row must never reference a personal device) — mirroring the write
 * side (`useSelectExecutionTarget`).
 *
 * Self-populates the workspace preference cache (SWR dedupes across callers;
 * personal mode short-circuits without a network call).
 */
export const useEffectiveAgencyConfig = (
  agentId?: string,
  { topicId }: UseEffectiveAgencyConfigOptions = {},
): UseEffectiveAgencyConfigResult => {
  const sharedAgencyConfig = useAgentStore((s) =>
    agentId ? agentByIdSelectors.getAgencyConfigById(agentId)(s) : undefined,
  );
  const agent = useAgentStore((s) =>
    agentId ? agentByIdSelectors.getAgentById(agentId)(s) : undefined,
  );
  const isModelOnlyHetero = useAgentStore(
    (s) =>
      !!agentId && isHeterogeneousAgentModelId(agentByIdSelectors.getAgentModelById(agentId)(s)),
  );
  // The web default for a personal agent with no stored target: the user's only
  // own online device. The server plan applies the same rule; a workspace agent
  // runs on the workspace pool, which holds none of the user's own devices.
  // Only a Gateway Mode send reaches that plan: with Gateway Mode off a plain
  // agent runs in the browser, which no device can serve.
  const gatewayModeEnabled = useIsGatewayModeEnabled(agentId);
  const soleOwnDeviceId = useDeviceStore((s) =>
    !isDesktop && gatewayModeEnabled && !agent?.workspaceId
      ? deviceSelectors.soleOwnDeviceId(s)
      : undefined,
  );
  const { canManageAgent, isAccessLoading } = useAgentManagementAccess(agentId);
  const usesWorkspaceMemberSelection =
    !!agent?.workspaceId && agent.visibility !== 'private' && !canManageAgent;

  // Prefer the SWR response over the store bucket: the SWR cache is keyed by
  // the ACTIVE workspace, while the zustand bucket is a single un-keyed slot —
  // when switching back to a workspace whose preference is already cached,
  // `isLoading` is false immediately but the bucket still holds the previous
  // workspace's data until revalidation lands. Optimistic writes stay visible
  // because `updateWorkspaceUserPreference` mutates the SWR cache too. The
  // bucket remains the fallback for the pre-first-response window; a `null`
  // response (no server row yet) means "no override", not "use the bucket".
  const { data: fetchedPreference, isLoading } = useUserStore(
    (s) => s.useFetchWorkspaceUserPreference,
  )();
  const storePreference = useUserStore((s) => s.workspaceUserPreference);
  const preference = fetchedPreference === undefined ? storePreference : (fetchedPreference ?? {});
  const storedOverride = agentId ? preference.agentDeviceOverrides?.[agentId] : undefined;
  // A pick whose device was removed counts as no pick: the chip then shows the
  // default the run will take, instead of an "unknown device" nothing can run
  // on. Booleans, so an unrelated device-list write does not re-render.
  const overrideDeviceRemoved = useDeviceStore(
    deviceSelectors.isDeviceRemoved(storedOverride?.boundDeviceId),
  );
  const sharedDeviceRemoved = useDeviceStore(
    deviceSelectors.isDeviceRemoved(sharedAgencyConfig?.boundDeviceId),
  );
  const {
    agencyConfig: callerAgencyConfig,
    deviceBindingRemoved,
    deviceOverride: override,
  } = resolveCallerAgencyConfig(
    sharedAgencyConfig,
    storedOverride,
    {
      canManage: canManageAgent,
      visibility: agent?.visibility,
      workspaceId: agent?.workspaceId,
    },
    {
      isDeviceRemoved: (deviceId) =>
        (overrideDeviceRemoved && deviceId === storedOverride?.boundDeviceId) ||
        (sharedDeviceRemoved && deviceId === sharedAgencyConfig?.boundDeviceId),
      localExecutionAvailable: isDesktop,
    },
  );
  const agentAgencyConfig = applySoleOwnDeviceDefault(
    callerAgencyConfig,
    soleOwnDeviceId,
    isModelOnlyHetero,
  );
  // Mirrors `resolveAgentAgencyConfig`: a fixed policy shelves a member's
  // override, while managers and private-agent owners keep theirs.
  const executionTargetOverridden =
    !!agent?.workspaceId &&
    override?.executionTarget !== undefined &&
    !(
      usesWorkspaceMemberSelection && sharedAgencyConfig?.executionTargetSelectionPolicy === 'fixed'
    );
  // Select inside the store callback so an explicit `topicId` (including
  // `null`) does not subscribe the caller to every active-topic switch.
  const bindingTopicId = useChatStore((s) => (topicId === undefined ? s.activeTopicId : topicId));
  const topicDeviceId = useChatStore((s) =>
    getTopicBoundDeviceId(
      bindingTopicId ? topicSelectors.getTopicById(bindingTopicId)(s) : undefined,
      agentId,
    ),
  );
  // A project-directory topic runs in its bound directory, so its execution
  // target is owned by the binding rather than the picker.
  const isProjectDirectoryTopic = useChatStore(
    (s) =>
      !!bindingTopicId &&
      !!topicSelectors.getTopicById(bindingTopicId)(s)?.projectWorkingDirectoryId,
  );
  const topicDeviceUnknown = useChatStore((s) =>
    isTopicDeviceUnknown(
      bindingTopicId ? topicSelectors.getTopicById(bindingTopicId)(s) : undefined,
      agentId,
      agentAgencyConfig,
    ),
  );
  // A project conversation its agent fell back to the sandbox for runs there.
  const ownDeviceId = getAgentOwnDevice(agentAgencyConfig)?.deviceId;
  const ownDeviceOnline = useDeviceStore((s) => {
    const device = ownDeviceId
      ? deviceSelectors.deviceList(s).find((item) => item.deviceId === ownDeviceId)
      : undefined;
    return !device || device.onlineUnknown ? undefined : !!device.online;
  });
  const projectSandboxTopic = useChatStore((s) =>
    projectTopicFallsBackToSandbox(
      agentAgencyConfig,
      bindingTopicId ? topicSelectors.getTopicById(bindingTopicId)(s) : undefined,
      ownDeviceOnline,
    ),
  );
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);
  const { agencyConfig: boundAgencyConfig, workspaceScoped } = applyTopicDeviceBinding(
    {
      agencyConfig: agentAgencyConfig,
      workspaceScoped: resolveWorkspaceScoped(usesWorkspaceMemberSelection, override),
    },
    topicDeviceId,
    currentDeviceId,
  );
  const agencyConfig = projectSandboxTopic
    ? { ...boundAgencyConfig, executionTarget: 'sandbox' as const }
    : boundAgencyConfig;
  // Managers and private-agent owners also keep their `local` pick in the
  // per-user override, so any workspace agent must wait for the preference
  // fetch — not just the member-selection case.
  const isPreferenceLoading = isAccessLoading || (!!agent?.workspaceId && isLoading);

  return {
    agencyConfig,
    canDisplayExecutionTarget: !!agentId && !isPreferenceLoading,
    canSelectExecutionTarget:
      !!agentId &&
      !isProjectDirectoryTopic &&
      !isPreferenceLoading &&
      agencyConfig?.executionTargetSelectionPolicy !== 'fixed',
    // A conversation pinned to its own machine does not run on the fallback.
    deviceBindingRemoved: deviceBindingRemoved && boundAgencyConfig === agentAgencyConfig,
    executionTargetOverridden,
    isPreferenceLoading,
    topicDeviceUnknown,
    workspaceScoped,
  };
};
