import { isDesktop } from '@lobechat/const';
import { toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useCommitWorkingDirectory } from '@/features/ChatInput/ControlBar/useCommitWorkingDirectory';
import { useSelectExecutionTarget } from '@/features/ChatInput/hooks/useSelectExecutionTarget';
import { resolveTargetDeviceId } from '@/helpers/agentWorkingDirectory';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useElectronStore } from '@/store/electron';

import { type useStartTopicInDirectory } from '../useStartTopicInDirectory';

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

  const startOnDevicePath = useCallback(
    async (deviceId: string, path: string) => {
      if (!agentId || isPreferenceLoading) return;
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
      isPreferenceLoading,
      openDraft,
      selectExecutionTarget,
      t,
      workspaceScoped,
    ],
  );

  return startOnDevicePath;
};
