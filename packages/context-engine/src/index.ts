// Core types and interfaces
export * from './types';

// Base classes
export { BaseFirstUserContentProvider } from './base/BaseFirstUserContentProvider';
export { BaseLastUserContentProvider } from './base/BaseLastUserContentProvider';
export { BaseProcessor } from './base/BaseProcessor';
export { BaseProvider } from './base/BaseProvider';
export { BaseSystemRoleProvider } from './base/BaseSystemRoleProvider';
export { BaseVirtualLastUserContentProvider } from './base/BaseVirtualLastUserContentProvider';

// Context Engine
export * from './engine';
export type { ContextEngineConfig } from './pipeline';
export { ContextEngine } from './pipeline';

// Context Providers
export * from './providers';

// Token accounting (compression triggers + UI breakdown)
export type {
  ContextTokenAccounting,
  CountContextTokensParams,
  InputTokenBuckets,
  MessageTokenBreakdown,
  TokenSourceType,
  ToolDefinitionTokenBreakdown,
} from './tokenAccounting';
export {
  addTokenBuckets,
  countContextTokens,
  DEFAULT_DRIFT_MULTIPLIER,
  EMPTY_TOKEN_BUCKETS,
  estimatePendingUploadTokenBuckets,
  estimateSentMessageAttachmentTokenBuckets,
  isTextLikeUploadFile,
  withoutRecordedOutputUsage,
} from './tokenAccounting';
export type {
  AttachmentPreviewPlan,
  PlanAttachmentPreviewsParams,
} from './tokenAccounting/attachmentBudget';
export { planAttachmentPreviews } from './tokenAccounting/attachmentBudget';
export type {
  CountRequestPayloadTokensParams,
  RequestPayloadMessage,
} from './tokenAccounting/requestPayload';
export {
  countRequestPayloadTokens,
  tryCountRequestPayloadTokens,
} from './tokenAccounting/requestPayload';
export type { InputTokenRatio, InputTokenRatioAnchor } from '@lobechat/token-estimator';
export { resolveInputTokenRatio } from '@lobechat/token-estimator';
// Processors
export { isWithholdableContextSource } from './engine/messages/contextReplay/access';
export type {
  DocumentRead,
  PlaceholderValue,
  PlaceholderValueMap,
  RevokedDocumentReads,
} from './processors';
export {
  buildPlaceholderGenerators,
  cacheEconomicsForProvider,
  collectDocumentReads,
  formatPlaceholderValues,
  getSlicedMessages,
  GroupMessageFlattenProcessor,
  HistoryTruncateProcessor,
  HYDRATED_TOOL_RESULTS,
  InputTemplateProcessor,
  MessageCleanupProcessor,
  MessageContentProcessor,
  PlaceholderVariablesProcessor,
  renderPlaceholderTemplate,
  ToolCallProcessor,
  ToolMessageReorder,
  withholdRevokedDocumentReads,
} from './processors';
export {
  collectCompressionResources,
  COMPRESSION_RESOURCE_LIMITS,
  formatCompressionResources,
} from './utils/compressionResources';
export {
  contextReplayFileIds,
  contextReplayMessageIds,
  withContextReplays,
} from './utils/contextReplayMessages';
export { lostOnlyDeletedLibraries, mayHoldLibraryText } from './utils/deletedLibraries';
export { memoryPersonaRevision } from './utils/memorySources';
export { matchDocumentIds } from './utils/namedDocumentIds';
export { promptCacheRole, recordedCacheWindow } from './utils/recordedCacheWindow';
export { replayToolActivationContext } from './utils/replayToolActivationContext';
