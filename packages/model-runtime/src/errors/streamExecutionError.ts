import { AgentRuntimeErrorType, ChatErrorType } from '@lobechat/types';

type UnknownRecord = Record<string, unknown>;

const toRecord = (value: unknown): UnknownRecord | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;

const pickString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const pickErrorCode = (value: unknown): string | number | undefined =>
  typeof value === 'string' || typeof value === 'number' ? value : undefined;

/**
 * Codes a stream `error` payload may legitimately carry in its `type` field.
 *
 * Stream error data is untyped: providers pass their own vocabulary through
 * (`api_error`, `invalid_request_error`, the bare string `error`, …), so `type`
 * is only promoted to a classification when it names a code we actually own.
 */
const KNOWN_ERROR_CODES = new Set<string>([
  ...Object.values(AgentRuntimeErrorType),
  ...Object.values(ChatErrorType).map(String),
]);

export interface StreamExecutionErrorOptions {
  /** Prepended to the message, e.g. `LLM stream error: ` for server logs. */
  messagePrefix?: string;
}

/**
 * Wrap an LLM stream error payload into a throwable Error that keeps its classification.
 *
 * Stream sources emit three shapes:
 *
 * - flat: `{ message }`;
 * - classified: the code in `type`, the human text under `body.message`, e.g.
 *   `{ body: { context, message, provider }, type: 'ProviderContentPolicyViolation' }`.
 *   A failed `/webapi/chat` request reaches the client in this shape too
 *   (`{ body: { errorType, provider }, message, type: 'InvalidProviderAPIKey' }`);
 * - provider runtime error: `{ error: { message }, errorType, provider }`.
 *
 * The error formatters (`normalizeChatMessageError`, `formatErrorForState`) read the code from
 * `errorType` and deliberately ignore `type` on Error instances, so copying the payload onto a
 * plain Error used to record every classified failure as a bare 500, and the conversation showed
 * the generic error instead of the matching card (for example the missing API key card).
 */
export const createStreamExecutionError = (
  errorData: unknown,
  { messagePrefix = '' }: StreamExecutionErrorOptions = {},
): Error => {
  const errorRecord = toRecord(errorData);
  const body = toRecord(errorRecord?.body);
  const nestedError = toRecord(errorRecord?.error);
  const message =
    pickString(errorRecord?.message) ??
    pickString(body?.message) ??
    pickString(nestedError?.message) ??
    (typeof errorData === 'string' ? errorData : JSON.stringify(errorData));
  const error = new Error(`${messagePrefix}${message || 'LLM stream failed'}`);

  if (errorRecord) {
    const { message: _message, ...details } = errorRecord;
    Object.assign(error, details);

    const errorType = pickErrorCode(errorRecord.errorType) ?? pickErrorCode(errorRecord.type);
    if (errorType !== undefined && KNOWN_ERROR_CODES.has(String(errorType))) {
      // The formatters build the display body from `_responseBody ?? error ?? <thrown value>`.
      // Without it the Error itself becomes the body and `provider` / `context` end up one level
      // below the `ChatMessageError.body` contract the renderers read. Without a `body`, the
      // provider error itself is the display body, shaped as `/webapi/chat` answers it
      // (`{ error, provider }`): the Ollama card reads `body.error.message`.
      const responseBody =
        body ??
        (nestedError
          ? {
              error: nestedError,
              ...(errorRecord.provider === undefined ? {} : { provider: errorRecord.provider }),
            }
          : undefined);
      Object.assign(error, { errorType, ...(responseBody ? { _responseBody: responseBody } : {}) });
    }
  }

  return error;
};
