import type { ILobeAgentRuntimeErrorType } from './agentRuntime';

export const ChatErrorType = {
  // ******* Business Error Semantics ******* //

  InvalidAccessCode: 'InvalidAccessCode', // is in valid password
  FreePlanLimit: 'FreePlanLimit', // Free plan usage limit
  SubscriptionPlanLimit: 'SubscriptionPlanLimit', // Subscription user limit exceeded
  InsufficientBudgetForModel: 'InsufficientBudgetForModel', // Has credits but not enough for estimated model cost
  WorkspaceFrozenByAdmin: 'WorkspaceFrozenByAdmin', // Workspace manually frozen by admin (reason is operator-written, safe to surface)
  WorkspaceFrozenByRiskControl: 'WorkspaceFrozenByRiskControl', // Workspace auto-frozen by risk control (reason is engineer debug text, hide from user)
  WorkspaceModelRestricted: 'WorkspaceModelRestricted', // A workspace admin restricted the LobeHub model this member asked for
  WorkspaceSubscriptionInactive: 'WorkspaceSubscriptionInactive', // Workspace's paid subscription has lapsed — view-only for non-primary members; spend blocked until renewed
  ShareMessageLimitExceeded: 'ShareMessageLimitExceeded', // Visitor hit shareConfig.maxMessagesPerVisitor on this shared agent
  ShareSpendLimitExceeded: 'ShareSpendLimitExceeded', // Shared agent reached shareConfig.monthlySpendLimit for the current month — recovers on the next reset
  ShareFundingExhausted: 'ShareFundingExhausted', // Shared agent's visitor-run funds ran out: its visitor tips are spent and its owner's own monthly limit is reached — a new tip lets it run again
  SharePromptTooLong: 'SharePromptTooLong', // Visitor's message to a shared agent is longer than SHARE_VISITOR_PROMPT_MAX_LENGTH
  ShareAttachmentTooLarge: 'ShareAttachmentTooLarge', // Visitor's turn to a shared agent carries more than SHARE_VISITOR_MAX_FILES_PER_TURN files or one above SHARE_VISITOR_MAX_FILE_SIZE
  ShareFileStorageExceeded: 'ShareFileStorageExceeded', // A shared agent's visitor attachments would exceed shareConfig.maxFileStorage (0 turns them off) or the creator's own storage
  ShareHeterogeneousAgentUnsupported: 'ShareHeterogeneousAgentUnsupported', // This agent configuration is not supported for shared visitors
  ShareHeteroDeviceUnavailable: 'ShareHeteroDeviceUnavailable', // The shared local CLI agent's device is offline or not set — visitor can retry later
  ChannelAttachmentUnavailable: 'ChannelAttachmentUnavailable', // A Channel send names a file the sender cannot attach there (e.g. uploaded in another workspace) — resending the same files never succeeds
  AgentShareProviderNotSupported: 'AgentShareProviderNotSupported', // This shared agent uses a provider that is not supported for shared visitors
  SupervisorDecisionFailed: 'SupervisorDecisionFailed', // Supervisor decision failed
  AgentConcurrencyLimitExceeded: 'AgentConcurrencyLimitExceeded', // The user already has as many agent runs in flight as allowed — recovers when one finishes
  InsufficientBudgetForAgentRunFee: 'InsufficientBudgetForAgentRunFee', // The user's credits cannot pay the per-run agent fee — refused before the run starts, also on the user's own provider key

  InvalidUserKey: 'InvalidUserKey', // is not valid User key
  CreateMessageError: 'CreateMessageError',
  LobeHubModelDeprecated: 'LobeHubModelDeprecated', // requested LobeHub model is no longer available
  /**
   * @deprecated
   */
  NoOpenAIAPIKey: 'NoOpenAIAPIKey',
  OllamaServiceUnavailable: 'OllamaServiceUnavailable', // Ollama service not started/detected
  PluginFailToTransformArguments: 'PluginFailToTransformArguments',
  UnknownChatFetchError: 'UnknownChatFetchError',
  SystemTimeNotMatchError: 'SystemTimeNotMatchError',
  ServerAgentRuntimeError: 'ServerAgentRuntimeError', // Catch-all of a run that failed before its agent started

  // ******* LobeHub refused the model call for the account (Cloud) ******* //
  OnboardingRequired: 'OnboardingRequired', // The account has not finished onboarding
  PlanModelNotIncluded: 'PlanModelNotIncluded', // The user's plan does not include the requested model
  UsageSecurityBlocked: 'UsageSecurityBlocked', // A usage-security rule holds the account

  // ******* Starting a run on the user's own device ******* //
  DeviceAccessDenied: 'DeviceAccessDenied', // The sender may not run agents on the bound device
  DeviceBindingStale: 'DeviceBindingStale', // The bound device is no longer registered
  DeviceClientUnsupported: 'DeviceClientUnsupported', // The device is online, but no connected client can run this agent (wrong client, or too old)
  DeviceNotBound: 'DeviceNotBound', // The agent has no device to run on
  DeviceOffline: 'DeviceOffline', // The device has no live connection; nothing started
  DeviceRejected: 'DeviceRejected', // The device refused to start the run and said why (account mismatch, bad credential)
  DeviceResponseTimeout: 'DeviceResponseTimeout', // Run reached the device, which did not answer in time

  // ******* The gateway between the server and devices ******* //
  DeviceGatewayError: 'DeviceGatewayError', // The gateway failed while relaying the run
  DeviceGatewayNotConfigured: 'DeviceGatewayNotConfigured', // The deployment has no device gateway. Older records use it for every unreachable device
  DeviceGatewayRateLimited: 'DeviceGatewayRateLimited', // The gateway throttled the request
  DeviceGatewayRejected: 'DeviceGatewayRejected', // The gateway refused the server's request or credentials
  DeviceGatewayUnreachable: 'DeviceGatewayUnreachable', // The server could not connect to the gateway

  // ******* Starting a run on a managed cloud device (Cloud) ******* //
  ManagedDeviceConcurrencyLimitExceeded: 'ManagedDeviceConcurrencyLimitExceeded', // The plan runs no more cloud devices at once
  ManagedDeviceEnded: 'ManagedDeviceEnded', // The managed cloud device's service ended and the device was deleted
  ManagedDeviceFrozen: 'ManagedDeviceFrozen', // The managed cloud device's service ended and it is paused until renewed
  ManagedDeviceFundsExhausted: 'ManagedDeviceFundsExhausted', // No device time is left to start the cloud device
  ManagedDeviceResponseTimeout: 'ManagedDeviceResponseTimeout', // Run reached the cloud device, which did not answer in time
  ManagedDeviceUnreachable: 'ManagedDeviceUnreachable', // The cloud device has no live connection; nothing started
  ManagedDeviceWakeFailed: 'ManagedDeviceWakeFailed', // The sleeping cloud device did not start

  // ******* Desktop Backend-Proxy Network Errors ******* //
  // Emitted by the Electron backend proxy when the upstream fetch fails at the
  // network level — usually the user's own network/proxy/VPN, not a server bug.
  RemoteServerOffline: 'RemoteServerOffline',
  RemoteServerTimeout: 'RemoteServerTimeout',
  RemoteServerDNSFailed: 'RemoteServerDNSFailed',
  RemoteServerConnectionRefused: 'RemoteServerConnectionRefused',
  RemoteServerCertInvalid: 'RemoteServerCertInvalid',
  RemoteServerUnreachable: 'RemoteServerUnreachable',
  // macOS Local Network privacy refuses the server on the user's LAN.
  RemoteServerLocalNetworkDenied: 'RemoteServerLocalNetworkDenied',

  // ******* Client Errors ******* //
  BadRequest: 400,
  Unauthorized: 401,
  Forbidden: 403,
  ContentNotFound: 404, // Endpoint not found
  MethodNotAllowed: 405, // Method not supported
  TooManyRequests: 429,

  // ******* Server Errors ******* //InvalidPluginArgumentsTransform
  InternalServerError: 500,
  BadGateway: 502,
  ServiceUnavailable: 503,
  GatewayTimeout: 504,
} as const;

export type ErrorType = (typeof ChatErrorType)[keyof typeof ChatErrorType];

const remoteServerNetworkErrorTypes = [
  ChatErrorType.RemoteServerOffline,
  ChatErrorType.RemoteServerTimeout,
  ChatErrorType.RemoteServerDNSFailed,
  ChatErrorType.RemoteServerConnectionRefused,
  ChatErrorType.RemoteServerCertInvalid,
  ChatErrorType.RemoteServerUnreachable,
  ChatErrorType.RemoteServerLocalNetworkDenied,
] as const;

export type RemoteServerNetworkErrorType = (typeof remoteServerNetworkErrorTypes)[number];

const remoteServerNetworkErrorTypeSet = new Set<string>(remoteServerNetworkErrorTypes);

export const isRemoteServerNetworkError = (
  errorType: unknown,
): errorType is RemoteServerNetworkErrorType =>
  typeof errorType === 'string' && remoteServerNetworkErrorTypeSet.has(errorType);

export interface ErrorResponse {
  body: any;
  errorType: ErrorType | ILobeAgentRuntimeErrorType;
}
