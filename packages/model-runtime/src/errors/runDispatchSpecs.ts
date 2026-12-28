import { ChatErrorType } from '@lobechat/types';

import type { ErrorCodeSpec } from './specs';

/**
 * Codes of a run that could not start on a device. They live in `ChatErrorType` because no model
 * runtime emits them, and are in the `E` series because every deployment with a device gateway does.
 */
export type RunDispatchErrorCode =
  | typeof ChatErrorType.DeviceAccessDenied
  | typeof ChatErrorType.DeviceBindingStale
  | typeof ChatErrorType.DeviceClientUnsupported
  | typeof ChatErrorType.DeviceGatewayError
  | typeof ChatErrorType.DeviceGatewayNotConfigured
  | typeof ChatErrorType.DeviceGatewayRateLimited
  | typeof ChatErrorType.DeviceGatewayRejected
  | typeof ChatErrorType.DeviceGatewayUnreachable
  | typeof ChatErrorType.DeviceNotBound
  | typeof ChatErrorType.DeviceOffline
  | typeof ChatErrorType.DeviceRejected
  | typeof ChatErrorType.DeviceResponseTimeout
  | typeof ChatErrorType.ServerAgentRuntimeError;

/** Part of the `E` series: a `numericId` here must be free in `specs.ts` too. */
export const RUN_DISPATCH_ERROR_CODE_SPECS: Record<RunDispatchErrorCode, ErrorCodeSpec> = {
  [ChatErrorType.DeviceAccessDenied]: {
    code: ChatErrorType.DeviceAccessDenied,
    numericId: 1009,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'The sender is not allowed to run agents on the bound device.',
  },
  [ChatErrorType.DeviceRejected]: {
    code: ChatErrorType.DeviceRejected,
    numericId: 1010,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description:
      'The device answered and refused the run, with a reason (account mismatch, bad credential).',
  },
  [ChatErrorType.DeviceGatewayRateLimited]: {
    code: ChatErrorType.DeviceGatewayRateLimited,
    numericId: 3006,
    category: 'capacity',
    severity: 'warning',
    attribution: 'system',
    httpStatus: 429,
    retryable: true,
    countAsFailure: true,
    description: 'The device gateway throttled the run request; nothing started on the device.',
  },
  [ChatErrorType.DeviceOffline]: {
    code: ChatErrorType.DeviceOffline,
    numericId: 6006,
    category: 'network',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 503,
    retryable: true,
    countAsFailure: false,
    description:
      "The user's own device has no live connection (offline, asleep or reconnecting); nothing started on it.",
  },
  [ChatErrorType.DeviceResponseTimeout]: {
    code: ChatErrorType.DeviceResponseTimeout,
    numericId: 6007,
    category: 'network',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 504,
    // The run may have started, so a blind retry could run it twice.
    retryable: false,
    countAsFailure: false,
    description: "The user's own device did not acknowledge the run in time.",
  },
  [ChatErrorType.DeviceGatewayUnreachable]: {
    code: ChatErrorType.DeviceGatewayUnreachable,
    numericId: 6008,
    category: 'network',
    severity: 'error',
    attribution: 'system',
    httpStatus: 502,
    retryable: true,
    countAsFailure: true,
    description: 'The server could not connect to the device gateway.',
  },
  [ChatErrorType.DeviceGatewayError]: {
    code: ChatErrorType.DeviceGatewayError,
    numericId: 6009,
    category: 'network',
    severity: 'error',
    attribution: 'system',
    httpStatus: 502,
    // The connection may drop after the run was relayed.
    retryable: false,
    countAsFailure: true,
    description:
      'The device gateway failed (5xx) or dropped the connection while relaying the run.',
  },
  [ChatErrorType.ServerAgentRuntimeError]: {
    code: ChatErrorType.ServerAgentRuntimeError,
    numericId: 7010,
    category: 'stream',
    severity: 'error',
    attribution: 'harness',
    httpStatus: 500,
    retryable: false,
    countAsFailure: true,
    isFallback: true,
    description: 'The run failed before its agent started, for a reason no finer code names.',
  },
  [ChatErrorType.DeviceGatewayNotConfigured]: {
    code: ChatErrorType.DeviceGatewayNotConfigured,
    numericId: 9008,
    category: 'config',
    severity: 'error',
    attribution: 'system',
    httpStatus: 503,
    retryable: false,
    countAsFailure: true,
    description:
      'The deployment has no device gateway. Records older than the per-cause device codes use it for every unreachable device.',
  },
  [ChatErrorType.DeviceNotBound]: {
    code: ChatErrorType.DeviceNotBound,
    numericId: 9009,
    category: 'config',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'The agent runs on a device and none is bound.',
  },
  [ChatErrorType.DeviceBindingStale]: {
    code: ChatErrorType.DeviceBindingStale,
    numericId: 9010,
    category: 'config',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 404,
    retryable: false,
    countAsFailure: false,
    description:
      'The device the agent is bound to is no longer registered, or no longer visible to this run.',
  },
  [ChatErrorType.DeviceClientUnsupported]: {
    code: ChatErrorType.DeviceClientUnsupported,
    numericId: 9011,
    category: 'config',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 503,
    retryable: false,
    countAsFailure: false,
    description:
      'The device is online, but none of its connected clients can run this agent (wrong client, or too old).',
  },
  [ChatErrorType.DeviceGatewayRejected]: {
    code: ChatErrorType.DeviceGatewayRejected,
    numericId: 9012,
    category: 'config',
    severity: 'error',
    attribution: 'harness',
    httpStatus: 502,
    retryable: false,
    countAsFailure: true,
    description: "The device gateway refused the server's request (4xx) or its credentials.",
  },
};
