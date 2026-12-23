export type { GatewayClientLogger, GatewayClientOptions } from './client';
export { GatewayClient, isJwtExpired, parseJwtExpMs } from './client';
export type { CompletionReporter, WatchToolCallCompletionOptions } from './completionWatch';
export {
  DEFAULT_COMPLETION_MAX_AGE_MS,
  resolveWatchableShell,
  watchToolCallCompletion,
  withCompletionWatch,
} from './completionWatch';
export type { ConnectionStatusSource } from './connectionLoss';
export { watchConnectionLoss } from './connectionLoss';
export type {
  DeviceTransportFailure,
  DeviceTransportOperation,
  DeviceUnavailableErrorData,
} from './deviceTransportError';
export {
  describeGatewayRequestFailure,
  describeGatewayResponseFailure,
  DeviceTransportErrorCode,
} from './deviceTransportError';
export * from './endpoint';
export type {
  DeviceMessageApiResult,
  DeviceRpcResult,
  DeviceStatusResult,
  DeviceToolCallResult,
  GatewayDispatchTarget,
  GatewayHttpClientOptions,
} from './http';
export { GatewayHttpClient } from './http';
export type { LoopConnection } from './loopConnection';
export { keepLoopConnection } from './loopConnection';
export * from './loopTickets';
export type { DeviceTunnelHostOptions } from './tunnel';
export { DeviceTunnelHost } from './tunnel';
export * from './types';
export { createWebSocketProxyAgent, resolveWebSocketProxyUrl } from './wsProxyAgent';
export type { TunnelUpstreamFactory, TunnelUpstreamSocket } from './wsTunnel';
export type { DeviceMetricSample } from '@lobechat/types';
