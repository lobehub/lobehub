import type { ManagedDeviceCliApi } from '@lobechat/types';
import { TRPCClientError } from '@trpc/client';

import type { AnyProcedure } from './channel';
import { getPersonalTrpcClient, getTrpcClient } from './client';

/**
 * TODO: Currently calls the Cloud tRPC `device.*` lambda procedures directly.
 * Migrate to the dedicated managed-device extra/public API once exposed.
 */
export const MANAGED_DEVICE_NOT_ENABLED_MESSAGE =
  'Managed cloud devices are not enabled on this server (此服务器未启用托管云设备)';

/** A server without managed cloud device procedures answers with tRPC NOT_FOUND. */
export const isMissingManagedDeviceProcedure = (error: unknown) =>
  error instanceof TRPCClientError &&
  error.data?.code === 'NOT_FOUND' &&
  /No procedure found|-procedure on path/.test(error.message);

export const managedDeviceProcedureNotSupportedMessage = (name: string) =>
  `This server does not support device.${name} yet; update the server (此服务器暂不支持 device.${name}，请升级服务端)`;

const PROBE = 'getCloudDeviceAvailability';

const guard = async <T>(
  device: Record<string, AnyProcedure>,
  name: string,
  run: () => Promise<T>,
): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (!isMissingManagedDeviceProcedure(error)) throw error;
    const hasManagedDevices =
      name !== PROBE &&
      (await Promise.resolve()
        .then(() => device[PROBE].query(undefined))
        .then(
          () => true,
          (probeError: unknown) => !isMissingManagedDeviceProcedure(probeError),
        ));
    throw new Error(
      hasManagedDevices
        ? managedDeviceProcedureNotSupportedMessage(name)
        : MANAGED_DEVICE_NOT_ENABLED_MESSAGE,
      { cause: error },
    );
  }
};

export const wrapManagedDeviceApi = <Api = ManagedDeviceCliApi>(
  device: Record<string, AnyProcedure>,
): Api =>
  new Proxy({} as object, {
    get: (_, name: string) => ({
      mutate: (input: unknown) => guard(device, name, () => device[name].mutate(input)),
      query: (input: unknown) => guard(device, name, () => device[name].query(input)),
    }),
  }) as Api;

export const getManagedDeviceApi = async (workspaceId?: string): Promise<ManagedDeviceCliApi> => {
  const client = await getTrpcClient(workspaceId);
  return wrapManagedDeviceApi(client.device as unknown as Record<string, AnyProcedure>);
};

export const getPersonalManagedDeviceApi = async (): Promise<ManagedDeviceCliApi> => {
  const client = await getPersonalTrpcClient();
  return wrapManagedDeviceApi(client.device as unknown as Record<string, AnyProcedure>);
};
