import {
  CLIENT_CAPABILITIES_HEADER,
  resolveAgentInboxAgentId,
  WORK_TYPES_HEADER,
} from '@lobechat/const';
import { type Context as OtContext } from '@lobechat/observability-otel/api';
import { type ClientSecretPayload, type SpendOrigin } from '@lobechat/types';
import type { ClientMetadata } from '@lobechat/utils/server';
import { parseClientMetadata } from '@lobechat/utils/server';
import { TRPCError } from '@trpc/server';
import { parse } from 'cookie';
import debug from 'debug';

import { auth } from '@/auth';
import { canUseWorkspaceApiKeys } from '@/business/server/workspaceApiKey';
import { getServerDB } from '@/database/core/db-adaptor';
import { ApiKeyModel } from '@/database/models/apiKey';
import type { WorkTypeOptIn } from '@/database/models/work/registry';
import { hasActiveWorkspaceMembership } from '@/database/models/workspace';
import { normalizeWorkspaceId } from '@/database/utils/workspace';
import { authEnv, LOBE_CHAT_OIDC_AUTH_HEADER } from '@/envs/auth';
import { extractTraceContext } from '@/libs/observability/traceparent';
import {
  assertOIDCUserActive,
  isOIDCUserInactiveError,
  revocableIssuedAt,
} from '@/libs/oidc-provider/access-control';
import { validateOIDCJWT } from '@/libs/oidc-provider/jwt';
import { TokenKeysUnavailableError } from '@/libs/oidc-provider/tokenKeysError';
import {
  type LlmRelayRequest,
  readLlmRelayRequest,
} from '@/server/modules/AgentRuntime/llmRelay/requestScope';
import { isApiKeyExpired, validateApiKeyFormat } from '@/utils/apiKey';
import { getRequestClientGeo, type RequestClientGeo } from '@/utils/requestClientGeo';
import { getRequestClientIP } from '@/utils/requestClientIP';

import { describeOIDCAuthFailure, setAuthFailureHeader } from '../utils/authFailure';
import type { HeteroOperationCapability } from '../utils/internalJwt';
import { HETERO_OPERATION_JWT_PURPOSE } from '../utils/internalJwt';

// Create context logger namespace
const log = debug('lobe-trpc:lambda:context');
const LOBE_CHAT_API_KEY_HEADER = 'X-API-Key';

interface ValidatedApiKey {
  scopes: string[] | null;
  userId: string;
  workspaceId: string | null;
}

const validateApiKey = async (apiKey: string): Promise<ValidatedApiKey | null> => {
  if (!validateApiKeyFormat(apiKey)) return null;

  try {
    const db = await getServerDB();
    const apiKeyRecord = await ApiKeyModel.findByKey(db, apiKey);

    if (!apiKeyRecord) return null;
    if (!apiKeyRecord.enabled) return null;
    if (isApiKeyExpired(apiKeyRecord.expiresAt)) return null;
    // An agent inbox key works only on the REST agent inbox, never here.
    if (resolveAgentInboxAgentId(apiKeyRecord.scopes)) return null;

    const userApiKeyModel = new ApiKeyModel(
      db,
      apiKeyRecord.userId,
      apiKeyRecord.workspaceId ?? undefined,
    );
    void userApiKeyModel.updateLastUsed(apiKeyRecord.id).catch((error) => {
      log('Failed to update API key last used timestamp: %O', error);
      console.error('Failed to update API key last used timestamp:', error);
    });

    return {
      scopes: apiKeyRecord.scopes ?? null,
      userId: apiKeyRecord.userId,
      workspaceId: apiKeyRecord.workspaceId ?? null,
    };
  } catch (error) {
    log('API key authentication failed: %O', error);
    console.error('API key authentication failed, trying other methods:', error);
    return null;
  }
};

export interface OIDCAuth {
  // Other OIDC information that might be needed (optional, as payload contains all info)
  [key: string]: any;
  // OIDC token data (now the complete payload)
  payload: any;
  // User ID
  sub: string;
}

export interface AuthContext {
  // Add OIDC authentication information
  /**
   * The agent on whose behalf this call runs, used for attribution in durable
   * records (e.g. who reassigned a task).
   *
   * SECURITY: same contract as {@link AuthContext.spendOrigin} — never derived
   * from request input, because it decides whose name a persisted action is
   * recorded under. Populated ONLY by a server-side `createCaller` from an
   * already-authorized run context; a client-supplied value would let a caller
   * pin its own action on somebody else's agent.
   */
  actingAgentId?: string | null;
  /**
   * Set only when the request authenticated via an API key: the key's
   * capability scopes (`null` = full-access key). `undefined` means the
   * request used another auth method and scope enforcement does not apply.
   */
  apiKeyScopes?: string[] | null;
  /**
   * The Better Auth session the request signed in with; `undefined` for any other auth method.
   * Lets the signed-in device tell itself apart in the session list.
   */
  authSessionId?: string;
  /** What the calling client can follow. An older client declares nothing. */
  clientCapabilities?: string[];
  /**
   * Where the request came from, located by an edge the server verifies (`getRequestClientGeo`);
   * `undefined` when none did. Never taken from client input.
   */
  clientGeo?: RequestClientGeo | null;
  clientIp?: string | null;
  clientMetadata?: ClientMetadata;
  /** Server-side tool callers only: restrict generated media to this conversation and kind. */
  generationShareScope?: { topicId: string; type: 'image' | 'video' };
  /**
   * Set with `heteroOperationScope`: what the operation token was minted for,
   * so a route open to several capabilities can tell which of its writes this
   * token may make (`file.createFile` files acceptance evidence only for a
   * Task run).
   */
  heteroOperationCapabilities?: HeteroOperationCapability[];
  /**
   * Set only when a `hetero-operation` token was let through to one of its
   * routes (acceptance evidence, or tool-result image upload): the operation
   * it was minted for. Those routes must keep their writes and reads on this
   * operation — see `authorizeHeteroOperationEvidence`.
   */
  heteroOperationScope?: string;
  jwtPayload?: ClientSecretPayload | null;
  /**
   * The browser tab this request came from, when it subscribed a one-shot
   * relay channel for the request's LLM calls (provider only reachable from
   * the user's device). See `runWithLlmRelayRequest`.
   */
  llmRelay?: LlmRelayRequest;
  marketAccessToken?: string;
  oidcAuth?: OIDCAuth | null;
  oidcClientId?: string;
  resHeaders?: Headers;
  /**
   * Origin attribution for spend produced by this call, forwarded to the
   * billing points the procedure reaches.
   *
   * SECURITY: never derived from request headers or any other client input —
   * it decides who a charge is billed against, so a client could otherwise
   * forge another user's attribution. Populated ONLY by a server-side
   * `createCaller` (see the tool-execution server runtimes), where the values
   * come from the already-authorized run context.
   */
  spendOrigin?: SpendOrigin;
  traceContext?: OtContext;
  userAgent?: string;
  userId?: string | null;
  workspaceId?: string | null;
  workTypeOptIn?: WorkTypeOptIn;
}

const readList = (headers: Headers, name: string) =>
  (headers.get(name) ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const readWorkTypeOptIn = (headers: Headers): WorkTypeOptIn => {
  const types = new Set(readList(headers, WORK_TYPES_HEADER));
  return {
    ...(types.has('artboard') && { includeArtboardWorks: true }),
    ...(types.has('file') && { includeFileWorks: true }),
  };
};

/**
 * Inner function for `createContext` where we create the context.
 * This is useful for testing when we don't want to mock Next.js' request/response
 */
export const createContextInner = async (params?: {
  /** See {@link AuthContext.actingAgentId} — server-side callers only. */
  actingAgentId?: string | null;
  apiKeyScopes?: string[] | null;
  authFailure?: string;
  authSessionId?: string;
  clientCapabilities?: string[];
  clientGeo?: RequestClientGeo | null;
  clientMetadata?: ClientMetadata;
  clientIp?: string | null;
  llmRelay?: LlmRelayRequest;
  marketAccessToken?: string;
  oidcAuth?: OIDCAuth | null;
  oidcClientId?: string;
  /** See {@link AuthContext.spendOrigin} — server-side callers only. */
  spendOrigin?: SpendOrigin;
  traceContext?: OtContext;
  userAgent?: string;
  userId?: string | null;
  workTypeOptIn?: WorkTypeOptIn;
  workspaceId?: string | null;
}): Promise<AuthContext> => {
  log('createContextInner called with params: %O', params);
  const responseHeaders = new Headers();
  if (params?.authFailure && !params.userId) {
    setAuthFailureHeader(responseHeaders, params.authFailure);
  }

  return {
    actingAgentId: params?.actingAgentId,
    apiKeyScopes: params?.apiKeyScopes,
    authSessionId: params?.authSessionId,
    clientCapabilities: params?.clientCapabilities,
    clientGeo: params?.clientGeo,
    clientMetadata: params?.clientMetadata || { type: 'unknown' },
    clientIp: params?.clientIp,
    llmRelay: params?.llmRelay,
    marketAccessToken: params?.marketAccessToken,
    oidcAuth: params?.oidcAuth,
    oidcClientId: params?.oidcClientId,
    resHeaders: responseHeaders,
    spendOrigin: params?.spendOrigin,
    traceContext: params?.traceContext,
    userAgent: params?.userAgent,
    userId: params?.userId,
    workTypeOptIn: params?.workTypeOptIn ?? {},
    // A blank scope is not a workspace. Callers that "resolve" one (an empty
    // header, a blank env var, a `?? ''` on the way through) would otherwise
    // hand `''` to every model, and each write would fail on the `workspaces`
    // foreign key instead of landing in personal data. `undefined` is how the
    // rest of the context already spells "no workspace".
    workspaceId: normalizeWorkspaceId(params?.workspaceId) ?? undefined,
  };
};

export type LambdaContext = Awaited<ReturnType<typeof createContextInner>>;

/**
 * Creates context for an incoming request
 * @link https://trpc.io/docs/v11/context
 */
export const createLambdaContext = async (request: Request): Promise<LambdaContext> => {
  const clientMetadata = parseClientMetadata(request.headers);
  const clientCapabilities = readList(request.headers, CLIENT_CAPABILITIES_HEADER);
  const workTypeOptIn = readWorkTypeOptIn(request.headers);

  // we have a special header to debug the api endpoint in development mode
  // IT WON'T GO INTO PRODUCTION ANYMORE
  const isDebugApi = request.headers.get('lobe-auth-dev-backend-api') === '1';
  const isMockUser = process.env.ENABLE_MOCK_DEV_USER === '1';

  if (process.env.NODE_ENV === 'development' && (isDebugApi || isMockUser)) {
    return createContextInner({
      clientCapabilities,
      clientMetadata,
      userId: process.env.MOCK_DEV_USER_ID,
      workTypeOptIn,
    });
  }

  log('createLambdaContext called for request');
  // for API-response caching see https://trpc.io/docs/v11/caching

  const userAgent = request.headers.get('user-agent') || undefined;
  const clientIp = getRequestClientIP(request.headers);
  const clientGeo = getRequestClientGeo(request.headers);

  // get marketAccessToken from cookies
  const cookieHeader = request.headers.get('cookie');
  const cookies = cookieHeader ? parse(cookieHeader) : {};
  const marketAccessToken = cookies['mp_token'];
  // Extract upstream trace context for parent linking
  const traceContext = extractTraceContext(request.headers);

  log('marketAccessToken from cookie:', marketAccessToken ? '[HIDDEN]' : 'undefined');
  const workspaceId = request.headers.get('X-Workspace-Id')?.trim() || undefined;

  // One-shot relay headers name one channel for one procedure: procedures of a
  // batch would share it (and its call ids). The browser sends relayed calls
  // unbatched, so a batch is never relayed.
  const isBatch = new URL(request.url).searchParams.get('batch') === '1';

  const commonContext = {
    clientCapabilities,
    clientGeo,
    clientMetadata,
    clientIp,
    llmRelay: isBatch ? undefined : readLlmRelayRequest(request.headers),
    marketAccessToken,
    userAgent,
    workTypeOptIn,
    workspaceId,
  };

  const apiKeyToken = request.headers.get(LOBE_CHAT_API_KEY_HEADER)?.trim();
  log('X-API-Key header: %s', apiKeyToken ? 'exists' : 'not found');

  if (apiKeyToken) {
    const apiKeyAuth = await validateApiKey(apiKeyToken);

    if (!apiKeyAuth) {
      log('API key authentication failed; rejecting request without fallback auth');

      return createContextInner({
        ...commonContext,
        traceContext,
        userId: null,
      });
    }

    // Bind the key to its workspace, mirroring the OpenAPI surface
    // (`resolveWorkspaceId` in packages/openapi): a personal key must not reach
    // workspace data, and a workspace key must not be replayed against another
    // workspace via the caller-supplied X-Workspace-Id header.
    if (!apiKeyAuth.workspaceId && workspaceId) {
      log('Personal API key cannot access workspace data; rejecting request');

      return createContextInner({
        ...commonContext,
        traceContext,
        userId: null,
        workspaceId: undefined,
      });
    }

    if (apiKeyAuth.workspaceId && workspaceId && workspaceId !== apiKeyAuth.workspaceId) {
      log('Workspace API key cannot access a different workspace; rejecting request');

      return createContextInner({
        ...commonContext,
        traceContext,
        userId: null,
        workspaceId: undefined,
      });
    }

    // Same gates as the OpenAPI workspace middleware: the issuer must remain
    // an active member, and the workspace must retain its API-key entitlement.
    // Current RBAC is evaluated later and intersects with the key's scopes, so
    // a role downgrade automatically narrows even a full-access key.
    if (apiKeyAuth.workspaceId) {
      const db = await getServerDB();
      const isActiveMember = await hasActiveWorkspaceMembership(db, {
        userId: apiKeyAuth.userId,
        workspaceId: apiKeyAuth.workspaceId,
      });

      if (!isActiveMember) {
        log('Workspace API key issuer is no longer an active member; rejecting request');

        return createContextInner({
          ...commonContext,
          traceContext,
          userId: null,
          workspaceId: undefined,
        });
      }

      if (!(await canUseWorkspaceApiKeys(apiKeyAuth.workspaceId))) {
        log('Workspace API key access is not available for this workspace; rejecting request');

        return createContextInner({
          ...commonContext,
          traceContext,
          userId: null,
          workspaceId: undefined,
        });
      }
    }

    log('API key authentication successful, userId: %s', apiKeyAuth.userId);

    return createContextInner({
      ...commonContext,
      apiKeyScopes: apiKeyAuth.scopes,
      traceContext,
      userId: apiKeyAuth.userId,
      workspaceId: apiKeyAuth.workspaceId ?? undefined,
    });
  }

  let userId;
  let oidcAuth;
  let authFailure: string | undefined;

  // Prioritize checking for OIDC authentication (both standard Authorization and custom Oidc-Auth headers)
  if (authEnv.ENABLE_OIDC) {
    log('OIDC enabled, attempting OIDC authentication');
    const oidcAuthToken = request.headers.get(LOBE_CHAT_OIDC_AUTH_HEADER);
    log('Oidc-Auth header: %s', oidcAuthToken ? 'exists' : 'not found');
    if (!oidcAuthToken) authFailure = 'no_token';

    try {
      if (oidcAuthToken) {
        // Validate the stateless JWT first, then check the current user state
        // so banned/deleted accounts cannot keep using an already-issued token.
        const tokenInfo = await validateOIDCJWT(oidcAuthToken, { verifier: 'trpc' });

        const operationClaims =
          tokenInfo.tokenData.purpose === HETERO_OPERATION_JWT_PURPOSE
            ? {
                capabilities: tokenInfo.payload.capabilities,
                iss: tokenInfo.payload.iss,
                model: tokenInfo.payload.model,
                operation_id: tokenInfo.payload.operation_id,
                provider_id: tokenInfo.payload.provider_id,
                workspace_id: tokenInfo.payload.workspace_id,
              }
            : undefined;
        oidcAuth = {
          payload: tokenInfo.tokenData,
          ...tokenInfo.tokenData, // Spread payload into oidcAuth
          ...operationClaims,
          ...(tokenInfo.tokenData.purpose === 'cli-sandbox' && {
            channel_post_operation_id: tokenInfo.payload.channel_post_operation_id,
            device_exec_operation_id: tokenInfo.payload.device_exec_operation_id,
            device_exec_workspace_id: tokenInfo.payload.device_exec_workspace_id,
          }),
          sub: tokenInfo.userId, // Use tokenData as payload
        };
        userId = tokenInfo.userId;
        const db = await getServerDB();
        await assertOIDCUserActive(db, userId, {
          issuedAt: revocableIssuedAt(tokenInfo.tokenData),
        });
        log('OIDC authentication successful, userId: %s', userId);

        const oidcClientId =
          typeof tokenInfo.clientId === 'string' ? tokenInfo.clientId : undefined;

        // If OIDC authentication is successful, return context immediately
        log('OIDC authentication successful, creating context and returning');
        return createContextInner({
          oidcAuth,
          oidcClientId,
          ...commonContext,
          traceContext,
          userId,
        });
      }
    } catch (error) {
      if (isOIDCUserInactiveError(error)) {
        log('OIDC user is inactive, rejecting request without fallback auth');
        console.error('OIDC authentication failed for inactive user:', error);
        return createContextInner({
          ...commonContext,
          authFailure: 'user_inactive',
          traceContext,
          userId: null,
        });
      }

      // Nobody knows whether the token is valid, so this is not a signed-out user.
      if (error instanceof TokenKeysUnavailableError)
        throw new TRPCError({ cause: error, code: 'SERVICE_UNAVAILABLE', message: error.message });

      // If OIDC authentication fails, log error and continue with other authentication methods
      if (oidcAuthToken) {
        authFailure = describeOIDCAuthFailure(error);
        log('OIDC authentication failed (%s), error: %O', authFailure, error);
        console.error('OIDC authentication failed, trying other methods:', error);
      }
    }
  }

  // If OIDC is not enabled or validation fails, try Better Auth authentication
  log('Attempting Better Auth authentication');
  try {
    const session = await auth.api.getSession({
      headers: request.headers,
    });

    if (session && session?.user?.id) {
      userId = session.user.id;
      log('Better Auth authentication successful, userId: %s', userId);
    } else {
      log('Better Auth authentication failed, no valid session');
    }

    return createContextInner({
      ...commonContext,
      authFailure,
      authSessionId: userId ? session?.session.id : undefined,
      traceContext,
      userId,
    });
  } catch (e) {
    log('Better Auth authentication error: %O', e);
    console.error('better auth err', e);
  }

  // Final return, userId may be undefined
  log(
    'All authentication methods attempted, returning final context, userId: %s',
    userId || 'not authenticated',
  );
  return createContextInner({ ...commonContext, authFailure, traceContext, userId });
};
