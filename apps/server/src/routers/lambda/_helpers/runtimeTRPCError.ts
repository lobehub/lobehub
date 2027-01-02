import { getErrorCodeSpec } from '@lobechat/model-runtime';
import { pickNonEmptyString, toRecord } from '@lobechat/utils/object';
import { TRPCError } from '@trpc/server';
import { getStatusKeyFromCode } from '@trpc/server/unstable-core-do-not-import';

import { markSilentTRPCErrorLog } from '@/libs/trpc/utils/errorLogger';

import { toRuntimeErrorCause } from './runtimeErrorCause';

type TRPCErrorCode = ConstructorParameters<typeof TRPCError>[0]['code'];
type TRPCStatusCode = Parameters<typeof getStatusKeyFromCode>[0];

const getRuntimeErrorType = (error: unknown): number | string | undefined => {
  if (!error || typeof error !== 'object') return;

  const errorType = (error as { errorType?: unknown }).errorType;
  return typeof errorType === 'number' || typeof errorType === 'string' ? errorType : undefined;
};

/**
 * The HTTP status a model-runtime error carries: a numeric `errorType` in the
 * 4xx/5xx range (an upstream status, e.g. the `lobehub` provider's 403 usage
 * block), or the `httpStatus` of a named `errorType` in the error spec. Note the
 * spec's 47x pseudo-statuses (`ProviderBizError`, `UpstreamGatewayError`, ...)
 * mark unclassified runtime / upstream failures, not caller errors.
 */
export const getRuntimeErrorStatus = (error: unknown): number | undefined => {
  const errorType = getRuntimeErrorType(error);
  if (typeof errorType === 'number') {
    return errorType >= 400 && errorType <= 599 ? errorType : undefined;
  }

  return getErrorCodeSpec(errorType)?.httpStatus;
};

const getTRPCErrorCodeFromStatus = (status: number): TRPCErrorCode => {
  const code = getStatusKeyFromCode(status as TRPCStatusCode) as TRPCErrorCode;
  // A gateway status (an upstream's 502 / 504) is not ours to answer: the edge
  // in front of the app replaces those with its own page and drops the message.
  if (code === 'BAD_GATEWAY' || code === 'GATEWAY_TIMEOUT') return 'INTERNAL_SERVER_ERROR';
  if (code !== 'INTERNAL_SERVER_ERROR') return code;

  return status >= 400 && status < 500 ? 'BAD_REQUEST' : 'INTERNAL_SERVER_ERROR';
};

const getRuntimeErrorMessage = (error: unknown): string | undefined => {
  const errorRecord = toRecord(error);
  if (!errorRecord) return;

  return (
    pickNonEmptyString(errorRecord.message) ??
    pickNonEmptyString(toRecord(errorRecord.error)?.message) ??
    pickNonEmptyString(errorRecord.errorMessage)
  );
};

/**
 * Map a model-runtime refusal (`{ errorType }`) or a raw provider SDK error
 * (`{ status }`) to a `TRPCError` with the status its error spec names, so a
 * refusal does not reach the client as an empty 500.
 *
 * Returns `undefined` for anything else (unknown errors stay the caller's
 * 500). The cause keeps the runtime payload as `data`, which the lambda
 * errorFormatter forwards to the client as `errorData`.
 */
export const createRuntimeTRPCError = (
  error: unknown,
  options?: { silentHandlerLog?: boolean },
): TRPCError | undefined => {
  const errorType = getRuntimeErrorType(error);
  const runtimeStatus = getRuntimeErrorStatus(error);
  if (runtimeStatus) {
    if (options?.silentHandlerLog && runtimeStatus < 500) markSilentTRPCErrorLog(error);

    return new TRPCError({
      cause: toRuntimeErrorCause(error),
      code: getTRPCErrorCodeFromStatus(runtimeStatus),
      message:
        typeof errorType === 'string'
          ? errorType
          : (getRuntimeErrorMessage(error) ?? `Request failed (${runtimeStatus})`),
    });
  }

  // Raw provider SDK errors (OpenAI/Anthropic APIError) carry an HTTP status
  // but no errorType — the generateObject path rethrows upstream errors
  // verbatim. Without this mapping, tRPC classifies them as
  // INTERNAL_SERVER_ERROR, so a user-channel 4xx (e.g. a BYOK provider
  // rejecting the request) pollutes server 500 monitoring.
  const status = (error as { status?: unknown } | undefined)?.status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    if (options?.silentHandlerLog) markSilentTRPCErrorLog(error);

    return new TRPCError({
      cause: error,
      code: getTRPCErrorCodeFromStatus(status),
      message: error instanceof Error ? error.message : `Provider error (${status})`,
    });
  }

  return undefined;
};

/**
 * The error-spec pseudo-statuses from 470 up (`ProviderBizError`,
 * `UpstreamGatewayError`, ...) and real 5xx mark runtime or upstream faults,
 * which stay a 500.
 */
const UPSTREAM_FAULT_STATUS = 470;

/**
 * Map only a refusal the caller can act on: a budget or plan limit, a usage
 * block, an invalid key, a BYOK provider 4xx. Returns `undefined` for anything
 * else, upstream faults included, which stay the caller's 500.
 *
 * A rejected provider key is not the caller's session: a 401 would make the
 * client log the user out, so it answers PRECONDITION_FAILED instead.
 */
export const createRuntimeRefusalTRPCError = (error: unknown): TRPCError | undefined => {
  const runtimeStatus = getRuntimeErrorStatus(error);
  if (runtimeStatus !== undefined && runtimeStatus >= UPSTREAM_FAULT_STATUS) return;

  const runtimeError = createRuntimeTRPCError(error);
  if (!runtimeError || runtimeError.code === 'INTERNAL_SERVER_ERROR') return;
  if (runtimeError.code !== 'UNAUTHORIZED') return runtimeError;

  return new TRPCError({
    cause: runtimeError.cause,
    code: 'PRECONDITION_FAILED',
    message: runtimeError.message,
  });
};
