import type { RpcConnectionScope } from '@/services/gatewayConnectionHandlers';

const CREATE_DEVICE_SECRET_REQUEST = 'createDeviceSecretRequest';

/**
 * Which device id a one-time secret request is signed as is decided by the connection the RPC
 * arrived on, never by the server: a workspace share signs as the id this machine holds in that
 * workspace, the personal connection as this device's own id. Any `executorId` the server sent is
 * dropped. Every other RPC passes through unchanged.
 */
export const withDeviceSecretExecutor = (
  method: string,
  params: unknown,
  scope: RpcConnectionScope | undefined,
): unknown => {
  if (method !== CREATE_DEVICE_SECRET_REQUEST || !params || typeof params !== 'object')
    return params;
  const { executorId: _ignored, ...rest } = params as Record<string, unknown>;
  return scope ? { ...rest, executorId: scope.deviceId } : rest;
};
