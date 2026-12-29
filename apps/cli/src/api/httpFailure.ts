/**
 * What the CLI can tell about a failed request to the server, and a `fetch`
 * for the tRPC links that turns a page that is not JSON into an error that
 * says so.
 *
 * Without it, an edge in front of the server (Cloudflare) answering with its
 * own HTML block page surfaced as `Unexpected token '<', "<!DOCTYPE "... is
 * not valid JSON`: no status, no ray id, nothing to match it to the edge's
 * logs, and no hint that the server itself never saw the request.
 */

import { cliFetch } from './fetch';

export const OPERATION_ID_HEADER = 'x-lobe-operation-id';

/** Response headers worth quoting: enough to find the request in the edge's logs. */
interface ResponseTrace {
  cfRay?: string;
  contentType?: string;
  server?: string;
  status: number;
}

const traceOf = (response: Response): ResponseTrace => ({
  cfRay: response.headers.get('cf-ray') ?? undefined,
  contentType: response.headers.get('content-type') ?? undefined,
  server: response.headers.get('server') ?? undefined,
  status: response.status,
});

const formatTrace = ({ cfRay, contentType, server, status }: ResponseTrace): string =>
  [
    `HTTP ${status}`,
    contentType ? contentType.split(';')[0].trim() : undefined,
    cfRay ? `cf-ray ${cfRay}` : server ? `server ${server}` : undefined,
  ]
    .filter(Boolean)
    .join(', ');

/**
 * The server, or something in front of it, answered with a page that is not
 * JSON. A tRPC server always answers JSON, so this is almost always the edge
 * (a WAF block page, a gateway error page) and the server never got the request.
 */
export class NonJsonResponseError extends Error {
  readonly cfRay?: string;
  readonly contentType?: string;
  readonly server?: string;
  readonly status: number;

  constructor(trace: ResponseTrace) {
    super(`Server returned a non-JSON response (${formatTrace(trace)})`);
    this.name = 'NonJsonResponseError';
    this.cfRay = trace.cfRay;
    this.contentType = trace.contentType;
    this.server = trace.server;
    this.status = trace.status;
  }
}

/** `fetch` for the tRPC links: rejects a non-JSON answer with {@link NonJsonResponseError}. */
export const jsonOnlyFetch = async (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Response> => {
  const response = await cliFetch(input, init);
  const contentType = response.headers.get('content-type');
  if (contentType && !contentType.toLowerCase().includes('json')) {
    // Release the socket; the page itself is of no use.
    await response.body?.cancel().catch(() => {});
    throw new NonJsonResponseError(traceOf(response));
  }
  return response;
};

/**
 * Tag requests that carry an `operationId` with it, so the requests of one run
 * can be found in the edge's and the server's access logs.
 */
export const withOperationHeader = (
  headers: Record<string, string>,
  input: unknown,
): Record<string, string> => {
  const operationId =
    input && typeof input === 'object' ? (input as { operationId?: unknown }).operationId : null;
  return typeof operationId === 'string' && operationId
    ? { ...headers, [OPERATION_ID_HEADER]: operationId }
    : headers;
};

export interface RequestFailure {
  /** Whether the answer came from something in front of the server (a non-JSON page). */
  fromEdge: boolean;
  status?: number;
  /** One line for logs and error messages: status, content type, ray id, and the message. */
  summary: string;
}

const isResponse = (value: unknown): value is Response =>
  !!value &&
  typeof value === 'object' &&
  typeof (value as Response).status === 'number' &&
  typeof (value as Response).headers?.get === 'function';

/**
 * Describe a failed request from whatever the tRPC client threw: the
 * {@link NonJsonResponseError} from {@link jsonOnlyFetch}, or a tRPC error
 * whose `meta.response` is the server's JSON answer.
 */
export const describeRequestFailure = (error: unknown): RequestFailure => {
  const message = error instanceof Error ? error.message : String(error);
  const cause = (error as { cause?: unknown } | null)?.cause;
  const nonJson =
    error instanceof NonJsonResponseError
      ? error
      : cause instanceof NonJsonResponseError
        ? cause
        : undefined;
  if (nonJson) return { fromEdge: true, status: nonJson.status, summary: nonJson.message };

  const response = (error as { meta?: { response?: unknown } } | null)?.meta?.response;
  if (isResponse(response)) {
    return {
      fromEdge: false,
      status: response.status,
      summary: `${formatTrace(traceOf(response))}: ${message}`,
    };
  }
  const httpStatus = (error as { data?: { httpStatus?: unknown } } | null)?.data?.httpStatus;
  if (typeof httpStatus === 'number') {
    return { fromEdge: false, status: httpStatus, summary: `HTTP ${httpStatus}: ${message}` };
  }
  return { fromEdge: false, summary: message };
};
