import type { Context, Next } from 'hono';

import type { ErrorRenderer } from '../common/errors';
import { getRequestId } from '../common/errors';

const openAIErrorType = (status: number) => {
  switch (status) {
    case 401: {
      return 'authentication_error';
    }
    case 403: {
      return 'permission_error';
    }
    case 404: {
      return 'not_found_error';
    }
    case 429: {
      return 'rate_limit_error';
    }
    default: {
      return status >= 500 ? 'api_error' : 'invalid_request_error';
    }
  }
};

const anthropicErrorType = (status: number) => {
  switch (status) {
    case 401: {
      return 'authentication_error';
    }
    case 402: {
      return 'billing_error';
    }
    case 403: {
      return 'permission_error';
    }
    case 404: {
      return 'not_found_error';
    }
    case 413: {
      return 'request_too_large';
    }
    case 429: {
      return 'rate_limit_error';
    }
    case 529: {
      return 'overloaded_error';
    }
    default: {
      return status >= 500 ? 'api_error' : 'invalid_request_error';
    }
  }
};

/** OpenAI's `{ error: { message, type, param, code } }`; `code` is our catalogue code. */
const renderOpenAIError: ErrorRenderer = ({ code, message, status }, c) => ({
  error: { code, message, param: null, type: openAIErrorType(status) },
  requestId: getRequestId(c),
});

/** Anthropic's `{ type: 'error', error: { type, message } }`. */
const renderAnthropicError: ErrorRenderer = ({ message, status }, c) => ({
  error: { message, type: anthropicErrorType(status) },
  request_id: getRequestId(c),
  type: 'error',
});

/**
 * The OpenAI- and Anthropic-compatible routes answer errors in their vendor's
 * shape, so the vendor SDKs raise a readable error. Registered before
 * authentication, like the OpenResponses renderer, so a missing or revoked key
 * is reported in that shape too.
 */
export const openAIErrors = async (c: Context, next: Next) => {
  c.set('errorRenderer', renderOpenAIError);
  return next();
};

export const anthropicErrors = async (c: Context, next: Next) => {
  c.set('errorRenderer', renderAnthropicError);
  return next();
};
