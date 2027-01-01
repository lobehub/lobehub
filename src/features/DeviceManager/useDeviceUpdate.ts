import type { DeviceListItem } from '@lobechat/types';
import { toast } from '@lobehub/ui';

import { lambdaQuery } from '@/libs/trpc/client';

import { refreshDeviceList } from './const';

/**
 * Saves an edit of a device's registration. Workspace devices commit via the
 * self-or-owner-gated, workspace-scoped mutation; personal devices stay
 * userId-scoped. Edits save without a Save button, so a failed write says so —
 * otherwise the prop-backed value silently snaps back.
 */
export const useDeviceUpdate = (device: DeviceListItem) => {
  const onSuccess = () => refreshDeviceList();
  const onError = (error: { message: string }) => toast.error(error.message);
  const updatePersonal = lambdaQuery.device.updateDevice.useMutation({ onError, onSuccess });
  const updateWorkspace = lambdaQuery.device.updateWorkspaceDevice.useMutation({
    onError,
    onSuccess,
  });
  return device.scope === 'workspace' ? updateWorkspace : updatePersonal;
};

export type DeviceUpdate = ReturnType<typeof useDeviceUpdate>;
