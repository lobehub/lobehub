import type { ChatCompletionErrorPayload } from '@lobechat/model-runtime';
import { AgentRuntimeError } from '@lobechat/model-runtime';
import { context as otContext } from '@lobechat/observability-otel/api';
import type { ClientSecretPayload } from '@lobechat/types';
import { ChatErrorType } from '@lobechat/types';

import { auth } from '@/auth';
import { getServerDB } from '@/database/core/db-adaptor';
import type { LobeChatDatabase } from '@/database/type';
import { LOBE_CHAT_OIDC_AUTH_HEADER } from '@/envs/auth';
import { extractTraceContext, injectActiveTraceHeaders } from '@/libs/observability/traceparent';
import { assertOIDCUserActive, revocableIssuedAt } from '@/libs/oidc-provider/access-control';
import { validateOIDCJWT } from '@/libs/oidc-provider/jwt';
import {
  HETERO_OPERATION_JWT_PURPOSE,
  validateHeteroOperationClaims,
} from '@/libs/trpc/utils/internalJwt';
import { createErrorResponse } from '@/utils/errorResponse';

type RequestOptions = { params: Promise<{ provider?: string }> };

export type RequestHandler = (
  req: Request,
  options: RequestOptions & {
    jwtPayload: ClientSecretPayload;
    serverDB: LobeChatDatabase;
    userId: string;
  },
) => Promise<Response>;

interface OIDCClientDebugInfo {
  clientId?: string;
  payload?: Record<string, unknown>;
}

const isUnauthorizedAuthError = (error: unknown) => {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'UNAUTHORIZED';
};

/**
 * Decode JWT payload for debugging only.
 * The decoded payload must never be trusted for authorization decisions.
 */
const getOIDCClientDebugInfo = (token?: string | null): OIDCClientDebugInfo => {
  if (!token) return {};

  const [, payload] = token.split('.');
  if (!payload) return {};

  try {
    const normalizedPayload = payload.replaceAll('-', '+').replaceAll('_', '/');
    const decodedPayload = JSON.parse(Buffer.from(normalizedPayload, 'base64').toString('utf8')) as
      Record<string, unknown> | undefined;

    const clientId =
      typeof decodedPayload?.client_id === 'string' ? decodedPayload.client_id : undefined;

    return { clientId, payload: decodedPayload };
  } catch {
    return {};
  }
};

export const checkAuth =
  (handler: RequestHandler) => async (req: Request, options: RequestOptions) => {
    // Clone the request to avoid "Response body object should not be disturbed or locked" error
    // in Next.js 16 when the body stream has been consumed by Next.js internal mechanisms
    // This ensures the handler can safely read the request body
    const clonedReq = req.clone();

    // Get serverDB for database access
    const serverDB = await getServerDB();

    // we have a special header to debug the api endpoint in development mode
    const isDebugApi = req.headers.get('lobe-auth-dev-backend-api') === '1';
    const isMockUser = process.env.ENABLE_MOCK_DEV_USER === '1';
    if (process.env.NODE_ENV === 'development' && (isDebugApi || isMockUser)) {
      const mockUserId = process.env.MOCK_DEV_USER_ID || 'DEV_USER';
      return handler(clonedReq, {
        ...options,
        jwtPayload: { userId: mockUserId },
        serverDB,
        userId: mockUserId,
      });
    }

    let userId: string;

    try {
      // OIDC authentication (CLI)
      const oidcAuthorization = req.headers.get(LOBE_CHAT_OIDC_AUTH_HEADER);
      if (oidcAuthorization) {
        const oidc = await validateOIDCJWT(oidcAuthorization, { verifier: 'webapi' });
        userId = oidc.userId;
        await assertOIDCUserActive(serverDB, userId, {
          issuedAt: revocableIssuedAt(oidc.tokenData),
        });
        // A device run's caller token works here only in the run's workspace
        // while the run lasts, the same as on the tRPC routes.
        if (oidc.tokenData?.purpose === HETERO_OPERATION_JWT_PURPOSE) {
          const claims = validateHeteroOperationClaims(oidc.payload);
          if (claims?.capabilities.includes('caller:act')) {
            const { authorizeHeteroCallerToken, HeteroCallerTokenError } =
              await import('@/server/services/heterogeneousAgent/callerToken');
            await authorizeHeteroCallerToken({
              claims,
              db: serverDB,
              requestedWorkspaceId: req.headers.get('X-Workspace-Id'),
            }).catch((error) => {
              if (!(error instanceof HeteroCallerTokenError)) throw error;
              throw AgentRuntimeError.createError(
                error.status === 401 ? ChatErrorType.Unauthorized : ChatErrorType.Forbidden,
                { message: error.message },
              );
            });
          }
        }
      } else {
        // Better Auth session authentication (web)
        const session = await auth.api.getSession({
          headers: req.headers,
        });

        if (!session?.user?.id) {
          throw AgentRuntimeError.createError(ChatErrorType.Unauthorized);
        }

        userId = session.user.id;
      }
    } catch (e) {
      const params = await options.params;
      const oidcAuthorization = req.headers.get(LOBE_CHAT_OIDC_AUTH_HEADER);

      // Only log OIDC auth failures — better-auth session failures are a common
      // baseline (unauthenticated browser hits) and would otherwise flood logs.
      if (oidcAuthorization) {
        const oidcDebugInfo = getOIDCClientDebugInfo(oidcAuthorization);

        console.info('[auth] OIDC authentication failed', {
          clientId: oidcDebugInfo.clientId,
          code: (e as { code?: string })?.code,
          path: new URL(req.url).pathname,
          provider: params?.provider,
          userAgent: req.headers.get('user-agent'),
          xClientType: req.headers.get('x-client-type'),
        });
      }

      // if the error is not a ChatCompletionErrorPayload, it means the application error
      if (!(e as ChatCompletionErrorPayload).errorType) {
        if (isUnauthorizedAuthError(e)) {
          return createErrorResponse(ChatErrorType.Unauthorized, {
            error: e,
            provider: params?.provider,
          });
        }

        // other issue will be internal server error
        console.error(e);
        return createErrorResponse(ChatErrorType.InternalServerError, {
          error: e,
          provider: params?.provider,
        });
      }

      const {
        errorType = ChatErrorType.InternalServerError,
        error: errorContent,
        ...res
      } = e as ChatCompletionErrorPayload;

      const error = errorContent || e;

      return createErrorResponse(errorType, { error, ...res, provider: params?.provider });
    }

    const jwtPayload: ClientSecretPayload = { userId };

    const extractedContext = extractTraceContext(req.headers);

    const res = await otContext.with(extractedContext, () =>
      handler(clonedReq, { ...options, jwtPayload, serverDB, userId }),
    );

    // Only inject trace headers when the handler returns a Response
    // NOTICE: this is related to src/app/(backend)/webapi/chat/[provider]/route.test.ts
    if (!(res instanceof Response)) {
      console.warn(
        'Response is not an instance of Response, skipping trace header injection. Possibly bug or mocked response in tests, please check and make sure this is intended behavior.',
      );
      return res;
    }

    try {
      const headers = new Headers(res.headers);
      const traceparent = injectActiveTraceHeaders(headers);
      if (!traceparent) {
        return res;
      }

      return new Response(res.body, { headers, status: res.status, statusText: res.statusText });
    } catch (err) {
      console.error('Failed to inject trace headers:', err);
      return res;
    }
  };
