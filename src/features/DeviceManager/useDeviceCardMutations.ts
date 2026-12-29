import type { DeviceListItem } from '@lobechat/types';
import { toast } from '@lobehub/ui';

import { refreshManagedDeviceQuota } from '@/business/client/hooks/useManagedDeviceQuota';
import { lambdaQuery } from '@/libs/trpc/client';

import { refreshDeviceList, refreshOwnDeviceQuota } from './const';
import { getDeviceActionErrorMessage } from './deviceActionError';

/**
 * Remove / visibility mutations behind the device card's confirm modals.
 *
 * The confirm modal stays open on a rejected `onOk` but shows nothing, so
 * every mutation behind one must surface its own failure (e.g. a device still
 * pinned by a workspace agent can be neither hidden nor removed).
 */
export const useDeviceCardMutations = (scope: DeviceListItem['scope']) => {
  const onError = (error: unknown) => toast.error(getDeviceActionErrorMessage(error));
  const onQuotaAffectingSuccess = () => {
    void refreshDeviceList();
    void refreshOwnDeviceQuota();
    void refreshManagedDeviceQuota();
  };

  // Workspace devices are self-or-owner-gated + workspace-scoped on the
  // server; personal devices stay userId-scoped. Route by the device's own
  // scope.
  const removePersonal = lambdaQuery.device.removeDevice.useMutation({
    onError,
    onSuccess: onQuotaAffectingSuccess,
  });
  const removeWorkspace = lambdaQuery.device.removeWorkspaceDevice.useMutation({
    onError,
    onSuccess: onQuotaAffectingSuccess,
  });
  // Publishing a private workspace device takes a public quota slot, and
  // pulling a public one back to private frees it — refresh the quota too.
  const setVisibility = lambdaQuery.device.setWorkspaceDeviceVisibility.useMutation({
    onError,
    onSuccess: onQuotaAffectingSuccess,
  });

  return {
    removeDevice: scope === 'workspace' ? removeWorkspace : removePersonal,
    setVisibility,
  };
};
