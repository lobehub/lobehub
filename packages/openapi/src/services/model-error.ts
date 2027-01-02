import { getErrorCodeSpec } from '@lobechat/model-runtime';
import { HTTPException } from 'hono/http-exception';

import { API_ERROR_CODES, ApiException, codeForStatus } from '../common/errors';

interface ModelFailure {
  errorType?: unknown;
  status?: unknown;
}

export const modelFailureStatus = ({ errorType, status }: ModelFailure): number | undefined => {
  if (typeof errorType === 'number') return errorType;
  if (typeof errorType === 'string') return getErrorCodeSpec(errorType)?.httpStatus;
  if (typeof status === 'number') return status;
};

/** The remaining statuses, including provider auth failures, belong to the upstream. */
export const isCallerStatus = (status?: number): status is 400 | 402 | 413 | 422 | 429 =>
  status === 400 || status === 402 || status === 413 || status === 422 || status === 429;

export const chatModelError = (error: unknown) => {
  if (error instanceof HTTPException || (error instanceof Error && error.name === 'TRPCError'))
    return error;

  const failure: ModelFailure = error && typeof error === 'object' ? (error as ModelFailure) : {};
  const status = modelFailureStatus(failure);
  if (status === undefined && failure.errorType === undefined)
    return new ApiException(500, 'internal_error', 'The chat request failed.');

  // Provider bodies can include request data. Only return catalogue descriptions.
  const code = isCallerStatus(status) ? codeForStatus(status) : 'upstream_error';
  const spec =
    typeof failure.errorType === 'string' ? getErrorCodeSpec(failure.errorType) : undefined;
  const message =
    spec?.description ??
    (status === 429 ? 'The model rate limit was reached.' : API_ERROR_CODES[code].description);
  return new ApiException(isCallerStatus(status) ? status : 500, code, message);
};
