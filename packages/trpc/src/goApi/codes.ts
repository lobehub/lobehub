import type { TRPCError } from '@trpc/server';

type TRPCCode = TRPCError['code'];

/** The codes of tRPC, those of Connect that mean the same, and the HTTP status of a tRPC answer. */
const CODES: readonly (readonly [trpc: TRPCCode, connect: string, httpStatus: number])[] = [
  ['BAD_REQUEST', 'invalid_argument', 400],
  ['UNAUTHORIZED', 'unauthenticated', 401],
  ['FORBIDDEN', 'permission_denied', 403],
  ['NOT_FOUND', 'not_found', 404],
  ['TIMEOUT', 'deadline_exceeded', 408],
  ['CONFLICT', 'aborted', 409],
  ['CONFLICT', 'already_exists', 409],
  ['PRECONDITION_FAILED', 'failed_precondition', 412],
  ['TOO_MANY_REQUESTS', 'resource_exhausted', 429],
  ['CLIENT_CLOSED_REQUEST', 'canceled', 499],
  ['INTERNAL_SERVER_ERROR', 'internal', 500],
  ['NOT_IMPLEMENTED', 'unimplemented', 501],
  ['SERVICE_UNAVAILABLE', 'unavailable', 503],
];

export const fromConnectCode = (code: string): { code: TRPCCode; httpStatus: number } => {
  const [trpc, , httpStatus] =
    CODES.find(([, connect]) => connect === code) ?? (['INTERNAL_SERVER_ERROR', '', 500] as const);
  return { code: trpc, httpStatus };
};
