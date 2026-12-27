'use client';

import { isDesktop } from '@lobechat/const';
import type { DeviceExecutionTarget } from '@lobechat/types';
import { isSharedExecutionTarget, isSharedExecutionTargetAgent } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { t } from 'i18next';
import { useCallback } from 'react';

import type { ExecutionScope } from '@/features/HeterogeneousAgent/ExecutionEnvironment/executionScope';
import { useAgentManagementAccess } from '@/features/ResourcePermission/useAgentManagementAccess';
import { useLocalMachineDeviceIds } from '@/hooks/useLocalMachineDeviceIds';
import { gatewayConnectionService } from '@/services/electron/gatewayConnection';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { deviceSelectors, getDeviceStoreState } from '@/store/device';
import { useElectronStore } from '@/store/electron';
import { useUserStore } from '@/store/user';

export interface SelectExecutionTargetOptions {
  /**
   * Confine this agent's shell commands to the device sandbox. Only meaningful
   * alongside `target: 'local'`; the picker passes `false` for the plain local
   * row so switching back off is an explicit write rather than a leftover.
   *
   * Omitted entirely for the other targets, which leaves any stored value
   * dormant — flipping to Cloud Sandbox and back must not silently forget that
   * the user had fenced their machine.
   */
  localSandbox?: boolean;
  /**
   * Let sandboxed commands reach the package-registry allowlist. Same
   * omitted-means-untouched rule as {@link localSandbox}.
   */
  localSandboxNetwork?: boolean;
  /**
   * The call is an automatic default (agent has no target yet), not a user's
   * pick. Persistence failures stay silent — a generic "your change was not
   * applied" toast would be about a change the user never made.
   */
  silent?: boolean;
}

export interface UseSelectExecutionTargetOptions {
  /**
   * Whose environment a pick on a published Workspace Agent changes:
   * `workspace` moves the shared default for every member who has not chosen
   * "Only me"; `self` sets the caller's own "Only me" pick. Omitted, the pick
   * follows the caller's current source, and this computer is always `self`.
   */
  scope?: ExecutionScope;
}

/**
 * Persist an execution-target selection for an agent. Shared by the device
 * switcher and the sandbox notice so the `local` device-id resolution (which
 * has to find this machine's gateway `deviceId`) lives in one place.
 *
 * Storage split:
 * - **Personal agent** — the shared `agents.agencyConfig` row.
 * - **Public Workspace agent** — the `workspace` scope writes the shared row
 *   through the narrow `updateAgentExecutionTarget` route (members may under
 *   the `member` policy, only managers under `fixed`), and only with targets
 *   every member can reach. The `self` scope writes the caller's
 *   `agentDeviceOverrides[agentId]` marked `scope: 'self'`; it may name this
 *   computer or a private device, and is refused while the policy is `fixed`.
 * - **Private Workspace agent** — the shared row, except its owner's
 *   this-machine pick, which the row must never reference
 *   (`WorkspaceAgentRequiresWorkspaceDevice`) and so lands in the owner's
 *   override, marked `self` so it survives publication as their Only-me
 *   pick; a later row pick clears that override's routing keys.
 *
 * Resolves `true` only when the pick was persisted, so a caller with follow-up
 * writes (re-pinning a topic) can stop when the save was refused or failed.
 */
export const useSelectExecutionTarget = (
  agentId: string,
  { scope }: UseSelectExecutionTargetOptions = {},
) => {
  const agencyConfig = useAgentStore(agentByIdSelectors.getAgencyConfigById(agentId));
  const isHetero = useAgentStore(agentByIdSelectors.isAgentHeterogeneousById(agentId));
  const isWorkspaceAgent = useAgentStore((s) => Boolean(s.agentMap[agentId]?.workspaceId));
  const isPublicWorkspaceAgent = useAgentStore((s) => {
    const agent = s.agentMap[agentId];
    return !!agent && isSharedExecutionTargetAgent(agent);
  });
  const { canManageAgent, isAccessLoading } = useAgentManagementAccess(agentId);
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);

  const updateWorkspaceUserPreference = useUserStore((s) => s.updateWorkspaceUserPreference);
  const workspaceUserPreference = useUserStore((s) => s.workspaceUserPreference);

  const gatewayDeviceInfo = useElectronStore((s) => s.gatewayDeviceInfo);
  const currentDeviceId = isDesktop ? gatewayDeviceInfo?.deviceId : undefined;
  const localMachineDeviceIds = useLocalMachineDeviceIds();

  return useCallback(
    async (
      target: DeviceExecutionTarget,
      deviceId?: string,
      options?: SelectExecutionTargetOptions,
    ): Promise<boolean> => {
      if (isAccessLoading) return false;

      const policyFixed = agencyConfig?.executionTargetSelectionPolicy === 'fixed';
      if (isPublicWorkspaceAgent && policyFixed && !canManageAgent) return false;

      const pickedDevice =
        target === 'device' && deviceId
          ? deviceSelectors.getDeviceById(deviceId)(getDeviceStoreState())
          : undefined;
      const picksThisMachine =
        target === 'local' ||
        (!!deviceId &&
          localMachineDeviceIds.includes(deviceId) &&
          pickedDevice?.visibility === 'private');
      const currentOverride = workspaceUserPreference.agentDeviceOverrides?.[agentId];
      const hasOwnPick =
        !policyFixed &&
        currentOverride?.scope === 'self' &&
        currentOverride.executionTarget !== undefined;
      const pickScope: ExecutionScope | undefined = isPublicWorkspaceAgent
        ? (scope ?? (hasOwnPick || picksThisMachine ? 'self' : 'workspace'))
        : undefined;

      if (pickScope === 'self' && policyFixed) {
        if (!options?.silent)
          toast.error(t('heteroAgent.executionTarget.scope.fixedNote', { ns: 'chat' }));
        return false;
      }

      if (pickScope === 'workspace') {
        if (!isSharedExecutionTarget(target) || pickedDevice?.visibility === 'private') {
          if (!options?.silent)
            toast.error(t('heteroAgent.executionTarget.sharedLocalUnavailable', { ns: 'chat' }));
          return false;
        }
        try {
          await updateAgentConfigById(
            agentId,
            {
              agencyConfig: {
                ...agencyConfig,
                executionTarget: target,
                ...(target === 'device' && deviceId ? { boundDeviceId: deviceId } : {}),
              },
            },
            {
              rethrow: true,
              sharedExecutionTarget: true,
              ...(options?.silent ? { showErrorMessage: false } : {}),
            },
          );
        } catch {
          return false;
        }
        return true;
      }

      const boundDeviceId = agencyConfig?.boundDeviceId;
      let nextBoundDeviceId = target === 'device' ? deviceId : boundDeviceId;
      if (target === 'local') {
        nextBoundDeviceId = currentDeviceId;
        if (!nextBoundDeviceId) {
          try {
            nextBoundDeviceId = (await gatewayConnectionService.getDeviceInfo())?.deviceId;
          } catch {
            nextBoundDeviceId = undefined;
          }
        }
        // Hetero agents must execute somewhere; without a resolvable local
        // device there is nothing to pin `local` to, so don't switch.
        if (isHetero && !nextBoundDeviceId) return false;
      }

      // Store the intent verbatim (`local` stays `local`), not a
      // pre-resolved `device`. Two reasons:
      //
      // 1. Semantic parity with personal agents. `local` and `device` are
      //    distinct at dispatch time — `local` runs in-process on the
      //    desktop, `device` tunnels through the gateway (even when the
      //    bound device *is* this desktop). Persisting `device` would rob a
      //    workspace-mode `local` pick of the faster in-process path when
      //    the run happens on this desktop, and change personal-agent
      //    behaviour (which used to store `local` verbatim).
      // 2. On surfaces without a client (web / server dispatch),
      //    `resolveExecutionTarget` already coerces a stored `local` +
      //    `boundDeviceId` to `device` when a gateway is available, so the
      //    server-side dispatch path Just Works — no need to pre-coerce here.
      // `undefined` leaves the stored value untouched; `false` actively clears
      // it. Only the two local rows have an opinion, so a Cloud Sandbox pick
      // never rewrites the fence the user set on their own machine.
      const localSandboxPatch = {
        ...(options?.localSandbox === undefined ? {} : { localSandbox: options.localSandbox }),
        ...(options?.localSandboxNetwork === undefined
          ? {}
          : { localSandboxNetwork: options.localSandboxNetwork }),
      };

      if (pickScope === 'self' || (isWorkspaceAgent && picksThisMachine)) {
        const nextOverrides = {
          ...workspaceUserPreference.agentDeviceOverrides,
          [agentId]: {
            ...currentOverride,
            executionTarget: target,
            ...(nextBoundDeviceId ? { boundDeviceId: nextBoundDeviceId } : {}),
            ...localSandboxPatch,
            scope: 'self' as const,
          },
        };
        try {
          await updateWorkspaceUserPreference({ agentDeviceOverrides: nextOverrides });
        } catch {
          if (!options?.silent) toast.error(t('saveAgentConfigFail', { ns: 'common' }));
          return false;
        }
        return true;
      }

      const nextConfig = {
        agencyConfig: {
          ...agencyConfig,
          executionTarget: target,
          ...(nextBoundDeviceId ? { boundDeviceId: nextBoundDeviceId } : {}),
          ...localSandboxPatch,
        },
      };

      // A silent caller is defaulting the target on mount, not answering a
      // pick — telling the user "your change was not applied" would be
      // reporting a change they never made (automatic corrections must not trigger phantom save-error toasts).
      //
      // `rethrow` so a failed shared save (network error, server validation)
      // stops here: the store already rolled the optimistic config back and
      // toasted, and clearing the caller's override below would additionally
      // destroy their previously valid personal target over a save that never
      // happened.
      try {
        await updateAgentConfigById(agentId, nextConfig, {
          rethrow: true,
          ...(options?.silent ? { showErrorMessage: false } : {}),
        });
      } catch {
        return false;
      }

      // A private-agent owner's earlier `local` pick lives in their own override
      // and would keep shadowing the shared target they just wrote — drop the override's
      // routing keys. The sandbox fence stays: it qualifies their machine, not
      // this pick.
      const prevOverride = currentOverride;
      if (
        isWorkspaceAgent &&
        prevOverride &&
        (prevOverride.executionTarget !== undefined || prevOverride.boundDeviceId !== undefined)
      ) {
        const {
          boundDeviceId: _device,
          executionTarget: _target,
          scope: _scope,
          ...dormant
        } = prevOverride;
        try {
          await updateWorkspaceUserPreference({
            agentDeviceOverrides: {
              ...workspaceUserPreference.agentDeviceOverrides,
              [agentId]: dormant,
            },
          });
        } catch {
          // The preference store rolled the override back, so the old `local`
          // pick would keep shadowing the shared target that DID persist —
          // split state. Compensate by restoring the previous shared config
          // (best effort, no double toast) so the surviving override shadows
          // the same target the user had before this pick.
          await updateAgentConfigById(
            agentId,
            { agencyConfig: { ...agencyConfig } },
            { showErrorMessage: false },
          );
          if (!options?.silent) toast.error(t('saveAgentConfigFail', { ns: 'common' }));
          return false;
        }
      }
      return true;
    },
    [
      agentId,
      agencyConfig,
      canManageAgent,
      currentDeviceId,
      isHetero,
      isAccessLoading,
      isPublicWorkspaceAgent,
      isWorkspaceAgent,
      localMachineDeviceIds,
      scope,
      updateAgentConfigById,
      updateWorkspaceUserPreference,
      workspaceUserPreference,
    ],
  );
};

export const useClearExecutionTargetOverride = (agentId: string) => {
  const updateWorkspaceUserPreference = useUserStore((s) => s.updateWorkspaceUserPreference);
  const workspaceUserPreference = useUserStore((s) => s.workspaceUserPreference);

  return useCallback(async (): Promise<boolean> => {
    const current = workspaceUserPreference.agentDeviceOverrides?.[agentId];
    if (!current || (current.executionTarget === undefined && current.boundDeviceId === undefined))
      return true;

    const { boundDeviceId: _device, executionTarget: _target, scope: _scope, ...dormant } = current;
    try {
      await updateWorkspaceUserPreference({
        agentDeviceOverrides: {
          ...workspaceUserPreference.agentDeviceOverrides,
          [agentId]: dormant,
        },
      });
    } catch {
      toast.error(t('saveAgentConfigFail', { ns: 'common' }));
      return false;
    }
    return true;
  }, [agentId, updateWorkspaceUserPreference, workspaceUserPreference]);
};
