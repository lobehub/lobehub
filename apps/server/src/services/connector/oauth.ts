import { randomUUID } from 'node:crypto';

import { BRANDING_NAME } from '@lobechat/business-const';
import type {
  AuthorizationServerMetadata,
  FetchLike,
  OAuthClientInformationFull,
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/client';
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  IssuerMismatchError,
  OAuthError,
  OAuthErrorCode,
  refreshAuthorization,
  registerClient,
  RegistrationRejectedError,
  startAuthorization,
} from '@modelcontextprotocol/client';
import debug from 'debug';

import type { OIDCConfig } from '@/database/schemas';
import { mcpSsrfSafeFetch } from '@/libs/mcp/ssrf';
import { isPublicHttpsUrl } from '@/server/utils/publicHttpsUrl';

import { type ConnectorOAuthIdentity, getAppConnectorOAuthIdentity } from './oauthIdentity';

const log = debug('lobe-server:connector:oauth');

/**
 * LobeHub's OAuth Client ID Metadata Document at `APP_URL` (CIMD, SEP-991).
 * Its URL is also the client_id: authorization servers that support CIMD fetch
 * it to learn the client instead of requiring registration.
 */
export const buildConnectorClientMetadata = (): OAuthClientMetadata & { client_id: string } => {
  const { clientMetadataUrl, redirectUri } = getAppConnectorOAuthIdentity();
  return {
    client_id: clientMetadataUrl,
    client_name: BRANDING_NAME,
    client_uri: new URL('/', clientMetadataUrl).toString(),
    grant_types: ['authorization_code', 'refresh_token'],
    logo_uri: new URL('/app-icons/icon-192x192.png', clientMetadataUrl).toString(),
    redirect_uris: [redirectUri],
    response_types: ['code'],
    // A metadata document cannot carry a secret: CIMD clients are public PKCE clients.
    token_endpoint_auth_method: 'none',
  };
};

/**
 * Whether an external authorization server can fetch the metadata document.
 * It must be HTTPS with a path (SEP-991); local and IP-literal hosts mean a
 * private deployment the server cannot reach, where DCR still works.
 */
const isClientMetadataUrlReachable = (url: string) =>
  isPublicHttpsUrl(url) && new URL(url).pathname !== '/';

/**
 * The MCP server URL and every endpoint its metadata advertises (authorization
 * server, registration and token endpoints) are chosen by whoever configured
 * the connector, so all connector OAuth requests go through the SSRF-safe
 * transport. The SDK helpers take it as `fetchFn`.
 */
const connectorFetch: FetchLike = mcpSsrfSafeFetch;

/** RFC 8414 / OIDC discovery for a connector's authorization server. */
export const discoverConnectorAuthorizationServerMetadata = (
  authorizationServerUrl: string,
  signal?: AbortSignal,
): Promise<AuthorizationServerMetadata | undefined> =>
  discoverAuthorizationServerMetadata(authorizationServerUrl, {
    fetchFn: signal ? (url, init) => connectorFetch(url, { ...init, signal }) : connectorFetch,
  });

export interface DiscoveredOAuth {
  authorizationServerUrl: string;
  metadata: AuthorizationServerMetadata;
  /** Resource-required scopes: challenge first, then protected resource metadata. */
  scopes?: string[];
}

/**
 * Discover the OAuth authorization server backing a remote MCP resource.
 *
 * Standard MCP auth path:
 *   1. Probe the MCP URL → expect 401 carrying `WWW-Authenticate` with the
 *      protected-resource-metadata URL (RFC 9728).
 *   2. Fetch the protected resource metadata → pick its authorization server.
 *   3. Fetch the authorization server metadata (RFC 8414) for the endpoints.
 *
 * Falls back to the MCP server origin as the authorization server when the
 * resource does not advertise PRM (some servers co-locate the AS).
 */
export const discoverConnectorOAuth = async (mcpServerUrl: string): Promise<DiscoveredOAuth> => {
  let resourceMetadataUrl: URL | undefined;
  let scopes: string[] | undefined;
  try {
    const res = await connectorFetch(mcpServerUrl, {
      headers: { accept: 'application/json, text/event-stream' },
      method: 'GET',
    });
    // Only the status and `WWW-Authenticate` header matter. Release the body: a server
    // may answer this GET with an SSE stream that never ends.
    await res.body?.cancel().catch(() => {});
    if (res.status === 401) {
      const challenge = extractWWWAuthenticateParams(res);
      resourceMetadataUrl = challenge.resourceMetadataUrl;
      scopes = challenge.scope?.split(' ').filter(Boolean);
    }
  } catch (err) {
    log('probe request failed, falling back to well-known discovery: %O', err);
  }

  let authorizationServerUrl: string | undefined;
  try {
    const prm = await discoverOAuthProtectedResourceMetadata(
      mcpServerUrl,
      { resourceMetadataUrl },
      connectorFetch,
    );
    authorizationServerUrl = prm?.authorization_servers?.[0]?.toString();
    if (!scopes?.length) scopes = prm?.scopes_supported;
  } catch (err) {
    log('protected-resource-metadata discovery failed: %O', err);
  }

  // Fallback: assume the authorization server lives at the MCP server origin.
  if (!authorizationServerUrl) authorizationServerUrl = new URL('/', mcpServerUrl).href;

  let metadata: AuthorizationServerMetadata | undefined;
  try {
    metadata = await discoverConnectorAuthorizationServerMetadata(authorizationServerUrl);
  } catch (error) {
    if (IssuerMismatchError.isInstance(error)) {
      throw new Error(
        'OAuth authorization server issuer does not match its discovery URL. Check the connector authorization server configuration.',
        { cause: error },
      );
    }
    throw error;
  }
  if (!metadata) {
    throw new Error(`Failed to discover OAuth metadata for ${authorizationServerUrl}`);
  }

  return { authorizationServerUrl, metadata, ...(scopes?.length ? { scopes } : {}) };
};

/**
 * Keep configured scopes unchanged. Otherwise select resource scopes before the
 * legacy AS fallback and match the SDK's refresh-token scope augmentation.
 */
export const resolveConnectorOAuthScopes = (params: {
  discovery: DiscoveredOAuth;
  existingScopes?: string[];
  preRegistered?: boolean;
}): string[] | undefined => {
  if (params.existingScopes?.length) return params.existingScopes;
  const { metadata, scopes: resourceScopes } = params.discovery;
  const selected = resourceScopes ?? metadata.scopes_supported;
  const scopes = selected?.length ? [...new Set(selected)] : undefined;
  if (
    scopes?.length &&
    metadata.scopes_supported?.includes('offline_access') &&
    buildConnectorClientMetadata().grant_types?.includes('refresh_token') &&
    !scopes.includes('offline_access')
  ) {
    scopes.push('offline_access');
  }
  if (scopes?.length && !params.preRegistered) {
    for (const identityScope of ['openid', 'profile', 'email']) {
      if (metadata.scopes_supported?.includes(identityScope) && !scopes.includes(identityScope))
        scopes.push(identityScope);
    }
  }
  return scopes;
};

type RegistrationAuthMethod = 'client_secret_basic' | 'client_secret_post' | 'none';

/**
 * Pick the `token_endpoint_auth_method` to request at registration time from
 * what the authorization server advertises. Many MCP servers only accept public
 * PKCE clients (`none`) and reject a confidential registration outright, so we
 * must not hardcode one. Metadata that omits the field keeps the confidential
 * default. Token exchange/refresh later infers the method from whether a
 * client_secret was issued.
 */
export const selectRegistrationAuthMethod = (
  metadata: AuthorizationServerMetadata,
): RegistrationAuthMethod => {
  const supported = metadata.token_endpoint_auth_methods_supported;
  if (!supported || supported.length === 0) return 'client_secret_post';

  const preferred: RegistrationAuthMethod[] = ['client_secret_post', 'client_secret_basic', 'none'];
  return preferred.find((method) => supported.includes(method)) ?? 'none';
};

/**
 * Token endpoint metadata may include methods reserved for pre-registered
 * clients. Only a specific DCR rejection permits a single public PKCE attempt.
 */
const canRetryPublicRegistration = (
  error: unknown,
  metadata: AuthorizationServerMetadata,
): boolean => {
  if (
    !RegistrationRejectedError.isInstance(error) ||
    error.status !== 400 ||
    !metadata.token_endpoint_auth_methods_supported?.includes('none') ||
    !metadata.code_challenge_methods_supported?.includes('S256')
  )
    return false;

  try {
    const rejection: unknown = JSON.parse(error.body);
    return (
      typeof rejection === 'object' &&
      rejection !== null &&
      'error' in rejection &&
      rejection.error === 'invalid_client_metadata' &&
      'error_description' in rejection &&
      typeof rejection.error_description === 'string' &&
      /^token_endpoint_auth_method is (?:not supported|unsupported)\.?$/i.test(
        rejection.error_description.trim(),
      )
    );
  } catch {
    return false;
  }
};

/**
 * RFC 7591 Dynamic Client Registration — used when the user did not provide a
 * client_id. Returns the issued client_id (+ optional client_secret).
 */
export const registerDynamicClient = async (params: {
  authorizationServerUrl: string;
  clientName?: string;
  metadata: AuthorizationServerMetadata;
  redirectUri: string;
  scopes?: string[];
}): Promise<OAuthClientInformationFull> => {
  const register = (method: RegistrationAuthMethod) =>
    registerClient(params.authorizationServerUrl, {
      clientMetadata: {
        client_name: params.clientName ?? BRANDING_NAME,
        grant_types: ['authorization_code', 'refresh_token'],
        redirect_uris: [params.redirectUri],
        response_types: ['code'],
        scope: params.scopes?.join(' '),
        token_endpoint_auth_method: method,
      },
      fetchFn: connectorFetch,
      metadata: params.metadata,
      scope: params.scopes?.join(' '),
    });

  const method = selectRegistrationAuthMethod(params.metadata);
  try {
    return await register(method);
  } catch (error) {
    if (method === 'none' || !canRetryPublicRegistration(error, params.metadata)) throw error;

    log('DCR rejected %s, retrying with none', method);
    const registration = await register('none');
    if (registration.token_endpoint_auth_method !== 'none' || registration.client_secret != null)
      throw new Error('The server did not confirm a public client registration.');

    return registration;
  }
};

/**
 * Whether two authorization server URLs name the same server. Discovery may
 * return the issuer with or without a trailing slash.
 */
export const isSameAuthorizationServer = (a: string, b: string): boolean => {
  const normalize = (url: string) => {
    try {
      return new URL(url).href.replace(/\/+$/, '');
    } catch {
      return url.replace(/\/+$/, '');
    }
  };
  return normalize(a) === normalize(b);
};

/**
 * Thrown when a connector's pre-registered client is about to be used with
 * an authorization server other than the one it was set up with.
 */
export class ConnectorAuthorizationServerChangedError extends Error {
  constructor() {
    super(
      'This connector now uses a different OAuth authorization server than the one its client ID and secret were set up with. Enter the client ID and secret registered with the new server, then authorize again.',
    );
    this.name = 'ConnectorAuthorizationServerChangedError';
  }
}

export interface ConnectorClient {
  clientId: string;
  clientSecret?: string;
  scheme: OIDCConfig['scheme'];
  tokenEndpointAuthMethod?: OIDCConfig['tokenEndpointAuthMethod'];
}

/**
 * Resolve the OAuth client for an authorization run, in the MCP client
 * registration priority: a stored client (user pre-registration or an earlier
 * DCR), then a Client ID Metadata Document when the authorization server
 * supports it, then RFC 7591 dynamic registration.
 *
 * A CIMD client_id comes from the identity of the run, which follows APP_URL
 * when it moves, and drops to DCR if the server stops supporting it.
 * Errors are configuration problems the user must fix on their side.
 */
export const resolveConnectorClient = async (params: {
  authorizationServerUrl: string;
  existing: OIDCConfig;
  identity: Pick<ConnectorOAuthIdentity, 'clientMetadataUrl' | 'redirectUri'>;
  metadata: AuthorizationServerMetadata;
  scopes?: string[];
}): Promise<ConnectorClient> => {
  const { existing, identity, metadata } = params;
  // A stored client belongs to the authorization server it was used with.
  const serverChanged =
    !!existing.issuer && !isSameAuthorizationServer(existing.issuer, params.authorizationServerUrl);
  // A client the user registered stays with that server: its secret is never
  // sent to another one. They enter the new server's client to continue.
  if (
    serverChanged &&
    existing.clientId &&
    existing.clientSecret &&
    existing.scheme === 'pre_registration'
  )
    throw new ConnectorAuthorizationServerChangedError();
  // An automatic client of the previous server is dropped and resolved again below.
  if (
    existing.clientId &&
    existing.scheme !== 'client_id_metadata_document' &&
    !(serverChanged && existing.scheme === 'dcr')
  ) {
    return {
      clientId: existing.clientId,
      clientSecret: existing.clientSecret,
      scheme: existing.scheme,
      tokenEndpointAuthMethod: existing.tokenEndpointAuthMethod,
    };
  }

  const { clientMetadataUrl, redirectUri } = identity;
  const supportsCimd = metadata.client_id_metadata_document_supported === true;
  if (supportsCimd && isClientMetadataUrlReachable(clientMetadataUrl)) {
    return {
      clientId: clientMetadataUrl,
      scheme: 'client_id_metadata_document',
      tokenEndpointAuthMethod: 'none',
    };
  }

  if (!metadata.registration_endpoint) {
    throw new Error(
      supportsCimd
        ? 'This server only accepts Client ID Metadata Documents, which need LobeHub on a public HTTPS APP_URL. Provide the OAuth Client ID you registered with this server.'
        : 'This server supports neither Client ID Metadata Documents nor dynamic registration. Provide the OAuth Client ID you registered with this server.',
    );
  }
  const registration = await registerDynamicClient({ ...params, redirectUri }).catch(
    (error: unknown) => {
      throw new Error(
        `Dynamic client registration failed: ${(error as Error)?.message ?? String(error)}`,
        { cause: error },
      );
    },
  );
  return {
    clientId: registration.client_id,
    clientSecret: registration.client_secret ?? undefined,
    scheme: 'dcr',
    tokenEndpointAuthMethod: registeredAuthMethod(registration, metadata),
  };
};

const TOKEN_ENDPOINT_AUTH_METHODS = new Set<string>([
  'client_secret_basic',
  'client_secret_post',
  'none',
]);

/**
 * The token endpoint auth method a dynamic registration settled on: what the
 * server echoed back (it may override the request), else what was requested.
 */
export const registeredAuthMethod = (
  registration: OAuthClientInformationFull,
  metadata: AuthorizationServerMetadata,
): RegistrationAuthMethod => {
  const echoed = registration.token_endpoint_auth_method;
  return echoed && TOKEN_ENDPOINT_AUTH_METHODS.has(echoed)
    ? (echoed as RegistrationAuthMethod)
    : selectRegistrationAuthMethod(metadata);
};

/** Add `prompt` to the ones the SDK already put on the authorization URL. */
const withPrompt = (authorizationUrl: URL, prompt: string): URL => {
  const url = new URL(authorizationUrl);
  const prompts = url.searchParams.getAll('prompt').join(' ').split(/\s+/).filter(Boolean);
  url.searchParams.set('prompt', [...new Set([...prompts, prompt])].join(' '));
  return url;
};

const PROMPT_PROBE_TIMEOUT_MS = 3000;

/**
 * Whether the authorization server refuses this authorization request outright.
 *
 * `prompt_values_supported` cannot be trusted: better-auth's OAuth provider
 * always advertises `select_account` but answers it with its own error page
 * unless the operator configured an account picker. The user is then stranded
 * there, and the callback never learns about it. Asking once without a session
 * shows the refusal before the user is sent over. An inconclusive probe (time
 * out, bot protection) is not a refusal.
 */
const isAuthorizationRefused = async (authorizationUrl: URL): Promise<boolean> => {
  const url = new URL(authorizationUrl);
  // The real `state` is single-use and must only travel with the user's browser.
  url.searchParams.set('state', randomUUID());
  try {
    const res = await connectorFetch(url, {
      headers: { accept: 'text/html' },
      redirect: 'manual',
      signal: AbortSignal.timeout(PROMPT_PROBE_TIMEOUT_MS),
    });
    await res.body?.cancel().catch(() => {});
    if (res.status === 400) return true;
    const location = res.headers.get('location');
    return !!location && new URL(location, url).searchParams.has('error');
  } catch (error) {
    log('authorization prompt probe failed: %O', error);
    return false;
  }
};

/**
 * Build the authorization-code redirect URL (with PKCE). Returns the URL to
 * open in the popup plus the `codeVerifier` that must be stashed (server-side,
 * single-use) until the callback exchanges the code.
 *
 * `promptCandidates` are optional extra prompts in order of preference: the
 * first one the authorization server does not refuse is used, or none.
 */
export const buildAuthorizationUrl = async (params: {
  authorizationServerUrl: string;
  clientInformation: OAuthClientInformationMixed;
  metadata: AuthorizationServerMetadata;
  promptCandidates?: string[];
  redirectUri: string;
  resource?: string;
  scopes?: string[];
  state: string;
}): Promise<{ authorizationUrl: string; codeVerifier: string }> => {
  const { authorizationUrl, codeVerifier } = await startAuthorization(
    params.authorizationServerUrl,
    {
      clientInformation: params.clientInformation,
      metadata: params.metadata,
      redirectUrl: params.redirectUri,
      resource: params.resource ? new URL(params.resource) : undefined,
      scope: params.scopes?.join(' '),
      state: params.state,
    },
  );
  for (const prompt of params.promptCandidates ?? []) {
    const candidate = withPrompt(authorizationUrl, prompt);
    if (!(await isAuthorizationRefused(candidate)))
      return { authorizationUrl: candidate.toString(), codeVerifier };
    log('authorization server refused prompt=%s', prompt);
  }
  return { authorizationUrl: authorizationUrl.toString(), codeVerifier };
};

type TokenEndpointAuthMethod = NonNullable<OIDCConfig['tokenEndpointAuthMethod']>;

/**
 * Client information for token requests. The stored auth method is passed
 * through so the SDK uses it instead of its own preference (it picks
 * `client_secret_basic` whenever a secret exists), which servers that enforce
 * the registered method reject with `invalid_client`.
 */
export const toClientInformation = (
  oidc: Pick<OIDCConfig, 'clientId' | 'clientSecret' | 'tokenEndpointAuthMethod'>,
): OAuthClientInformationMixed => ({
  client_id: oidc.clientId!,
  client_secret: oidc.clientSecret,
  ...(oidc.tokenEndpointAuthMethod && {
    token_endpoint_auth_method: oidc.tokenEndpointAuthMethod,
  }),
});

const alternateSecretMethod = (
  clientInformation: OAuthClientInformationMixed,
  metadata: AuthorizationServerMetadata,
): TokenEndpointAuthMethod | undefined => {
  if (!clientInformation.client_secret) return;
  if (
    'token_endpoint_auth_method' in clientInformation &&
    clientInformation.token_endpoint_auth_method
  )
    return;
  // Without a recorded method the SDK tried basic when the server supports it,
  // and post otherwise; the other one is the only remaining confidential option.
  const supported = metadata.token_endpoint_auth_methods_supported ?? [];
  const tried =
    supported.length === 0 || supported.includes('client_secret_basic')
      ? 'client_secret_basic'
      : 'client_secret_post';
  const other = tried === 'client_secret_basic' ? 'client_secret_post' : 'client_secret_basic';
  return supported.length === 0 || supported.includes(other) ? other : undefined;
};

/**
 * Run a token request, retrying once with the other confidential auth method
 * when the server rejects the client and no method is on record — the case
 * for pre-registered clients, whose registered method the user never told us.
 * Returns the method that worked so callers can persist it.
 */
const withClientAuthFallback = async (
  clientInformation: OAuthClientInformationMixed,
  metadata: AuthorizationServerMetadata,
  request: (clientInformation: OAuthClientInformationMixed) => Promise<OAuthTokens>,
): Promise<{ authMethod?: TokenEndpointAuthMethod; tokens: OAuthTokens }> => {
  try {
    return { tokens: await request(clientInformation) };
  } catch (error) {
    const other =
      OAuthError.isInstance(error) &&
      error.code === OAuthErrorCode.InvalidClient &&
      alternateSecretMethod(clientInformation, metadata);
    if (!other) throw error;
    log('token endpoint rejected client auth, retrying with %s', other);
    const tokens = await request({ ...clientInformation, token_endpoint_auth_method: other });
    return { authMethod: other, tokens };
  }
};

/** Exchange the authorization code for tokens (callback step). */
export const exchangeConnectorCode = async (params: {
  authorizationCode: string;
  authorizationServerUrl: string;
  clientInformation: OAuthClientInformationMixed;
  codeVerifier: string;
  iss?: string;
  metadata: AuthorizationServerMetadata;
  redirectUri: string;
  resource?: string;
}): Promise<{ authMethod?: TokenEndpointAuthMethod; tokens: OAuthTokens }> =>
  withClientAuthFallback(params.clientInformation, params.metadata, (clientInformation) =>
    exchangeAuthorization(params.authorizationServerUrl, {
      authorizationCode: params.authorizationCode,
      clientInformation,
      codeVerifier: params.codeVerifier,
      fetchFn: connectorFetch,
      iss: params.iss,
      metadata: params.metadata,
      redirectUri: params.redirectUri,
      resource: params.resource ? new URL(params.resource) : undefined,
    }),
  );

/** Refresh an expired access token using the stored refresh token. */
export const refreshConnectorToken = async (params: {
  authorizationServerUrl: string;
  clientInformation: OAuthClientInformationMixed;
  metadata: AuthorizationServerMetadata;
  refreshToken: string;
  resource?: string;
  signal?: AbortSignal;
}): Promise<{ authMethod?: TokenEndpointAuthMethod; tokens: OAuthTokens }> =>
  withClientAuthFallback(params.clientInformation, params.metadata, (clientInformation) =>
    refreshAuthorization(params.authorizationServerUrl, {
      clientInformation,
      fetchFn: params.signal
        ? (url, init) => connectorFetch(url, { ...init, signal: params.signal })
        : connectorFetch,
      metadata: params.metadata,
      refreshToken: params.refreshToken,
      resource: params.resource ? new URL(params.resource) : undefined,
    }),
  );
