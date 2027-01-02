import { AgentRuntimeErrorType, ChatErrorType } from '@lobechat/types';
import { isRecord } from '@lobechat/utils';

import type { InputCompletionError } from '../store/initialState';

const getRecordField = (record: Record<PropertyKey, unknown> | undefined, key: string) => {
  const value = record?.[key];
  return isRecord(value) ? value : undefined;
};

const getStringField = (record: Record<PropertyKey, unknown> | undefined, key: string) => {
  const value = record?.[key];
  return typeof value === 'string' ? value : undefined;
};

const getNumberField = (record: Record<PropertyKey, unknown> | undefined, key: string) => {
  const value = record?.[key];
  return typeof value === 'number' ? value : undefined;
};

export const isInputCompletionAbortError = (error: unknown): boolean => {
  const record = isRecord(error) ? error : undefined;
  const cause = getRecordField(record, 'cause');
  const message = getStringField(record, 'message') ?? '';
  const causeMessage = getStringField(cause, 'message') ?? '';
  const normalizedMessage = `${message} ${causeMessage}`.toLowerCase();

  return (
    getStringField(record, 'name') === 'AbortError' ||
    getStringField(cause, 'name') === 'AbortError' ||
    normalizedMessage.includes('aborted') ||
    normalizedMessage.includes('aborterror') ||
    normalizedMessage.includes('signal is aborted without reason')
  );
};

export const createInputCompletionError = (error: unknown): InputCompletionError => {
  const record = isRecord(error) ? error : undefined;
  const data = getRecordField(record, 'data');
  const errorData = getRecordField(data, 'errorData');
  const message = getStringField(record, 'message') ?? 'Input completion failed';

  return {
    body: errorData,
    errorType:
      getStringField(errorData, 'errorType') ??
      getStringField(data, 'code') ??
      getStringField(record, 'message'),
    httpStatus: getNumberField(data, 'httpStatus'),
    message,
  };
};

/** Failures in a row that pause suggestions when each could pass by itself. */
export const INPUT_COMPLETION_MAX_FAILURES = 3;
export const INPUT_COMPLETION_COOLDOWN_MS = 5 * 60 * 1000;

export type InputCompletionPauseReason = 'credential' | 'quota' | 'temporary';

const CREDENTIAL_ERRORS = new Set<string>([
  AgentRuntimeErrorType.InvalidBedrockCredentials,
  AgentRuntimeErrorType.InvalidGithubCopilotToken,
  AgentRuntimeErrorType.InvalidGithubToken,
  AgentRuntimeErrorType.InvalidProviderAPIKey,
  AgentRuntimeErrorType.InvalidVertexCredentials,
  AgentRuntimeErrorType.NoOpenAIAPIKey,
]);

const QUOTA_ERRORS = new Set<string>([
  AgentRuntimeErrorType.InsufficientQuota,
  ChatErrorType.FreePlanLimit,
  ChatErrorType.InsufficientBudgetForModel,
  ChatErrorType.SubscriptionPlanLimit,
]);

/**
 * A key or quota problem fails every call until the user acts. Anything else (a
 * dropped connection, a busy provider, one refused draft) may pass by itself.
 *
 * The server may put the runtime error type in `message` alone, next to a
 * transport code such as `UNAUTHORIZED`, so both are read.
 */
export const getInputCompletionPauseReason = ({
  errorType,
  httpStatus,
  message,
}: InputCompletionError): InputCompletionPauseReason => {
  const types = [errorType ?? '', message];
  if (httpStatus === 402 || types.some((type) => QUOTA_ERRORS.has(type))) return 'quota';
  if (types.some((type) => CREDENTIAL_ERRORS.has(type))) return 'credential';
  return 'temporary';
};
