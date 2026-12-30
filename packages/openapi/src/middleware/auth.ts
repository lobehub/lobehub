import { resolveAgentInboxAgentId } from '@lobechat/const/apiKeyScope';
import debug from 'debug';
import type { Context, Next } from 'hono';
import { HTTPException } from 'hono/http-exception';

import { getServerDB } from '@/database/core/db-adaptor';
import { ApiKeyModel } from '@/database/models/apiKey';
import { authEnv } from '@/envs/auth';
import { assertOIDCUserActive, revocableIssuedAt } from '@/libs/oidc-provider/access-control';
import { validateOIDCJWT } from '@/libs/oidc-provider/jwt';
import { MCP_PATH } from '@/libs/oidc-provider/mcpEndpoint';
import {
  findClientOwner,
  getOpenPlatformFlags,
  oauthTokenApiScopes,
} from '@/libs/oidc-provider/openPlatform';
import { TokenKeysUnavailableError } from '@/libs/oidc-provider/tokenKeysError';
import { validateApiKeyFormat } from '@/utils/apiKey';
import { extractBearerToken } from '@/utils/server/auth';

// Create context logger namespace
const log = debug('lobe-hono:auth-middleware');

const AGENT_INBOX_PATH = '/api/v1/agent/inbox';

const isUnder = (pathname: string, base: string) =>
  pathname === base || pathname.startsWith(`${base}/`);

/** The MCP endpoint may serve the same inbox to the same key (`businessMcpExtension`). */
const isAgentInboxPath = (pathname: string) =>
  isUnder(pathname, AGENT_INBOX_PATH) || isUnder(pathname, MCP_PATH);

const ANTHROPIC_COMPAT_PATH = '/api/v1/anthropic';

/**
 * Anthropic SDKs and Claude Code send their key as `x-api-key`, so the
 * Anthropic-compatible routes accept a LobeHub API key there too. Only that
 * format: an operation token in the same header belongs to the relay.
 */
const anthropicApiKeyHeader = (c: Context) => {
  if (!isUnder(new URL(c.req.url).pathname, ANTHROPIC_COMPAT_PATH)) return;
  const key = c.req.header('x-api-key')?.trim();
  return key && validateApiKeyFormat(key) ? key : undefined;
};

/**
 * Standard Hono authentication middleware
 * Supports both OIDC tokens and API keys via Bearer token
 */
export const userAuthMiddleware = async (c: Context, next: Next) => {
  // Development mode debug bypass
  const isDebugApi = c.req.header('lobe-auth-dev-backend-api') === '1';
  const isMockUser = process.env.ENABLE_MOCK_DEV_USER === '1';
  if (process.env.NODE_ENV === 'development' && (isDebugApi || isMockUser)) {
    log('Development debug mode, using mock user ID');
    c.set('userId', process.env.MOCK_DEV_USER_ID || 'DEV_USER');
    c.set('authType', 'debug');
    return next();
  }

  log('Processing authentication for request: %s %s', c.req.method, c.req.url);

  // Get Authorization header (standard Bearer token)
  const authorizationHeader = c.req.header('Authorization');
  const bearerToken = extractBearerToken(authorizationHeader) ?? anthropicApiKeyHeader(c);

  let userId: string | null = null;
  let authType: string | null = null;
  let authData: any = null;
  let apiKeyWorkspaceId: string | null | undefined;
  // capability scopes of the API key (`null` = full-access key)
  let apiKeyScopes: string[] | null = null;
  // API scopes an OAuth token is narrowed to (`undefined` = not narrowed)
  let oauthScopes: string[] | undefined;
  // workspace a client_credentials token is bound to (`null` = personal)
  let oauthClientWorkspaceId: string | null = null;

  // Try Bearer token authentication - check format first to determine type
  if (bearerToken) {
    log('Bearer token received: present');

    // Check if bearerToken matches API Key format (prefix + 16 alphanumeric chars)
    const isApiKeyFormat = validateApiKeyFormat(bearerToken);
    log('API Key format validation result: %s', isApiKeyFormat);

    if (isApiKeyFormat) {
      // Try API Key authentication
      log('Bearer token matches API Key format, attempting API Key authentication');

      // Always read the current row. Scope edits, disable and revoke are
      // authorization changes, so a process-local TTL cache would preserve
      // stale privileges across requests and server instances.
      try {
        const db = await getServerDB();
        const apiKeyRecord = await ApiKeyModel.findByKey(db, bearerToken);

        if (apiKeyRecord?.enabled) {
          const isExpired = apiKeyRecord.expiresAt && new Date() > new Date(apiKeyRecord.expiresAt);

          // An agent inbox key speaks for one hosted agent, on the agent inbox alone (REST or MCP).
          const misusedInboxKey =
            !!resolveAgentInboxAgentId(apiKeyRecord.scopes) &&
            !isAgentInboxPath(new URL(c.req.url).pathname);

          if (misusedInboxKey) {
            log('Agent inbox key used outside the agent inbox');
          } else if (!isExpired) {
            userId = apiKeyRecord.userId;
            authType = 'apikey';
            authData = { apiKeyId: apiKeyRecord.id, apiKeyName: apiKeyRecord.name };
            apiKeyWorkspaceId = apiKeyRecord.workspaceId;
            apiKeyScopes = apiKeyRecord.scopes ?? null;

            log(
              'API Key authentication successful, userId: %s, apiKeyId: %s',
              userId,
              apiKeyRecord.id,
            );

            const userApiKeyModel = new ApiKeyModel(
              db,
              apiKeyRecord.userId,
              apiKeyRecord.workspaceId ?? undefined,
            );
            void userApiKeyModel.updateLastUsed(apiKeyRecord.id).catch((error) => {
              log('Failed to update API Key last used timestamp: %O', error);
            });
          } else {
            log('API Key is expired');
          }
        } else if (apiKeyRecord) {
          log('API Key is disabled');
        } else {
          log('API Key not found in database');
        }
      } catch (error) {
        log('API Key authentication failed: %O', error);
      }
    } else if (authEnv.ENABLE_OIDC) {
      // Try OIDC authentication
      log('Bearer token does not match API Key format, attempting OIDC authentication');

      try {
        // Use direct JWT validation instead of OIDCService
        // This transport enforces API scopes, so it is the one place scoped
        // and machine tokens are accepted.
        const tokenInfo = await validateOIDCJWT(bearerToken, {
          allowClientCredentials: getOpenPlatformFlags().clientCredentials,
          allowScopedTokens: true,
          pathname: new URL(c.req.url).pathname,
          verifier: 'openapi',
        });
        if (tokenInfo.tokenData?.purpose === 'hetero-operation') {
          throw new Error('Operation tokens are only accepted by heterogeneous model endpoints');
        }
        const db = await getServerDB();
        await assertOIDCUserActive(db, tokenInfo.userId, {
          issuedAt: revocableIssuedAt(tokenInfo.tokenData),
        });

        const { clientCredentials, workspaceId } = tokenInfo.tokenData;
        if (clientCredentials) {
          // A machine token outlives nothing it was minted from: a client that
          // was disabled, deleted or moved since then stops working at once.
          const owner = tokenInfo.clientId
            ? await findClientOwner(db, tokenInfo.clientId as string)
            : undefined;
          if (
            !owner ||
            owner.userId !== tokenInfo.userId ||
            (owner.workspaceId ?? null) !== (workspaceId ?? null)
          ) {
            throw new Error('The OAuth client of this token is no longer active');
          }
          oauthClientWorkspaceId = owner.workspaceId ?? null;
        }

        userId = tokenInfo.userId;
        authType = clientCredentials ? 'oauth_client' : 'oidc';
        authData = tokenInfo.tokenData;
        oauthScopes = oauthTokenApiScopes({
          clientCredentials,
          clientId: tokenInfo.clientId as string | undefined,
          scope: tokenInfo.tokenData.scope as string | undefined,
        });

        log('OIDC authentication successful, userId: %s', userId);
      } catch (error) {
        log('OIDC authentication failed: %O', error);
        if (error instanceof TokenKeysUnavailableError)
          throw new HTTPException(503, { cause: error, message: 'Try again later' });
      }
    } else {
      log('Bearer token provided but does not match API Key format and OIDC is not enabled');
    }
  }

  // Set authentication context in Hono context
  if (userId) {
    c.set('userId', userId);
    c.set('authType', authType);
    c.set('authData', authData);
    c.set('authorizationHeader', authorizationHeader);
    // Credentials bound to one workspace (API keys, client_credentials tokens)
    c.set(
      'apiKeyWorkspaceId',
      authType === 'apikey'
        ? (apiKeyWorkspaceId ?? null)
        : authType === 'oauth_client'
          ? oauthClientWorkspaceId
          : undefined,
    );
    // `undefined` = not narrowed by scopes; `null` = full-access key; a list
    // narrows a restricted API key or an OAuth token to those scopes
    c.set('apiKeyScopes', authType === 'apikey' ? apiKeyScopes : oauthScopes);

    log('Authentication successful - userId: %s, authType: %s', userId, authType);
  } else {
    log('Authentication failed - no valid credentials found');
    // Don't throw error here, let individual routes decide if auth is required
    c.set('userId', null);
    c.set('authType', null);
  }

  await next();
};

/**
 * Helper middleware to require authentication
 * Throws 401 error if user is not authenticated
 */
export const requireAuth = async (c: Context, next: Next) => {
  const userId = c.get('userId');

  if (!userId) {
    log('Authentication required but user not authenticated');
    throw new HTTPException(401, { message: 'Authentication required' });
  }

  return next();
};
