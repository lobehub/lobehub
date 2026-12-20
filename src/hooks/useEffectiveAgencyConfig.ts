import { isDesktop, isHeterogeneousAgentModelId } from '@lobechat/const';
import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { applicableAgentDeviceOverride, resolveAgentAgencyConfig } from '@lobechat/types';

import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { getAgentOwnDevice, projectTopicFallsBackToSandbox } from '@/helpers/agentOwnDevice';
import {
  applyTopicDeviceBinding,
  applyWebDefaultTarget,
  getTopicBoundDeviceId,
  isSandboxDefaultAvailable,
  isTopicDeviceUnknown,
  resolveWorkspaceScoped,
} from '@/helpers/executionTarget';
import { getGatewayServerConfig, useIsGatewayModeEnabled } from '@/helpers/gatewayMode';
import { useDeviceEngine } from '@/hooks/useLoopBinding';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { deviceSelectors, loopDeviceSelectors, useDeviceStore } from '@/store/device';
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
  /** Gateway whose presence and device bindings apply to this conversation. */
  deviceEngine?: 'go-v1';
  /**
   * The caller's own per-agent execution target applies instead of the shared
   * row: a private workspace agent owner's this-machine pick, or an "Only me"
   * pick on a public workspace agent. Ignores the topic binding.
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
 * A public Workspace Agent runs on the shared `agents.agencyConfig` row unless
 * the caller chose "Only me"; a private Workspace Agent's owner may keep a
 * this-machine pick. Both live in `agentDeviceOverrides` and merge over the
 * row through `resolveAgentAgencyConfig`.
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
  const bindingTopicId = useChatStore((s) => (topicId === undefined ? s.activeTopicId : topicId));
  const engine = useDeviceEngine(agentId, bindingTopicId);
  const listSelectors = engine ? loopDeviceSelectors : deviceSelectors;
  const gatewayModeEnabled = useIsGatewayModeEnabled(agentId) || !!engine;
  const soleOwnDeviceId = useDeviceStore((s) =>
    !isDesktop && gatewayModeEnabled && !agent?.workspaceId
      ? listSelectors.soleOwnDeviceId(s)
      : undefined,
  );
  // The web default falls back to the cloud sandbox, the same way the server's
  // plan does (`resolveExecutionPlan`), which applies it only behind a device
  // gateway. Desktop keeps `local`.
  // Deployment config is loaded at startup, so it is read without the
  // server-config context (this hook also runs outside that provider).
  const serverConfig = getGatewayServerConfig();
  const webSandboxDefaultAvailable =
    !isDesktop &&
    gatewayModeEnabled &&
    !!serverConfig?.deviceGatewayConfigured &&
    isSandboxDefaultAvailable(
      serverConfig?.sandbox ?? 'market',
      !!serverConfig?.enableMarketTrustedClient,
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
  const override = agentId
    ? applicableAgentDeviceOverride(preference.agentDeviceOverrides?.[agentId], {
        selectionPolicy: sharedAgencyConfig?.executionTargetSelectionPolicy,
        visibility: agent?.visibility,
        workspaceId: agent?.workspaceId,
      })
    : undefined;
  const agentAgencyConfig = applyWebDefaultTarget(
    resolveAgentAgencyConfig(sharedAgencyConfig, override, {
      canManage: canManageAgent,
      visibility: agent?.visibility,
      workspaceId: agent?.workspaceId,
    }),
    {
      isHetero: isModelOnlyHetero,
      sandboxAvailable: webSandboxDefaultAvailable,
      soleOwnDeviceId,
    },
  );
  const executionTargetOverridden = !!agent?.workspaceId && override?.executionTarget !== undefined;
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
      ? listSelectors.deviceList(s).find((item) => item.deviceId === ownDeviceId)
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
    ...(engine && { deviceEngine: engine }),
    executionTargetOverridden,
    isPreferenceLoading,
    topicDeviceUnknown,
    workspaceScoped,
  };
};
