import { isDesktop } from '@lobechat/const';
import { toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useCommitWorkingDirectory } from '@/features/ChatInput/ControlBar/useCommitWorkingDirectory';
import { useSelectExecutionTarget } from '@/features/ChatInput/hooks/useSelectExecutionTarget';
import { useResourceAccess } from '@/features/ResourcePermission/useResourceAccess';
import { resolveTargetDeviceId } from '@/helpers/agentWorkingDirectory';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { builtinAgentSelectors } from '@/store/agent/selectors';
import { setPendingSandboxSelection } from '@/store/chat/pendingSandboxSelection';
import { setPendingTopicRepos } from '@/store/chat/pendingTopicRepos';
import { deviceSelectors, useDeviceStore } from '@/store/device';
import { useElectronStore } from '@/store/electron';

import { type useStartTopicInDirectory } from '../useStartTopicInDirectory';

/**
 * Whether a plain folder on a device can start a topic for this agent:
 * - `ok`: it can.
 * - `noEditAccess`: the folder would be saved into the workspace agent's shared
 *   config, which this member may use but not edit.
 * - `unavailable`: there is nowhere to save it — another member-personal
 *   device of a workspace agent, whose folder must never reach the shared row.
 */
export type DevicePathStartAvailability = 'noEditAccess' | 'ok' | 'unavailable';

/**
 * The by-device sidebar's "start a topic in this folder" action for a plain
 * folder (one no project directory stands for). Nothing pins the device the
 * way a project directory does, so the agent itself is pointed there: its
 * execution target moves to the folder's device (when it runs elsewhere), the
 * folder becomes its working directory on that device, and a blank composer
 * opens — the first send creates the topic with both.
 */
export const useStartTopicOnDevicePath = ({
  agentId,
  openDraft,
}: Pick<ReturnType<typeof useStartTopicInDirectory>, 'agentId' | 'openDraft'>) => {
  const { t } = useTranslation('common');
  const id = agentId ?? '';
  // `null`: the "+" starts a new conversation, never the open topic's device.
  const { agencyConfig, workspaceScoped } = useEffectiveAgencyConfig(id, { topicId: null });
  const { commitAgentDefault, isPreferenceLoading } = useCommitWorkingDirectory(id, null);
  const selectExecutionTarget = useSelectExecutionTarget(id);
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);
  const devices = useDeviceStore(deviceSelectors.deviceList);

  // Saving into the shared row needs edit access to a workspace-shared agent,
  // the same gate the composer's directory picker has.
  const isWorkspaceAgent = useAgentStore((s) => !!s.agentMap[id]?.workspaceId);
  const isGatedAgent = useAgentStore((s) => {
    const agent = s.agentMap[id];
    return (
      !!agent?.workspaceId &&
      agent.visibility !== 'private' &&
      id !== builtinAgentSelectors.inboxAgentId(s)
    );
  });
  const { allowed: canEditContent } = usePermission('edit_own_content');
  const { canEditResource, isAccessResolved } = useResourceAccess(
    'agent',
    isGatedAgent ? id : undefined,
  );
  const canEditSharedConfig = canEditContent && canEditResource && isAccessResolved;

  const getAvailability = useCallback(
    (deviceId: string): DevicePathStartAvailability => {
      // A personal agent's config is its owner's alone.
      if (!isWorkspaceAgent) return 'ok';
      // This desktop's own folder: the member's per-user slot, which a run on
      // this machine reads in-process — no shared write, no edit access needed.
      if (isDesktop && deviceId === currentDeviceId) return 'ok';
      // Any other device's folder lands in the shared row, which only takes a
      // workspace device.
      const device = devices.find((item) => item.deviceId === deviceId);
      if (device?.scope !== 'workspace') return 'unavailable';
      return canEditSharedConfig ? 'ok' : 'noEditAccess';
    },
    [canEditSharedConfig, currentDeviceId, devices, isWorkspaceAgent],
  );

  const startOnDevicePath = useCallback(
    async (deviceId: string, path: string) => {
      if (!agentId || isPreferenceLoading || getAvailability(deviceId) !== 'ok') return;
      try {
        const runsOnDevice =
          (agencyConfig?.executionTarget === 'device' ||
            agencyConfig?.executionTarget === 'local') &&
          resolveTargetDeviceId(agencyConfig, currentDeviceId, { workspaceScoped }) === deviceId;
        if (!runsOnDevice) {
          // This desktop runs its own folders in-process, like picking
          // "this machine" in the composer; any other device via the gateway.
          const local = isDesktop && deviceId === currentDeviceId;
          const saved = await selectExecutionTarget(
            local ? 'local' : 'device',
            local ? undefined : deviceId,
          );
          // A refused or failed pick already explained itself (or is a fixed
          // agent the row never offered); the folder must not land on a device
          // the agent does not run on.
          if (!saved) return;
        }
        await commitAgentDefault(path, { deviceId, rethrow: true, showErrorMessage: false });
        // A cloud repository or sandbox storage picked in an earlier blank
        // composer would outrank the folder on the first send.
        setPendingTopicRepos(agentId, []);
        setPendingSandboxSelection(agentId);
        openDraft();
      } catch (error) {
        console.error('Failed to start a topic in the folder', error);
        toast.error(t('saveAgentConfigFail'));
      }
    },
    [
      agentId,
      agencyConfig,
      commitAgentDefault,
      currentDeviceId,
      getAvailability,
      isPreferenceLoading,
      openDraft,
      selectExecutionTarget,
      t,
      workspaceScoped,
    ],
  );

  return { getAvailability, startOnDevicePath };
};
