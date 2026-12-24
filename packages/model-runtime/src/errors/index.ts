export { collectStatusCodes } from '../utils/routeFallback';
export { ErrorClassifier, type ErrorClassifierType } from './classifier';
export { getRuntimeErrorI18nKey, type RuntimeErrorI18nKey } from './i18nKey';
export { isUserSideError, matchErrorPattern, type MatchInput, type MatchResult } from './match';
export { isEmptyModelCompletion, ModelEmptyError } from './modelEmptyCompletion';
export { isOutputLimitReachedWithoutAnswer, ModelOutputLimitError } from './modelOutputLimit';
export { isModelRefusalFinishReason, ModelRefusalError } from './modelRefusal';
export { extractErrorMessage, normalizeChatMessageError } from './normalizeChatMessageError';
export { ERROR_PATTERNS, type ErrorPattern } from './patterns';
export { refineErrorCode, type RefineErrorInput } from './refine';
export {
  type CloudErrorCode,
  ERROR_CODE_SPECS,
  type ErrorCodeSpec,
  formatErrorRef,
  getErrorCodeSpec,
  parseErrorRef,
  type SpecErrorCode,
} from './specs';
export {
  createStreamExecutionError,
  type StreamExecutionErrorOptions,
} from './streamExecutionError';
export {
  CATEGORY_NUMERIC_PREFIX,
  CLOUD_TIER_DIGIT,
  type ErrorAttribution,
  type ErrorCategory,
  type ErrorSeverity,
} from './taxonomy';
