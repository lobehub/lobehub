export type { GatewayClientLogger, GatewayClientOptions } from './client';
export { GatewayClient, isJwtExpired, networkInterfaceFingerprint, parseJwtExpMs } from './client';
export type { CompletionReporter, WatchToolCallCompletionOptions } from './completionWatch';
export {
  buildWatchObservationArgs,
  COMPLETION_IDLE_TIMEOUT_MS,
  COMPLETION_OBSERVATION_TIMEOUT_MS,
  DEFAULT_COMPLETION_MAX_AGE_MS,
  isWatchObservationFinal,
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
export type { GoGatewayCredential, GoGatewayTicketRequest } from './goTicket';
export { requestGoGatewayTicket } from './goTicket';
export type {
  DeviceMessageApiResult,
  DeviceRpcResult,
  DeviceStatusResult,
  DeviceToolCallResult,
  GatewayDispatchTarget,
  GatewayHttpClientOptions,
} from './http';
export { GatewayHttpClient } from './http';
export type { DeviceTunnelHostOptions } from './tunnel';
export { DeviceTunnelHost } from './tunnel';
export * from './types';
export { createWebSocketProxyAgent, resolveWebSocketProxyUrl } from './wsProxyAgent';
export type { TunnelUpstreamFactory, TunnelUpstreamSocket } from './wsTunnel';
export type { DeviceMetricSample } from '@lobechat/types';
