import { getErrorCodeSpec } from '@lobechat/model-runtime';
import { AgentRuntimeErrorType, ChatErrorType } from '@lobechat/types';

/**
 * How the background summary should treat a failed model call.
 *
 * Both outcomes end the workflow step normally: throwing here would make the
 * Upstash serve handler answer 500 and have QStash replay the whole run, which
 * turned ordinary provider hiccups into a steady stream of 5xx responses.
 *
 * - `retryable`: the same request may succeed later (timeout, network, 429,
 *   5xx). The topic's watermark is left untouched, so a later dispatch run
 *   picks it up again, until the topic runs out of retries.
 * - `settled`: the same request will fail the same way on every attempt (4xx,
 *   bad credentials, no quota, provider content filter, unparsable structured
 *   output). Retrying only calls, and possibly bills, the model again, so the
 *   topic is marked failed until a new message arrives.
 */
export interface TopicSummaryFailure {
  /** Stable label for logs and the failure marker, e.g. `InvalidProviderAPIKey` or `HTTP_400`. */
  errorType: string;
  /** Short provider message, for logs only. */
  message?: string;
  retryable: boolean;
  /** HTTP status of the upstream response, when there was one. */
  status?: number;
}

const MAX_LOG_MESSAGE_CHARS = 300;

/**
 * Codes outside the auth / quota / config categories that a retry cannot fix
 * either: the chosen model is gone, the local runtime is down, the topic no
 * longer fits the model's context, or the provider's content-safety filter
 * rejected the transcript (the same transcript is rejected again on every
 * attempt; the normalized error keeps the type but not the 403 status).
 */
const SETTLED_REQUEST_ERRORS = new Set<string>([
  AgentRuntimeErrorType.ContentModeration,
  AgentRuntimeErrorType.ExceededContextWindow,
  AgentRuntimeErrorType.ModelNotFound,
  AgentRuntimeErrorType.OllamaServiceUnavailable,
  ChatErrorType.LobeHubModelDeprecated,
]);
const SETTLED_CATEGORIES = new Set(['auth', 'config', 'quota']);

/**
 * Provider refusals that arrive without an HTTP status or a normalized error
 * type. DeepSeek's content filter answers the summary call with a bare
 * `Request blocked.` message; the same transcript is blocked again on every
 * attempt, so it is settled rather than deferred.
 */
const SETTLED_MESSAGE_PATTERN = /^request blocked\b/i;

/**
 * 4xx statuses that may still succeed on a later attempt: request timeout,
 * conflict, too early and rate limiting. Every other 4xx is final.
 */
const RETRYABLE_CLIENT_STATUSES = new Set([408, 409, 425, 429]);

/**
 * Transport failures from the OpenAI SDK and `fetch`, which carry no HTTP
 * status. Unknown errors are retried anyway; naming these only labels the log.
 */
const TRANSIENT_ERROR_NAMES = new Set([
  'APIConnectionError',
  'APIConnectionTimeoutError',
  'AbortError',
  'TimeoutError',
]);

const errorTypeOf = (error: unknown) => {
  const errorType = (error as { errorType?: unknown } | null)?.errorType;
  return typeof errorType === 'string' ? errorType : undefined;
};

/**
 * The most specific error name. SDK errors such as the OpenAI
 * `APIConnectionTimeoutError` keep the default `name` of `Error`, so the class
 * name says more.
 */
const errorNameOf = (error: unknown) => {
  if (!error || typeof error !== 'object') return undefined;
  const { name } = error as { name?: unknown };
  const className = (error as { constructor?: { name?: unknown } }).constructor?.name;
  if (typeof name === 'string' && name && name !== 'Error') return name;
  if (typeof className === 'string' && className && className !== 'Object') return className;
  return typeof name === 'string' && name ? name : undefined;
};

/**
 * The upstream HTTP status. A raw SDK error carries it at the top level; a
 * normalized `{ errorType, error }` payload nests the SDK error (or its body)
 * one or two levels down.
 */
const httpStatusOf = (error: unknown): number | undefined => {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current && typeof current === 'object'; depth += 1) {
    const { status, statusCode } = current as { status?: unknown; statusCode?: unknown };
    const value = typeof status === 'number' ? status : statusCode;
    if (typeof value === 'number' && value >= 400 && value < 600) return value;
    current = (current as { error?: unknown }).error;
  }
  return undefined;
};

const messageOf = (error: unknown): string | undefined => {
  const value =
    error instanceof Error
      ? error.message
      : ((error as { message?: unknown; error?: { message?: unknown } } | null)?.message ??
        (error as { error?: { message?: unknown } } | null)?.error?.message);
  if (typeof value !== 'string' || !value) return undefined;
  return value.length > MAX_LOG_MESSAGE_CHARS ? `${value.slice(0, MAX_LOG_MESSAGE_CHARS)}…` : value;
};

/** The platform refused the call because the user's or workspace's own allowance is used up. */
const BUDGET_REFUSALS = new Set<string>([
  ChatErrorType.FreePlanLimit,
  ChatErrorType.InsufficientBudgetForModel,
  ChatErrorType.SubscriptionPlanLimit,
]);

/**
 * Unlike the other quota errors, this one ends without the user touching the topic: the allowance
 * resets or is topped up. The topic must stay a candidate until then.
 */
export const isBudgetRefusal = (error: unknown) => BUDGET_REFUSALS.has(errorTypeOf(error) ?? '');

/**
 * The user's own model setup rejected the call (invalid key, no balance or
 * budget, unknown or retired model). Retrying cannot succeed until the user
 * changes their settings.
 */
const isUserSettingsRejection = (errorType: string) => {
  const spec = getErrorCodeSpec(errorType);
  if (!spec || spec.attribution !== 'user' || spec.retryable) return false;
  return SETTLED_CATEGORIES.has(spec.category) || SETTLED_REQUEST_ERRORS.has(errorType);
};

/**
 * Decide whether a failed summary / analysis model call is worth retrying.
 *
 * Unknown errors stay retryable, so a bug on our side keeps failing the step
 * visibly instead of being silently recorded as a settled outcome.
 *
 * @param signal - the time limit the call ran under
 */
export const classifyTopicSummaryFailure = (
  error: unknown,
  signal?: AbortSignal,
): TopicSummaryFailure => {
  // Every SDK names an aborted request differently; the signal is what says it was our time limit.
  if (signal?.aborted)
    return { errorType: 'ModelCallTimeout', message: messageOf(error), retryable: true };

  const errorType = errorTypeOf(error);
  const name = errorNameOf(error);
  const status = httpStatusOf(error);
  const message = messageOf(error);
  const failure = (label: string, retryable: boolean): TopicSummaryFailure => ({
    errorType: label,
    message,
    retryable,
    status,
  });

  if (errorType) {
    if (isUserSettingsRejection(errorType)) return failure(errorType, false);
    if (getErrorCodeSpec(errorType)?.retryable) return failure(errorType, true);
  }

  // The model answered, but not with the JSON the schema asks for. Running the
  // same prompt again bills another call for the same likely outcome.
  if (name === 'StructuredOutputError') return failure('StructuredOutputError', false);

  if (status) {
    const retryable = status >= 500 || RETRYABLE_CLIENT_STATUSES.has(status);
    return failure(errorType ?? `HTTP_${status}`, retryable);
  }

  if (message && SETTLED_MESSAGE_PATTERN.test(message)) return failure('RequestBlocked', false);

  if (name && TRANSIENT_ERROR_NAMES.has(name)) return failure(name, true);

  return failure(errorType ?? name ?? 'UnknownError', true);
};
