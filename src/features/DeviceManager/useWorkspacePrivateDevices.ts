import { toast } from '@lobehub/ui';
import type { SWRConfiguration } from 'swr';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useIsWorkspaceAdmin } from '@/business/client/hooks/useIsWorkspaceAdmin';
import { useIsWorkspaceOwner } from '@/business/client/hooks/useIsWorkspaceOwner';
import { useClientDataSWR } from '@/libs/swr';
import { lambdaQuery } from '@/libs/trpc/client';
import { deviceService } from '@/services/device';

import { refreshDeviceList, refreshOwnDeviceQuota, refreshWorkspacePrivateDevices } from './const';
import { getDeviceActionErrorMessage } from './deviceActionError';

export const WORKSPACE_PRIVATE_DEVICES_KEY = 'device/workspacePrivateDevices';

/**
 * Whether the current user holds workspace owner or admin privileges and may
 * view redacted entries for — and remove — other members' private workspace
 * devices.
 */
export const useCanManageWorkspacePrivateDevices = (): boolean => {
  const isOwner = useIsWorkspaceOwner();
  const isAdmin = useIsWorkspaceAdmin();

  return isOwner || isAdmin;
};

/**
 * Redacted list of other members' private devices in the active workspace.
 * Fetches only for workspace owners/admins on workspace device surfaces so
 * ordinary members and personal views never call the admin endpoint.
 */
export const useWorkspacePrivateDevices = (enabled: boolean, config?: SWRConfiguration) => {
  const workspaceId = useActiveWorkspaceId();

  return useClientDataSWR(
    enabled && workspaceId ? [WORKSPACE_PRIVATE_DEVICES_KEY, workspaceId] : null,
    () => deviceService.listWorkspacePrivateDevices(),
    config,
  );
};

/**
 * Mutation for workspace owners/admins removing another member's private
 * workspace device by its opaque row id. Refreshes the redacted list, the
 * regular device list, and the own-device quota count on success.
 */
export const useRemoveWorkspacePrivateDevice = () =>
  lambdaQuery.device.removeWorkspacePrivateDevice.useMutation({
    onError: (error: unknown) => toast.error(getDeviceActionErrorMessage(error)),
    onSuccess: () => {
      void refreshWorkspacePrivateDevices();
      void refreshOwnDeviceQuota();
      void refreshDeviceList();
    },
  });
