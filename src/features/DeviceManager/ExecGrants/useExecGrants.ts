import { mutate, useClientDataSWR } from '@/libs/swr';
import { deviceService } from '@/services/device';

const execGrantsKey = (deviceId: string) => ['device/execGrants', deviceId];

/** Active exec grants on a workspace device; only its managers may read them. */
export const useExecGrants = (deviceId: string, enabled = true) =>
  useClientDataSWR(enabled ? execGrantsKey(deviceId) : null, () =>
    deviceService.listExecGrants(deviceId),
  );

export const refreshExecGrants = (deviceId: string) => mutate(execGrantsKey(deviceId));
