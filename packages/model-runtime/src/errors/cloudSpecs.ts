import { ChatErrorType } from '@lobechat/types';

import type { ErrorCodeSpec } from './specs';

/**
 * Cloud-only business codes live in `ChatErrorType` (not `AgentRuntimeErrorType`)
 * because they're emitted solely by LobeHub Cloud. They're still classified
 * here, marked `cloudOnly`, and shown with a `C` prefix (e.g. `C2002`).
 */
export type CloudErrorCode =
  | typeof ChatErrorType.AgentConcurrencyLimitExceeded
  | typeof ChatErrorType.AgentShareProviderNotSupported
  | typeof ChatErrorType.ChannelAttachmentUnavailable
  | typeof ChatErrorType.FreePlanLimit
  | typeof ChatErrorType.InsufficientBudgetForAgentRunFee
  | typeof ChatErrorType.InsufficientBudgetForModel
  | typeof ChatErrorType.LobeHubModelDeprecated
  | typeof ChatErrorType.ManagedDeviceConcurrencyLimitExceeded
  | typeof ChatErrorType.ManagedDeviceEnded
  | typeof ChatErrorType.ManagedDeviceFrozen
  | typeof ChatErrorType.ManagedDeviceFundsExhausted
  | typeof ChatErrorType.ManagedDeviceResponseTimeout
  | typeof ChatErrorType.ManagedDeviceUnreachable
  | typeof ChatErrorType.ManagedDeviceWakeFailed
  | typeof ChatErrorType.OnboardingRequired
  | typeof ChatErrorType.PlanModelNotIncluded
  | typeof ChatErrorType.ShareAttachmentTooLarge
  | typeof ChatErrorType.ShareFileStorageExceeded
  | typeof ChatErrorType.ShareFundingExhausted
  | typeof ChatErrorType.ShareHeteroDeviceUnavailable
  | typeof ChatErrorType.ShareHeterogeneousAgentUnsupported
  | typeof ChatErrorType.ShareMessageLimitExceeded
  | typeof ChatErrorType.SharePromptTooLong
  | typeof ChatErrorType.ShareSpendLimitExceeded
  | typeof ChatErrorType.SubscriptionPlanLimit
  | typeof ChatErrorType.UsageSecurityBlocked
  | typeof ChatErrorType.WorkspaceFrozenByAdmin
  | typeof ChatErrorType.WorkspaceFrozenByRiskControl
  | typeof ChatErrorType.WorkspaceModelRestricted
  | typeof ChatErrorType.WorkspaceSubscriptionInactive;

/** Specs of the `C` series. Its digits are counted apart from the `E` series in `specs.ts`. */
export const CLOUD_ERROR_CODE_SPECS: Record<CloudErrorCode, ErrorCodeSpec> = {
  [ChatErrorType.WorkspaceModelRestricted]: {
    code: ChatErrorType.WorkspaceModelRestricted,
    numericId: 1001,
    cloudOnly: true,
    category: 'auth',
    severity: 'info',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'A workspace admin restricted the requested LobeHub Cloud model for this member.',
  },
  [ChatErrorType.WorkspaceFrozenByAdmin]: {
    code: ChatErrorType.WorkspaceFrozenByAdmin,
    numericId: 1002,
    cloudOnly: true,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Workspace was frozen by a LobeHub admin.',
  },
  [ChatErrorType.WorkspaceFrozenByRiskControl]: {
    code: ChatErrorType.WorkspaceFrozenByRiskControl,
    numericId: 1003,
    cloudOnly: true,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Workspace was frozen automatically by risk control.',
  },
  [ChatErrorType.UsageSecurityBlocked]: {
    code: ChatErrorType.UsageSecurityBlocked,
    cloudOnly: true,
    numericId: 1004,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'A usage-security rule blocked the model call before any provider saw it.',
  },
  [ChatErrorType.OnboardingRequired]: {
    code: ChatErrorType.OnboardingRequired,
    cloudOnly: true,
    numericId: 1005,
    category: 'auth',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'The model call was blocked until the account finishes onboarding.',
  },
  [ChatErrorType.FreePlanLimit]: {
    code: ChatErrorType.FreePlanLimit,
    numericId: 2001,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description: 'LobeHub Cloud free-plan usage limit reached.',
  },
  [ChatErrorType.InsufficientBudgetForModel]: {
    code: ChatErrorType.InsufficientBudgetForModel,
    numericId: 2002,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description: 'LobeHub Cloud balance is positive but below the model’s estimated cost.',
  },
  [ChatErrorType.SubscriptionPlanLimit]: {
    code: ChatErrorType.SubscriptionPlanLimit,
    numericId: 2003,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description:
      'LobeHub Cloud paid-plan allowance reached, or the plan tier does not cover the requested model.',
  },
  [ChatErrorType.InsufficientBudgetForAgentRunFee]: {
    code: ChatErrorType.InsufficientBudgetForAgentRunFee,
    numericId: 2004,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description:
      'Balance cannot pay the per-run agent fee; refused before the run starts, also on the user’s own key.',
  },
  [ChatErrorType.WorkspaceSubscriptionInactive]: {
    code: ChatErrorType.WorkspaceSubscriptionInactive,
    numericId: 2005,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description:
      'Workspace’s paid subscription has lapsed; spending is blocked until it is renewed.',
  },
  [ChatErrorType.ShareSpendLimitExceeded]: {
    code: ChatErrorType.ShareSpendLimitExceeded,
    numericId: 2006,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Shared agent reached its monthly spend limit; recovers on the next reset.',
  },
  [ChatErrorType.ShareFundingExhausted]: {
    code: ChatErrorType.ShareFundingExhausted,
    numericId: 2007,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Shared agent’s visitor tips are spent and its owner’s monthly limit is reached.',
  },
  [ChatErrorType.ShareMessageLimitExceeded]: {
    code: ChatErrorType.ShareMessageLimitExceeded,
    numericId: 2008,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 429,
    retryable: false,
    countAsFailure: false,
    description: 'Visitor sent every message this shared agent allows them.',
  },
  [ChatErrorType.ShareFileStorageExceeded]: {
    code: ChatErrorType.ShareFileStorageExceeded,
    numericId: 2009,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description:
      'Visitor attachments would exceed the shared agent’s file storage or its creator’s own.',
  },
  [ChatErrorType.ManagedDeviceEnded]: {
    code: ChatErrorType.ManagedDeviceEnded,
    numericId: 2010,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 410,
    retryable: false,
    countAsFailure: false,
    description: 'Managed cloud device was deleted because its service period ended.',
  },
  [ChatErrorType.ManagedDeviceFrozen]: {
    code: ChatErrorType.ManagedDeviceFrozen,
    numericId: 2011,
    cloudOnly: true,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description: 'Managed cloud device is paused until its service is renewed.',
  },
  [ChatErrorType.PlanModelNotIncluded]: {
    code: ChatErrorType.PlanModelNotIncluded,
    cloudOnly: true,
    numericId: 2012,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: "The user's plan does not include the requested LobeHub model.",
  },
  [ChatErrorType.ManagedDeviceFundsExhausted]: {
    code: ChatErrorType.ManagedDeviceFundsExhausted,
    cloudOnly: true,
    numericId: 2013,
    category: 'quota',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 402,
    retryable: false,
    countAsFailure: false,
    description: 'The cloud device was not started because the owner has no device time left.',
  },
  [ChatErrorType.AgentConcurrencyLimitExceeded]: {
    code: ChatErrorType.AgentConcurrencyLimitExceeded,
    numericId: 3001,
    cloudOnly: true,
    category: 'capacity',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 429,
    retryable: true,
    countAsFailure: false,
    description:
      'User already has as many agent runs in flight as allowed; recovers when one finishes.',
  },
  [ChatErrorType.ManagedDeviceConcurrencyLimitExceeded]: {
    code: ChatErrorType.ManagedDeviceConcurrencyLimitExceeded,
    cloudOnly: true,
    numericId: 3002,
    category: 'capacity',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 429,
    retryable: true,
    countAsFailure: false,
    description:
      'The cloud device was not started because the plan already runs as many as it may at once.',
  },
  [ChatErrorType.LobeHubModelDeprecated]: {
    code: ChatErrorType.LobeHubModelDeprecated,
    numericId: 4001,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 404,
    retryable: false,
    countAsFailure: false,
    description: 'Requested LobeHub Cloud model has been deprecated / removed.',
  },
  [ChatErrorType.SharePromptTooLong]: {
    code: ChatErrorType.SharePromptTooLong,
    numericId: 4002,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'Visitor’s message to a shared agent is too long.',
  },
  [ChatErrorType.ShareAttachmentTooLarge]: {
    code: ChatErrorType.ShareAttachmentTooLarge,
    numericId: 4003,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 413,
    retryable: false,
    countAsFailure: false,
    description: 'Visitor’s turn carries too many files, or one that is too large.',
  },
  [ChatErrorType.ShareHeterogeneousAgentUnsupported]: {
    code: ChatErrorType.ShareHeterogeneousAgentUnsupported,
    numericId: 4004,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Agent’s configuration cannot run for shared visitors.',
  },
  [ChatErrorType.AgentShareProviderNotSupported]: {
    code: ChatErrorType.AgentShareProviderNotSupported,
    numericId: 4005,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 403,
    retryable: false,
    countAsFailure: false,
    description: 'Shared agent uses a provider that is not supported for visitors.',
  },
  [ChatErrorType.ChannelAttachmentUnavailable]: {
    code: ChatErrorType.ChannelAttachmentUnavailable,
    numericId: 4006,
    cloudOnly: true,
    category: 'request',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 400,
    retryable: false,
    countAsFailure: false,
    description: 'Channel message names a file its sender cannot attach there.',
  },
  [ChatErrorType.ShareHeteroDeviceUnavailable]: {
    code: ChatErrorType.ShareHeteroDeviceUnavailable,
    numericId: 6001,
    cloudOnly: true,
    category: 'network',
    severity: 'warning',
    attribution: 'user',
    httpStatus: 409,
    retryable: false,
    countAsFailure: false,
    description: 'Device that runs the shared local CLI agent is offline or not set.',
  },
  [ChatErrorType.ManagedDeviceUnreachable]: {
    code: ChatErrorType.ManagedDeviceUnreachable,
    cloudOnly: true,
    numericId: 6002,
    category: 'network',
    severity: 'error',
    attribution: 'system',
    httpStatus: 503,
    retryable: true,
    countAsFailure: true,
    description:
      'The cloud device has no live connection although its service is active; nothing started on it.',
  },
  [ChatErrorType.ManagedDeviceWakeFailed]: {
    code: ChatErrorType.ManagedDeviceWakeFailed,
    cloudOnly: true,
    numericId: 6003,
    category: 'network',
    severity: 'error',
    attribution: 'system',
    httpStatus: 503,
    retryable: true,
    countAsFailure: true,
    description:
      'The sleeping cloud device did not start: the provider failed the wake, or the device stayed offline after it.',
  },
  [ChatErrorType.ManagedDeviceResponseTimeout]: {
    code: ChatErrorType.ManagedDeviceResponseTimeout,
    cloudOnly: true,
    numericId: 6004,
    category: 'network',
    severity: 'error',
    attribution: 'system',
    httpStatus: 504,
    // The run may have started, so a blind retry could run it twice.
    retryable: false,
    countAsFailure: true,
    description: 'The cloud device did not acknowledge the run in time.',
  },
};
