import { AgentRuntimeErrorType } from '@lobechat/types';

import { type ErrorPattern, sub } from './patternEntry';

/**
 * Redis and Postgres drop connections in the same words, and nothing in the message tells
 * them apart. Their throws arrive as a bare 500, while the provider adapters label their own
 * with one of these two types, so the scope keeps an outage of ours from being blamed on
 * the provider.
 */
export const MODEL_CONNECTION_PATTERNS: ErrorPattern[] = [
  AgentRuntimeErrorType.AgentRuntimeError,
  AgentRuntimeErrorType.ProviderBizError,
].flatMap((errorType): ErrorPattern[] => [
  {
    code: AgentRuntimeErrorType.ProviderNetworkError,
    errorType,
    match: {
      kind: 'regex',
      value: /\b(?:ECONNREFUSED|ECONNRESET|EPIPE|ENOTFOUND|EAI_AGAIN)\b/,
    },
  },
  {
    code: AgentRuntimeErrorType.ProviderNetworkError,
    errorType,
    match: { kind: 'regex', value: /socket hang up|other side closed/i },
  },
  {
    code: AgentRuntimeErrorType.ProviderNetworkError,
    errorType,
    match: sub('disconnected before secure TLS connection was established'),
  },
  {
    code: AgentRuntimeErrorType.ProviderNetworkError,
    errorType,
    match: sub('aborted due to timeout'),
    note: '`AbortSignal.timeout`. A user stop says "This operation was aborted" and must not match.',
  },
  {
    // Both are only thrown while the body is read, so the provider had begun to answer.
    code: AgentRuntimeErrorType.ProviderStreamInterrupted,
    errorType,
    match: { kind: 'regex', value: /^terminated$|premature close/i },
    note: 'undici / node-fetch',
  },
]);
