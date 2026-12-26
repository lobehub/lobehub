import { auth } from '@/auth';
import { stripEmptyUntypedBody } from '@/libs/better-auth/request-body';
import { withNoStore } from '@/server/routeHandlers/middleware/cacheControl';
import type { RouteRequest } from '@/server/utils/routeRequest';

const jsonContentTypeRegex = /^application\/(?:[a-z0-9.+-]*\+)?json/i;

const handler = (request: Request) => auth.handler(request);

const malformedJsonResponse = () =>
  Response.json({ code: 'INVALID_JSON', message: 'Malformed JSON request body' }, { status: 400 });

/**
 * better-call currently treats Request.json() SyntaxError as a server error.
 * Validate JSON bodies at the route boundary so malformed client payloads stay 400s.
 */
const validateJsonBody = async (request: Request) => {
  const contentType = request.headers.get('content-type') || '';
  if (!request.body || !jsonContentTypeRegex.test(contentType)) return;

  try {
    await request.clone().json();
  } catch (error) {
    if (error instanceof SyntaxError) return malformedJsonResponse();
    throw error;
  }
};

// Auth GETs (session, userinfo, OAuth handshakes) are credential-scoped: never
// let an HTTP cache store them.
export const GET = async (request: RouteRequest) => withNoStore(await handler(request));

export const POST = async (request: RouteRequest) => {
  const invalidJsonResponse = await validateJsonBody(request);
  if (invalidJsonResponse) return invalidJsonResponse;

  return handler(await stripEmptyUntypedBody(request));
};
