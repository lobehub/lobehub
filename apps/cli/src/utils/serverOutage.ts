/**
 * Whether a failed LobeHub API call hit a server-side outage rather than a
 * request problem: a 5xx/timeout tRPC code, or a response that is not tRPC at
 * all — the HTML error page an edge proxy returns while the app's pods are
 * restarting or failing readiness, which the tRPC client surfaces as a JSON
 * parse error. These recover on their own within minutes, so callers holding
 * the only copy of a finished run's output wait longer for them than for an
 * unexplained failure.
 */
const OUTAGE_CODES = new Set([
  'BAD_GATEWAY',
  'GATEWAY_TIMEOUT',
  'INTERNAL_SERVER_ERROR',
  'SERVICE_UNAVAILABLE',
  'TIMEOUT',
  'TOO_MANY_REQUESTS',
]);

const NON_JSON_RESPONSE =
  /Unexpected token '?<|<!DOCTYPE|<html|is not valid JSON|Unexpected end of JSON/i;

export const isNonJsonResponseError = (error: unknown): boolean =>
  error instanceof Error && NON_JSON_RESPONSE.test(error.message);

export const isServerOutageError = (error: unknown): boolean => {
  const data = (error as { data?: { code?: unknown; httpStatus?: unknown } } | null)?.data;
  if (typeof data?.code === 'string' && OUTAGE_CODES.has(data.code)) return true;
  if (typeof data?.httpStatus === 'number' && (data.httpStatus >= 500 || data.httpStatus === 429))
    return true;
  return isNonJsonResponseError(error);
};

/**
 * A readable reason for an upload that failed, in place of the raw transport
 * message. `Unexpected token '<', "<!DOCTYPE "... is not valid JSON` tells the
 * user nothing; that the server answered with an error page does.
 */
export const describeUploadFailure = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : String(error);
  if (isNonJsonResponseError(error))
    return 'LobeHub returned an error page instead of a response (the service was temporarily unavailable)';
  return raw;
};
