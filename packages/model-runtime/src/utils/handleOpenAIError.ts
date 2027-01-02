import OpenAI from 'openai';

import type { ILobeAgentRuntimeErrorType } from '../types/error';
import { AgentRuntimeErrorType } from '../types/error';
import { isErrorCausedByContentFilter } from './isErrorCausedByContentFilter';
import { unwrapOpenRouterRawError } from './openrouterError';

export const handleOpenAIError = (
  error: any,
): { RuntimeError?: ILobeAgentRuntimeErrorType; errorResult: any; message?: string } => {
  let errorResult: any;

  // Check if the error is an OpenAI APIError
  if (error instanceof OpenAI.APIError) {
    // if error is definitely OpenAI APIError, there will be an error object
    if (error.error) {
      errorResult = error.error;
    }
    // Or if there is a cause, we use error cause
    // This often happened when there is a bug of the `openai` package.
    else if (error.cause) {
      errorResult = error.cause;
    }
    // if there is no other request error, the error object is a Response like object
    else {
      errorResult = { headers: error.headers, status: error.status };
    }

    const unwrapped = unwrapOpenRouterRawError(errorResult, error.message);

    return {
      errorResult: unwrapped.errorResult,
      message: unwrapped.message,
      RuntimeError: isErrorCausedByContentFilter(unwrapped.errorResult)
        ? AgentRuntimeErrorType.ProviderContentPolicyViolation
        : undefined,
    };
  } else {
    const err = error as Error;

    errorResult = { cause: err.cause, message: err.message, name: err.name };

    return {
      RuntimeError: AgentRuntimeErrorType.AgentRuntimeError,
      errorResult,
      message: err.message,
    };
  }
};
