import { siteReviewFromResource } from '@lobechat/const';
import type { LobeChatDatabase } from '@lobechat/database';
import debug from 'debug';
import type { Configuration, CookiesSetOptions, KoaContextWithOIDC } from 'oidc-provider';
import Provider, { errors } from 'oidc-provider';

import { businessClientIdMetadataDocument } from '@/business/server/oidcResources';
import { UserModel } from '@/database/models/user';
import { reusableGrantId } from '@/libs/oidc-provider/grantReuse';
import { getJWKS } from '@/libs/oidc-provider/jwt';
import { OIDC_ROUTES } from '@/libs/oidc-provider/routes';
import { normalizeLocale } from '@/locales/resources';
import { findSiteForOrigin } from '@/server/services/projectReview/sites';

import {
  defaultResourceFor,
  expiresWithSession,
  extensionCorsDecision,
  extensionGrantScopes,
  extensionResourceServer,
  interactionPathFor,
  isAcceptanceReviewClient,
  issuesRefreshToken,
  reviewResourceServer,
} from './acceptanceReview';
import { isOIDCUserBanned } from './access-control';
import { profileOf } from './account';
import { DrizzleAdapter } from './adapter';
import { API_AUDIENCE, businessResourceFor } from './businessResources';
import { stampClientLastUsed } from './clientLastUsed';
import { defaultClaims, defaultClients, defaultScopes } from './config';
import { getOIDCCookieKeys } from './cookies';
import { followRequestIssuer } from './grantIssuer';
import { createInteractionPolicy } from './interaction-policy';
import { oidcIssuerUrl } from './issuer';
import { askConsentForOfflineAccess } from './offlineAccess';
import {
  apiResourceScope,
  createExtraTokenClaims,
  createRegistrationFeature,
  getOpenPlatformFlags,
  openPlatformClientMetadata,
  openPlatformScopes,
  stripOpenPlatformMetadata,
} from './openPlatform';
import { defaultAccessTokenTTL } from './userClientTTL';

const logProvider = debug('lobe-oidc:provider');

/** CIMD, configured by the deployment; off in the open-source build. */
type ClientIdMetadataDocumentFeature = NonNullable<
  NonNullable<Configuration['features']>['clientIdMetadataDocument']
>;

const clientIdMetadataDocumentFeature = (): ClientIdMetadataDocumentFeature => {
  const cimd = businessClientIdMetadataDocument();
  if (!cimd) return { enabled: false };
  return {
    ack: 'draft-03',
    allowClient: (ctx, client) => {
      const allowed = cimd.allowClient({
        clientId: client.clientId,
        redirectUris: [...(client.redirectUris ?? [])],
      });
      // The only hook between loading such a client, which happens for every request, and the
      // check of its scopes.
      if (allowed) askConsentForOfflineAccess(ctx, client);
      return allowed;
    },
    allowFetch: (_ctx, clientId) => cimd.allowFetch(clientId),
    enabled: true,
  };
};

export { API_AUDIENCE };

const MINUTE_SECONDS = 60;
const HOUR_SECONDS = 60 * MINUTE_SECONDS;
const DAY_SECONDS = 24 * HOUR_SECONDS;

// Keep all artifact TTLs explicit; oidc-provider validates its default TTL functions at runtime.
export const oidcArtifactTTL = {
  AccessToken: 7 * DAY_SECONDS,
  AuthorizationCode: 10 * MINUTE_SECONDS,
  BackchannelAuthenticationRequest: 10 * MINUTE_SECONDS,
  ClientCredentials: 10 * MINUTE_SECONDS,
  DeviceCode: 10 * MINUTE_SECONDS,
  /**
   * A grant is the standing record of "this account authorised this client". oidc-provider
   * checks `grant.isExpired` on every refresh but never extends `Grant.exp`, so any finite
   * value here caps a signed-in session however active it is: the library's 14-day default
   * logged every client out a fortnight after login while its refresh token still sat unused
   * and unexpired. Inactivity is already expressed by `RefreshToken`, whose TTL restarts on
   * each rotation, so a grant carries no deadline of its own. `ttl` entries do accept
   * `undefined`, but the configuration merge drops undefined values, so "never" has to be
   * spelled as a century.
   */
  Grant: 100 * 365 * DAY_SECONDS,
  IdToken: HOUR_SECONDS,
  Interaction: HOUR_SECONDS,
  RefreshToken: 30 * DAY_SECONDS,
  Session: 30 * DAY_SECONDS,
} satisfies NonNullable<Configuration['ttl']>;

/**
 * Create OIDC Provider instance
 * @param db - Database instance
 * @returns Configured OIDC Provider instance
 */
export const createOIDCProvider = async (db: LobeChatDatabase): Promise<Provider> => {
  // Get JWKS
  const jwks = getJWKS();

  const cookieKeys = getOIDCCookieKeys();
  const longCookie = { path: '/', signed: true };

  /**
   * oidc-provider re-renders a rejected device-code form from an error handler that runs after its
   * session middleware. A browser that arrives with no stored provider session (its cookie expired
   * or was cleared) gets a fresh one, which the middleware leaves unstored while nothing has
   * touched it; the handler then puts the re-rendered form's xsrf secret in it, and the provider's
   * closing `persist()` throws for a session that was never stored, so the page becomes a 500.
   * Store that session and send its cookie as the middleware would have, so the re-rendered form
   * can be submitted.
   */
  const storeUnsavedSession = async (ctx: KoaContextWithOIDC) => {
    const session = ctx.oidc.session;
    if (!session || typeof session.exp === 'number') return;
    await session.save(oidcArtifactTTL.Session);
    // `cookies` takes an expiry; the provider's option type leaves it out because its own
    // configuration may not set one (the session middleware stamps it the same way).
    const options: CookiesSetOptions & { expires: Date } = {
      ...longCookie,
      expires: new Date((session.exp as number) * 1000),
      httpOnly: true,
      sameSite: 'lax',
    };
    ctx.oidc.cookies.set(ctx.oidc.provider.cookieName('session'), session.jti, options);
  };

  const openPlatform = getOpenPlatformFlags();
  const availableScopes = [...defaultScopes, ...openPlatformScopes(openPlatform)];

  const configuration: Configuration = {
    // 11. Database adapter
    adapter: DrizzleAdapter.createAdapterFactory(db),

    // 4. Claims definition
    claims: defaultClaims,

    // Added: client-based CORS control logic
    clientBasedCORS(ctx, origin, client) {
      // The acceptance toolbar runs on whatever origin the delivered product is
      // previewed on; its token is scoped to one acceptance by audience.
      if (isAcceptanceReviewClient(client?.clientId)) return true;

      const extension = extensionCorsDecision(client?.clientId, origin);
      if (extension !== null) return extension;

      // Check if the client allows this origin
      // A common strategy is to allow origins of all registered redirect_uris
      if (!client || !client.redirectUris) {
        logProvider('clientBasedCORS: No client or redirectUris found, denying origin: %s', origin);
        return false; // Deny if no client or redirect URIs
      }

      const allowed = client.redirectUris.some((uri) => {
        try {
          // Compare origins (scheme, hostname, port)
          return new URL(uri).origin === origin;
        } catch {
          // Skip if redirect_uri is not a valid URL (e.g. custom protocol)
          return false;
        }
      });

      logProvider(
        'clientBasedCORS check for origin [%s] and client [%s]: %s',
        origin,
        client.clientId,
        allowed ? 'Allowed' : 'Denied',
      );
      return allowed;
    },

    // 1. Client configuration
    clients: defaultClients,

    // Added: ensure ID Token includes claims for all scopes, not just openid scope
    conformIdTokenClaims: false,

    // Owner stamps on dynamically registered clients (see `openPlatform`)
    extraClientMetadata: openPlatformClientMetadata(),

    // A client_credentials token carries the user/workspace its client acts as
    extraTokenClaims: createExtraTokenClaims(db),

    // 7. Cookie configuration
    cookies: {
      keys: cookieKeys,
      long: longCookie,
      short: { path: '/', signed: true },
    },

    // 5. Features configuration
    features: {
      backchannelLogout: { enabled: true },
      // Off unless the deployment allows specific documents (`@/business/server/oidcResources`).
      clientIdMetadataDocument: clientIdMetadataDocumentFeature(),
      clientCredentials: { enabled: openPlatform.clientCredentials },
      devInteractions: { enabled: false },
      deviceFlow: {
        charset: 'base-20',
        enabled: true,
        mask: '****-****',
        successSource: async (ctx) => {
          ctx.redirect('/oauth/device/success');
        },
        userCodeConfirmSource: async (ctx, form, client, deviceInfo, userCode) => {
          const xsrf = (ctx.oidc.session as any)?.state?.secret;
          const params = new URLSearchParams();
          if (xsrf) params.set('xsrf', xsrf);
          params.set('user_code', userCode);
          params.set('client_name', client.clientName || client.clientId);
          params.set('client_id', client.clientId);
          ctx.redirect(`/oauth/device/confirm?${params.toString()}`);
        },
        userCodeInputSource: async (ctx, form, out, err) => {
          await storeUnsavedSession(ctx);
          const xsrf = (ctx.oidc.session as any)?.state?.secret;
          const params = new URLSearchParams();
          if (xsrf) params.set('xsrf', xsrf);
          if (err) {
            params.set('error', err.message || 'Unknown error');
            if ((err as any).userCode) params.set('user_code', (err as any).userCode);
          }
          ctx.redirect(`/oauth/device?${params.toString()}`);
        },
      },
      introspection: { enabled: true },
      registration: createRegistrationFeature(db, openPlatform),
      resourceIndicators: {
        defaultResource: (ctx, client) => defaultResourceFor(client?.clientId, API_AUDIENCE),
        enabled: true,

        getResourceServerInfo: async (ctx, resourceIndicator) => {
          logProvider('getResourceServerInfo called with indicator: %s', resourceIndicator); // <-- Add this log line
          const extension = extensionResourceServer(ctx.oidc.client?.clientId, resourceIndicator);
          if (extension === 'reject') throw new errors.InvalidTarget();
          if (extension) return extension;
          const review = reviewResourceServer(
            ctx.oidc.client?.clientId,
            resourceIndicator,
            ctx.oidc.params?.resource,
            { grantType: ctx.oidc.params?.grant_type as string | undefined, route: ctx.oidc.route },
          );
          if (review === 'reject') throw new errors.InvalidTarget();
          const site = review ? siteReviewFromResource(resourceIndicator) : undefined;
          if (site && !(await findSiteForOrigin(db, site.siteId, site.origin))) {
            throw new errors.InvalidTarget('site is not registered for this origin');
          }
          if (review) return review;

          const clientScope = apiResourceScope(ctx.oidc.client?.scope, openPlatform);

          // The API by its address, or a deployment's own resource (e.g. its MCP endpoint), for any
          // client that asks for it.
          const business = businessResourceFor(resourceIndicator);
          if (business) {
            const { params, requestParamScopes, route } = ctx.oidc;
            // What an app gets for itself is limited to its scopes everywhere: nobody has consented.
            const isForItself = params?.grant_type === 'client_credentials';
            // An authorization has to ask for something, or the user consents and is refused. A
            // client that names nothing it could get means the resource (RFC 6749, section 3.3).
            const starts = route === 'authorization' || route === 'device_authorization';
            const known = new Set([...availableScopes, ...(business.scope?.split(' ') ?? [])]);
            if (starts && business.scope && ![...requestParamScopes].some((it) => known.has(it)))
              params!.scope = [...requestParamScopes, business.scope].join(' ');
            return {
              accessTokenFormat: 'jwt',
              audience: business.audience,
              scope: isForItself ? clientScope : business.scope || clientScope,
              ...(business.accessTokenTTL && { accessTokenTTL: business.accessTokenTTL }),
            };
          }

          if (resourceIndicator === API_AUDIENCE) {
            logProvider('Indicator matches API_AUDIENCE, returning JWT config.'); // <-- Add this log line
            return {
              accessTokenFormat: 'jwt',
              audience: API_AUDIENCE,
              scope: clientScope,
            };
          }

          logProvider('Indicator does not match API_AUDIENCE, throwing InvalidTarget.'); // <-- Add this log line
          throw new errors.InvalidTarget();
        },
        // When a client uses a refresh token to request a new access token without specifying a resource, the authorization server checks all resources included in the original authorization and uses them for the new access token. This provides a convenient way to maintain authorization consistency without requiring the client to re-specify all resources on each refresh.
        useGrantedResource: () => true,
      },
      revocation: { enabled: true },
      rpInitiatedLogout: { enabled: true },
      userinfo: { enabled: true },
    },
    // 10. Account lookup
    async findAccount(ctx: KoaContextWithOIDC, id: string) {
      logProvider('findAccount called for id: %s', id);

      // Check if there is a pre-stored external account ID
      // @ts-ignore - Custom property
      const externalAccountId = ctx.externalAccountId;
      if (externalAccountId) {
        logProvider('Found externalAccountId in context: %s', externalAccountId);
      }

      // Determine the account ID to look up
      // Priority: 1. externalAccountId 2. ctx.oidc.session?.accountId 3. passed-in id
      const accountIdToFind = externalAccountId || ctx.oidc?.session?.accountId || id;

      const clientId = ctx.oidc?.client?.clientId;

      logProvider('OIDC request client id: %s', clientId);

      logProvider(
        'Attempting to find account with ID: %s (source: %s)',
        accountIdToFind,
        externalAccountId
          ? 'externalAccountId'
          : ctx.oidc?.session?.accountId
            ? 'oidc_session'
            : 'parameter_id',
      );

      // Return undefined if no account ID is available
      if (!accountIdToFind) {
        logProvider('findAccount: No account ID available, returning undefined.');
        return undefined;
      }

      try {
        const user = await UserModel.findById(db, accountIdToFind);
        logProvider(
          'UserModel.findById result for %s: %O',
          accountIdToFind,
          user ? { id: user.id, name: user.username } : null,
        );

        if (!user) {
          logProvider('No user found for accountId: %s', accountIdToFind);
          return undefined;
        }

        if (isOIDCUserBanned(user)) {
          logProvider('Account is banned for accountId: %s', accountIdToFind);
          return undefined;
        }

        return {
          accountId: user.id,
          async claims(use, scope): Promise<{ [key: string]: any; sub: string }> {
            logProvider('claims function called for user %s with scope: %s', user.id, scope);
            const claims: { [key: string]: any; sub: string } = {
              sub: user.id,
            };

            const profile = profileOf(user);
            if (scope.includes('profile')) {
              claims.name = profile.name;
              claims.picture = profile.picture;
            }

            if (scope.includes('email')) {
              claims.email = profile.email;
              claims.email_verified = profile.email_verified;
            }

            logProvider('Returning claims: %O', claims);
            return claims;
          },
        };
      } catch (error) {
        logProvider('Error finding account or generating claims: %O', error);
        console.error('Error finding account:', error);
        return undefined;
      }
    },

    // 9. Interaction policy
    interactions: {
      policy: createInteractionPolicy(),
      url(ctx, interaction) {
        // ---> Add logs <---
        logProvider('interactions.url function called');
        logProvider('Interaction details: %O', interaction);

        // Read the ui_locales parameter from the OIDC request (space-separated language priorities)
        // https://openid.net/specs/openid-connect-core-1_0.html#AuthRequest
        const uiLocalesRaw = (interaction.params?.ui_locales || ctx.oidc?.params?.ui_locales) as
          string | undefined;

        let query = '';
        if (uiLocalesRaw) {
          // Take the first priority language and normalize it to a site-supported tag
          const first = uiLocalesRaw.split(/[\s,]+/).find(Boolean);
          const hl = normalizeLocale(first);
          query = `?hl=${encodeURIComponent(hl)}`;
          logProvider('Detected ui_locales=%s -> using hl=%s', uiLocalesRaw, hl);
        } else {
          logProvider('No ui_locales provided in authorization request');
        }

        const interactionUrl = `${interactionPathFor(ctx.oidc?.client?.clientId, interaction.prompt.name, interaction.uid)}${query}`;
        logProvider('Generated interaction URL: %s', interactionUrl);
        // ---> End of added logs <---
        return interactionUrl;
      },
    },

    expiresWithSession: async (_ctx, source) => expiresWithSession(source),

    issueRefreshToken: async (_ctx, client, source) => issuesRefreshToken(client, source.scopes),

    // 6. Key configuration - using RS256 JWKS
    jwks: jwks as { keys: any[] },

    loadExistingGrant: async (ctx) => {
      const { client, provider, result, session } = ctx.oidc;
      const consentedGrantId = result?.consent?.grantId;
      if (consentedGrantId) return provider.Grant.find(consentedGrantId);

      const grantId = await reusableGrantId({
        accountId: session?.accountId,
        clientId: client!.clientId,
        grantId: session!.grantIdFor(client!.clientId),
      });
      if (grantId) return provider.Grant.find(grantId);

      const scopes = extensionGrantScopes(client?.clientId);
      if (!scopes || !session?.accountId) return undefined;
      const grant = new provider.Grant({
        accountId: session.accountId,
        clientId: client!.clientId,
      });
      grant.addOIDCScope(scopes.oidc);
      grant.addResourceScope(scopes.resource, scopes.resourceScope);
      await grant.save();
      return grant;
    },

    // 2. PKCE configuration
    pkce: {
      required: () => true,
    },

    // 12. Other configuration
    // Errors the provider will not redirect back to the client with (an
    // unregistered redirect_uri, an unknown client, malformed parameters) land
    // on a dedicated page instead of a raw JSON dump. Only the spec-defined
    // `error` and `error_description` travel along; `state` stays behind.
    renderError: async (ctx, out, error) => {
      logProvider('renderError: %O', error);

      const params = new URLSearchParams();
      if (out.error) params.set('error', String(out.error));
      if (out.error_description) params.set('error_description', String(out.error_description));

      ctx.redirect(`/oauth/error?${params.toString()}`);
    },

    // Added: enable refresh token rotation
    rotateRefreshToken: true,

    // Every route is written with the `/oidc` prefix because the provider is
    // mounted under it and the adapter hands it the untouched pathname. A route
    // left at its default (e.g. `/jwks`) is therefore unreachable: the request
    // arrives as `/oidc/jwks` and the provider answers 404.
    routes: { ...OIDC_ROUTES },
    // 3. Scopes definition
    scopes: availableScopes,

    // 8. Token TTL
    ttl: {
      ...oidcArtifactTTL,
      AccessToken: (ctx, token) => defaultAccessTokenTTL(token, oidcArtifactTTL.AccessToken),
    },
  };

  // Create provider instance
  const baseUrl = oidcIssuerUrl();

  const provider = new Provider(baseUrl, configuration);
  provider.proxy = true;
  // A grant from another issuer, such as the separate OIDC service, keeps answering with it.
  followRequestIssuer(provider);

  provider.use(stripOpenPlatformMetadata as Parameters<typeof provider.use>[0]);

  provider.on('server_error', (ctx, err) => {
    logProvider('OIDC Provider Server Error: %O', err); // Use logProvider
    console.error('OIDC Provider Error:', err);
  });

  // JWT access tokens (every token for the API audience) are self-contained and
  // never written through the adapter, so its upsert never sees them.
  provider.on('access_token.issued', (token) => stampClientLastUsed(db, token.clientId));

  provider.on('authorization.success', (ctx) => {
    logProvider('Authorization successful for client: %s', ctx.oidc.client?.clientId); // Use logProvider
  });

  /**
   * A rejected token request is the moment a client loses its session, and until this listener
   * existed it left no trace on the server: oidc-provider answers the client and nothing else,
   * so the platform logs showed a bare `POST /oidc/token 400` with no client, no grant type and
   * no reason. `error_detail` is the field worth having — it separates "grant not found" from
   * "refresh token already used" from "client mismatch", and the spec keeps it out of the
   * response body, so the server is the only place it can be read.
   *
   * Logged at warn, not error: a client presenting a dead token is its own fault, not an
   * incident, and drowning the error feed in it would bury the failures that are ours.
   */
  provider.on('grant.error', (ctx, err) => {
    const error = err as { error?: string; error_description?: string; error_detail?: string };

    console.warn(
      '[OIDC] grant rejected',
      JSON.stringify({
        clientId: ctx.oidc?.client?.clientId,
        error: error.error,
        errorDescription: error.error_description,
        errorDetail: error.error_detail,
        grantType: ctx.oidc?.params?.grant_type,
        status: ctx.status,
      }),
    );
  });

  provider.on('grant.revoked', (ctx, grantId) => {
    console.warn(
      '[OIDC] grant revoked',
      JSON.stringify({
        clientId: ctx.oidc?.client?.clientId,
        grantId,
        grantType: ctx.oidc?.params?.grant_type,
      }),
    );
  });

  return provider;
};

export { type default as OIDCProvider } from 'oidc-provider';
