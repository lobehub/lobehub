import type { DeviceRpcResult } from '@lobechat/device-gateway-client';
import { DeviceTransportErrorCode } from '@lobechat/device-gateway-client';

/** Why a managed credential command came back without the device's own result. */
export type CredentialCommandFailure =
  'no_answer' | 'offline' | 'outdated' | 'rejected' | 'unmanaged' | 'unreachable';

/** What the device (`dispatchDeviceRpc`) and the gateway say, by the failure it means. */
const MARKERS: [CredentialCommandFailure, string[]][] = [
  ['unmanaged', ['This is not a managed device']],
  ['outdated', ['Unknown device RPC method']],
  ['rejected', ['Managed credential command unavailable', 'Invalid managed command request']],
  ['no_answer', [DeviceTransportErrorCode.DeviceResponseTimeout, 'TIMEOUT']],
  [
    'offline',
    ['DEVICE_OFFLINE', 'NO_CAPABLE_CONNECTION', DeviceTransportErrorCode.DeviceChannelUnavailable],
  ],
];

export const classifyCredentialCommandFailure = ({
  error,
  errorData,
}: Pick<DeviceRpcResult<unknown>, 'error' | 'errorData'>): CredentialCommandFailure => {
  if (errorData?.code === DeviceTransportErrorCode.DeviceNotFound) return 'offline';

  return (
    MARKERS.find(([, markers]) => markers.some((marker) => error?.includes(marker)))?.[0] ??
    'unreachable'
  );
};
