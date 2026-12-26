import type { ManagedDeviceWakeFailureReason } from '@lobechat/observability-otel/modules/managed-device-wake';
import { ChatErrorType, type ErrorType, isManagedCloudDevice } from '@lobechat/types';

import { humanizeHeteroDispatchError, toDispatchErrorCode } from './heteroErrors';

/**
 * Who a failed dispatch belongs to. A managed cloud device is LobeHub's to keep running, so the
 * same gateway code is a platform fault on it and the user's own situation on their machine.
 */
type DeviceKind = 'managed' | 'missing' | 'user';

/** A registry row of the device, `null` when it has none, `undefined` when that is not known. */
export type DispatchDeviceRow = { identitySource?: string | null } | null | undefined;

const deviceKindOf = (device: DispatchDeviceRow): DeviceKind => {
  if (device === null) return 'missing';
  return device && isManagedCloudDevice(device) ? 'managed' : 'user';
};

interface DispatchFailure {
  errorType: ErrorType;
  /** Code whose headline replaces the gateway's, when that one talks about a desktop app. */
  headline?: string;
}

const MANAGED_UNREACHABLE: DispatchFailure = {
  errorType: ChatErrorType.ManagedDeviceUnreachable,
  headline: 'MANAGED_DEVICE_UNREACHABLE',
};

const NOT_CONNECTED: Record<DeviceKind, DispatchFailure> = {
  managed: MANAGED_UNREACHABLE,
  missing: { errorType: ChatErrorType.DeviceOffline },
  user: { errorType: ChatErrorType.DeviceOffline },
};

const anyDevice = (errorType: ErrorType): Record<DeviceKind, DispatchFailure> => ({
  managed: { errorType },
  missing: { errorType },
  user: { errorType },
});

const NO_CAPABLE_CLIENT: Record<DeviceKind, DispatchFailure> = {
  ...anyDevice(ChatErrorType.DeviceClientUnsupported),
  managed: MANAGED_UNREACHABLE,
};

const RESPONSE_TIMEOUT: Record<DeviceKind, DispatchFailure> = {
  // Not an unreachable device: the run was delivered and may be running, so
  // "connect a device, then try again" would invite a duplicate run.
  ...anyDevice(ChatErrorType.DeviceResponseTimeout),
  managed: {
    errorType: ChatErrorType.ManagedDeviceResponseTimeout,
    headline: 'MANAGED_DEVICE_RESPONSE_TIMEOUT',
  },
};

/** Codes that say the device has no live connection, so nothing started on it. */
const NOT_CONNECTED_CODES = new Set([
  'DEVICE_CHANNEL_UNAVAILABLE',
  'DEVICE_NOT_FOUND',
  'DEVICE_OFFLINE',
]);

const FAILURES: Record<string, Record<DeviceKind, DispatchFailure>> = {
  DEVICE_CHANNEL_UNAVAILABLE: NOT_CONNECTED,
  DEVICE_GATEWAY_ERROR: anyDevice(ChatErrorType.DeviceGatewayError),
  DEVICE_GATEWAY_RATE_LIMITED: anyDevice(ChatErrorType.DeviceGatewayRateLimited),
  DEVICE_GATEWAY_REJECTED: anyDevice(ChatErrorType.DeviceGatewayRejected),
  DEVICE_GATEWAY_UNAUTHORIZED: anyDevice(ChatErrorType.DeviceGatewayRejected),
  DEVICE_GATEWAY_UNREACHABLE: anyDevice(ChatErrorType.DeviceGatewayUnreachable),
  // The gateway only knows live connections: a registered device it cannot find is offline. Only
  // a device that also has no registry row needs a new binding.
  DEVICE_NOT_FOUND: {
    ...NOT_CONNECTED,
    missing: { errorType: ChatErrorType.DeviceBindingStale },
  },
  DEVICE_NO_CAPABLE_CLIENT: NO_CAPABLE_CLIENT,
  DEVICE_OFFLINE: NOT_CONNECTED,
  // The device answered and refused; its reason is the message.
  DEVICE_REJECTED: anyDevice(ChatErrorType.DeviceRejected),
  DEVICE_RESPONSE_TIMEOUT: RESPONSE_TIMEOUT,
  GATEWAY_NOT_CONFIGURED: anyDevice(ChatErrorType.DeviceGatewayNotConfigured),
};

const WAKE_FAILED: DispatchFailure = {
  errorType: ChatErrorType.ManagedDeviceWakeFailed,
  headline: 'MANAGED_DEVICE_WAKE_FAILED',
};

const WAKE_FAILURES: Partial<Record<ManagedDeviceWakeFailureReason, DispatchFailure>> = {
  funds: {
    errorType: ChatErrorType.ManagedDeviceFundsExhausted,
    headline: 'MANAGED_DEVICE_FUNDS_EXHAUSTED',
  },
  quota: {
    errorType: ChatErrorType.ManagedDeviceConcurrencyLimitExceeded,
    headline: 'MANAGED_DEVICE_CONCURRENCY_LIMIT',
  },
};

/** What a share visitor reads as "the creator's device is unavailable, try again later". */
const VISITOR_UNAVAILABLE_CODES = new Set([...NOT_CONNECTED_CODES, 'GATEWAY_NOT_CONFIGURED']);

/** Whether this failure only says the device has no live connection. */
export const isDeviceNotConnected = (raw?: string): boolean =>
  NOT_CONNECTED_CODES.has(toDispatchErrorCode(raw) ?? '');

/**
 * Name a failed device dispatch: a dedicated `ChatErrorType`, so clients render localized copy
 * and dashboards count it under its owner, plus the English message kept for other readers.
 *
 * Expects:
 * - `raw` is what the gateway hop answered; an unknown code keeps the generic type
 * - `wakeFailure` is set when the managed device was woken for this run and did not come online
 * - `unavailable` is why a managed device was withdrawn (service ended), which outranks the rest
 */
export const resolveDeviceDispatchError = ({
  device,
  isShareVisitor,
  raw,
  unavailable,
  wakeFailure,
}: {
  device?: DispatchDeviceRow;
  isShareVisitor?: boolean;
  raw?: string;
  unavailable?: { errorType: ErrorType; message: string };
  wakeFailure?: ManagedDeviceWakeFailureReason;
}): { dispatchCode?: string; errorType: ErrorType; message: string } => {
  const code = toDispatchErrorCode(raw);
  const known = code ? FAILURES[code] : undefined;
  if (!code || !known)
    return {
      errorType: ChatErrorType.ServerAgentRuntimeError,
      message: humanizeHeteroDispatchError(raw),
    };

  // A share visitor only sees the error types written for visitors. Any other
  // type reaches them as an unexplained failure.
  if (isShareVisitor && VISITOR_UNAVAILABLE_CODES.has(code))
    return {
      dispatchCode: code,
      errorType: ChatErrorType.ShareHeteroDeviceUnavailable,
      message: ChatErrorType.ShareHeteroDeviceUnavailable,
    };

  const notConnected = NOT_CONNECTED_CODES.has(code);
  if (notConnected && unavailable) return { dispatchCode: code, ...unavailable };

  const failure =
    notConnected && wakeFailure
      ? (WAKE_FAILURES[wakeFailure] ?? WAKE_FAILED)
      : known[deviceKindOf(device)];

  return {
    dispatchCode: code,
    errorType: failure.errorType,
    message: humanizeHeteroDispatchError(failure.headline ?? raw),
  };
};
