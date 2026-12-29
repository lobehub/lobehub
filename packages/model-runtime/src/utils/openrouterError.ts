import { isRecord } from './object';

const GENERIC_OPENROUTER_ERROR_PATTERN = /^(?:\d{3}\s+)?provider returned error$/i;

/**
 * OpenRouter wraps upstream provider failures in a generic `Provider returned error`
 * (or `400 Provider returned error`) message and puts the actual upstream body inside
 * `error.metadata.raw`.
 */
export const isGenericOpenRouterErrorMessage = (message: unknown): boolean =>
  typeof message === 'string' && GENERIC_OPENROUTER_ERROR_PATTERN.test(message.trim());

const extractMessageFromRawPayload = (raw: string): string | undefined => {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) {
        const nestedError = parsed.error;
        if (
          isRecord(nestedError) &&
          typeof nestedError.message === 'string' &&
          nestedError.message.trim()
        ) {
          return nestedError.message.trim();
        }
        if (typeof parsed.message === 'string' && parsed.message.trim()) {
          return parsed.message.trim();
        }
        if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
          return parsed.detail.trim();
        }
        if (typeof nestedError === 'string' && nestedError.trim()) {
          return nestedError.trim();
        }
      }
    } catch {
      // Not valid JSON — fall back to the trimmed raw string below.
    }
  }

  return trimmed;
};

/**
 * Extract the underlying upstream message hidden in OpenRouter's `metadata.raw`.
 */
export const extractOpenRouterRawErrorMessage = (value: unknown, depth = 0): string | undefined => {
  if (!isRecord(value) || depth > 4) return undefined;

  if (isRecord(value.metadata) && typeof value.metadata.raw === 'string') {
    const extracted = extractMessageFromRawPayload(value.metadata.raw);
    if (extracted) return extracted;
  }

  for (const nested of [value.error, value.body, value._responseBody]) {
    const extracted = extractOpenRouterRawErrorMessage(nested, depth + 1);
    if (extracted) return extracted;
  }

  return undefined;
};

/**
 * Unwrap OpenRouter's `metadata.raw` into the top-level message when the outer error
 * only exposes the generic `Provider returned error` placeholder.
 */
export const unwrapOpenRouterRawError = (
  errorResult: unknown,
  outerMessage?: string,
): { errorResult: any; message?: string } => {
  const rawMessage = extractOpenRouterRawErrorMessage(errorResult);
  if (!rawMessage) return { errorResult, message: outerMessage };

  const innerMessage = isRecord(errorResult)
    ? isRecord(errorResult.error) && typeof errorResult.error.message === 'string'
      ? errorResult.error.message
      : typeof errorResult.message === 'string'
        ? errorResult.message
        : undefined
    : undefined;

  const shouldUnwrap =
    isGenericOpenRouterErrorMessage(outerMessage) ||
    isGenericOpenRouterErrorMessage(innerMessage) ||
    (!outerMessage && !innerMessage);

  if (!shouldUnwrap) return { errorResult, message: outerMessage };

  if (isRecord(errorResult)) {
    const nextResult: Record<string, unknown> = {
      ...errorResult,
      message: rawMessage,
    };
    if (isRecord(errorResult.error) && isGenericOpenRouterErrorMessage(errorResult.error.message)) {
      nextResult.error = {
        ...errorResult.error,
        message: rawMessage,
      };
    }
    return { errorResult: nextResult, message: rawMessage };
  }

  return { errorResult, message: rawMessage };
};
