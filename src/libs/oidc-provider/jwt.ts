import {
  ACCEPTANCE_EXTENSION_RESOURCE,
  ACCEPTANCE_REVIEW_TOKEN_TTL_SECONDS,
  acceptanceReviewFromResource,
  siteReviewFromResource,
} from '@lobechat/const';
import {
  DEVICE_EXEC_JWT_PURPOSE,
  DEVICE_STREAM_JWT_PURPOSE,
  MANAGED_DEVICE_JWT_PURPOSE,
  TUNNEL_ACCESS_JWT_PURPOSE,
  WORKSPACE_DEVICE_CONNECT_JWT_PURPOSE,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';

import { authEnv } from '@/envs/auth';

import {
  isAcceptanceExtensionClient,
  isAcceptanceReviewClient,
  isAcceptanceReviewIssued,
} from './acceptanceReview';
import { isAudienceAllowedOn } from './businessResources';
import { issueToken, TOKEN_TYPES } from './issueToken';
import {
  CLIENT_CREDENTIALS_OWNER_CLAIM,
  CLIENT_CREDENTIALS_WORKSPACE_CLAIM,
  oauthTokenApiScopes,
} from './openPlatform';
import { getVerificationKeys, verifyJwt } from './tokenKeys';
import { TokenKeysUnavailableError } from './tokenKeysError';
import { countAcceptedToken, type TokenVerifier } from './tokenUsage';

const log = debug('oidc-jwt');

/** See `@lobechat/types` `deviceGatewayToken`: these tokens are not logins. */
const DEVICE_GATEWAY_ONLY_PURPOSES = new Set<unknown>([
  DEVICE_EXEC_JWT_PURPOSE,
  DEVICE_STREAM_JWT_PURPOSE,
  MANAGED_DEVICE_JWT_PURPOSE,
  TUNNEL_ACCESS_JWT_PURPOSE,
  WORKSPACE_DEVICE_CONNECT_JWT_PURPOSE,
]);

/** What the purposes of all tickets for the gateway of Agent Runtime start with, see `TOKEN_TYPES`. */
const TICKET_PURPOSE = 'agent-runtime-';

/**
 * Get JWKS key string from environment
 * Uses JWKS_KEY which already has fallback to OIDC_JWKS_KEY in authEnv
 */
const getJwksKeyString = () => {
  return authEnv.JWKS_KEY;
};

/**
 * Get JWKS from environment variables, for the provider built into this server
 * This JWKS is a JSON object containing RS256 private keys
 */
export const getJWKS = (): object => {
  try {
    const jwksString = getJwksKeyString();

    if (!jwksString) {
      throw new Error(
        'JWKS_KEY environment variable is required. Please use scripts/generate-oidc-jwk.mjs to generate JWKS.',
      );
    }

    // Attempt to parse JWKS JSON string
    const jwks = JSON.parse(jwksString);

    // Check if JWKS format is valid
    if (!jwks.keys || !Array.isArray(jwks.keys) || jwks.keys.length === 0) {
      throw new Error('Invalid JWKS format: missing or empty keys array');
    }

    // Check if there is an RS256 algorithm key
    const hasRS256Key = jwks.keys.some((key: any) => key.alg === 'RS256' && key.kty === 'RSA');
    if (!hasRS256Key) {
      throw new Error('No RSA key with RS256 algorithm found in JWKS');
    }

    // oidc-provider 9.14+ rejects any `key_ops` member ("jwks.keys[0].key_ops is not
    // supported"), but keys exported through Web Crypto carry `key_ops: ['sign']`.
    // The provider only signs with these keys, so dropping the member keeps existing
    // JWKS_KEY values working without asking deployments to regenerate them.
    return {
      ...jwks,
      keys: jwks.keys.map(({ key_ops: _keyOps, ...key }: Record<string, unknown>) => key),
    };
  } catch (error) {
    console.error('Failed to parse JWKS:', error);
    throw new Error(`JWKS_KEY parse error: ${(error as Error).message}`, { cause: error });
  }
};

export interface ValidateOIDCJWTOptions {
  /**
   * Accept `client_credentials` tokens, which act as the user that owns their
   * client. Only the public REST API opts in, and only while the grant is
   * switched on: it narrows every such token to its registered scopes.
   */
  allowClientCredentials?: boolean;
  /**
   * Accept tokens limited to API scopes — any token carrying one, and every
   * token of a dynamically registered client. Only a caller that enforces
   * those scopes may opt in; elsewhere such a token would reach the whole
   * account the user consented only a slice of.
   */
  allowScopedTokens?: boolean;
  /** Where the token is used; tokens for a deployment's own resource work only on its paths. */
  pathname?: string;
  /** The entry point the token was presented to, for statistics. */
  verifier?: TokenVerifier;
}

/**
 * Validate OIDC JWT Access Token
 * @param token - JWT access token
 * @returns Parsed token payload and user information
 */
export const validateOIDCJWT = async (token: string, options: ValidateOIDCJWTOptions = {}) => {
  log('Starting OIDC JWT token validation');

  // JWKS / signing key retrieval is an infrastructure concern (misconfigured
  // env, malformed JWKS, key import failure, OIDC service down). Let these errors propagate as
  // plain Error so upstream middleware maps them to 500 and triggers ops
  // alerts — treating them as 401 would incorrectly ask clients to re-auth
  // while the real problem is server-side.
  const publicKeys = await getVerificationKeys(token);

  try {
    const { payload } = await verifyJwt(token, publicKeys);

    log('JWT validation successful, payload: %O', payload);

    if (payload.purpose === 'mcp-device-callback')
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'MCP device callback tickets cannot authenticate a user',
      });

    const clientId = payload.client_id;
    const aud = payload.aud;

    // A client_credentials token has the client, not a person, as its subject;
    // it acts as the owner the provider signed into it.
    const owner = payload[CLIENT_CREDENTIALS_OWNER_CLAIM];
    const clientCredentials = typeof owner === 'string' && owner.length > 0;
    if (!clientCredentials && payload.sub && payload.sub === clientId) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Client tokens without an owner are not accepted',
      });
    }
    if (clientCredentials && !options.allowClientCredentials) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Client credentials tokens are only accepted by the public API',
      });
    }

    if (
      !clientCredentials &&
      !options.allowScopedTokens &&
      oauthTokenApiScopes({
        clientCredentials: false,
        clientId: clientId as string | undefined,
        scope: payload.scope as string | undefined,
      }) !== undefined
    ) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Scoped OAuth tokens are only accepted by the public API',
      });
    }

    const userId = clientCredentials ? (owner as string) : payload.sub;
    const workspaceClaim = payload[CLIENT_CREDENTIALS_WORKSPACE_CLAIM];

    if (!userId) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'JWT token is missing user ID (sub)',
      });
    }

    // Review tokens live on third-party preview pages; they only open the review API.
    if (isAcceptanceReviewIssued(payload)) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Acceptance review tokens are not accepted here',
      });
    }

    if (!isAudienceAllowedOn(payload.aud, options.pathname)) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'This token is issued for another resource',
      });
    }

    if (DEVICE_GATEWAY_ONLY_PURPOSES.has(payload.purpose)) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Device gateway tokens are not accepted here',
      });
    }

    if (String(payload.purpose).startsWith(TICKET_PURPOSE)) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Tickets for the gateway of Agent Runtime are not accepted here',
      });
    }

    // A page gets it for the API service in Go. Here it would be a login that can renew itself.
    if (payload.purpose === TOKEN_TYPES['api-ticket'].purpose) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Tickets for the API service are not accepted here',
      });
    }

    countAcceptedToken(payload, options.verifier);

    return {
      clientId,
      payload,
      tokenData: {
        aud,
        client_id: clientId,
        clientCredentials,
        exp: payload.exp,
        iat: payload.iat,
        jti: payload.jti,
        purpose: payload.purpose as string | undefined,
        scope: payload.scope,
        sub: userId,
        workspaceId:
          clientCredentials && typeof workspaceClaim === 'string' ? workspaceClaim : undefined,
      },
      userId,
    };
  } catch (error) {
    if (error instanceof TRPCError || error instanceof TokenKeysUnavailableError) {
      throw error;
    }

    log('JWT validation failed: %O', error);

    // Preserve the original jose error via `cause` so upstream middleware
    // can still inspect specific codes like `ERR_JWT_EXPIRED`.
    throw new TRPCError({
      cause: error,
      code: 'UNAUTHORIZED',
      message: `JWT token validation failed: ${(error as Error).message}`,
    });
  }
};

export const verifyAcceptanceReviewJWT = async (token: string) => {
  const publicKeys = await getVerificationKeys(token);
  const { payload } = await verifyJwt(token, publicKeys);
  const acceptance = acceptanceReviewFromResource(payload.aud);
  const acceptanceId = acceptance?.acceptanceId;
  const site = siteReviewFromResource(payload.aud);
  const clientId = payload.client_id as string | undefined;
  if (
    !(isAcceptanceReviewClient(clientId) || isAcceptanceExtensionClient(clientId)) ||
    (!acceptanceId && !site) ||
    !payload.sub
  )
    throw new Error('Not an acceptance review token');
  countAcceptedToken(payload, 'acceptance-review');
  return {
    acceptanceId,
    acceptanceOrigin: acceptance?.origin,
    clientId,
    expiresAt: payload.exp,
    site,
    userId: payload.sub,
  };
};

export const verifyAcceptanceExtensionJWT = async (token: string) => {
  const publicKeys = await getVerificationKeys(token);
  const { payload } = await verifyJwt(token, publicKeys);
  if (
    !isAcceptanceExtensionClient(payload.client_id as string | undefined) ||
    payload.aud !== ACCEPTANCE_EXTENSION_RESOURCE ||
    !payload.sub
  )
    throw new Error('Not an acceptance extension token');
  countAcceptedToken(payload, 'acceptance-review');
  return { userId: payload.sub };
};

// The extension trades its own access token for these, so the review API sees
// the same short-lived, single-target token the page client would get.
export const signAcceptanceReviewToken = async ({
  resource,
  userId,
}: {
  resource: string;
  userId: string;
}) => {
  const expiresAt = Math.floor(Date.now() / 1000) + ACCEPTANCE_REVIEW_TOKEN_TTL_SECONDS;
  const token = await issueToken('acceptance-review', {
    claims: { aud: resource },
    expires: new Date(expiresAt * 1000),
    subject: userId,
  });
  return { expiresAt, token };
};
