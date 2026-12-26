import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

/**
 * The positive, relative subset of the time spans jose's `setExpirationTime` accepts.
 * jose throws "Invalid time period format" on anything else (a bare `15` has no unit),
 * which would otherwise only surface when the first internal JWT is signed, failing
 * every async task. Signs and `ago` are left out because they produce an expired token.
 * @see https://github.com/panva/jose/blob/main/src/lib/jwt_claims_set.ts
 */
const INTERNAL_JWT_EXPIRATION_PATTERN =
  /^\d+(?:\.\d+)? ?(?:seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)$/i;

/** Sent in a header, which holds nothing but visible ASCII. */
const serviceCredential = z
  .string()
  .trim()
  .min(32)
  .regex(/^[!-~]+$/, 'needs visible ASCII characters only');

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace NodeJS {
    interface ProcessEnv {
      /** Comma-separated origins merged into Better Auth's resolved trusted origins. */
      AUTH_ADDITIONAL_TRUSTED_ORIGINS?: string;
      AUTH_ALLOWED_EMAILS?: string;
      AUTH_APPLE_APP_BUNDLE_IDENTIFIER?: string;
      AUTH_APPLE_CLIENT_ID?: string;
      AUTH_APPLE_CLIENT_SECRET?: string;
      AUTH_AUTH0_ID?: string;
      AUTH_AUTH0_ISSUER?: string;
      AUTH_AUTH0_SECRET?: string;

      AUTH_AUTHELIA_ID?: string;
      AUTH_AUTHELIA_ISSUER?: string;

      AUTH_AUTHELIA_SECRET?: string;
      AUTH_AUTHENTIK_ID?: string;
      AUTH_AUTHENTIK_ISSUER?: string;

      AUTH_AUTHENTIK_SECRET?: string;
      AUTH_CASDOOR_ID?: string;

      AUTH_CASDOOR_ISSUER?: string;
      AUTH_CASDOOR_SECRET?: string;
      AUTH_CLOUDFLARE_ZERO_TRUST_ID?: string;
      AUTH_CLOUDFLARE_ZERO_TRUST_ISSUER?: string;
      AUTH_CLOUDFLARE_ZERO_TRUST_SECRET?: string;
      AUTH_COGNITO_DOMAIN?: string;

      AUTH_COGNITO_ID?: string;
      AUTH_COGNITO_ISSUER?: string;
      AUTH_COGNITO_REGION?: string;
      AUTH_COGNITO_SECRET?: string;

      AUTH_COGNITO_USERPOOL_ID?: string;
      // ===== Better Auth ===== //
      /** Namespace every Better Auth cookie. Defaults to `better-auth`. */
      AUTH_COOKIE_PREFIX?: string;
      AUTH_DISABLE_EMAIL_PASSWORD?: string;

      AUTH_EMAIL_VERIFICATION?: string;
      AUTH_ENABLE_MAGIC_LINK?: string;
      AUTH_FEISHU_APP_ID?: string;

      AUTH_FEISHU_APP_SECRET?: string;
      AUTH_GENERIC_OIDC_ID?: string;
      AUTH_GENERIC_OIDC_ISSUER?: string;

      AUTH_GENERIC_OIDC_SECRET?: string;
      AUTH_GITHUB_ID?: string;
      AUTH_GITHUB_SECRET?: string;

      // ===== Auth Provider Credentials ===== //
      AUTH_GOOGLE_ID?: string;
      AUTH_GOOGLE_SECRET?: string;
      AUTH_KEYCLOAK_ID?: string;

      AUTH_KEYCLOAK_ISSUER?: string;
      AUTH_KEYCLOAK_SECRET?: string;

      AUTH_LOGTO_ID?: string;
      AUTH_LOGTO_ISSUER?: string;
      AUTH_LOGTO_SECRET?: string;

      AUTH_MICROSOFT_AUTHORITY_URL?: string;
      AUTH_MICROSOFT_ID?: string;
      AUTH_MICROSOFT_SECRET?: string;

      AUTH_MICROSOFT_TENANT_ID?: string;
      AUTH_OKTA_ID?: string;
      AUTH_OKTA_ISSUER?: string;

      AUTH_OKTA_SECRET?: string;
      AUTH_SECRET?: string;
      AUTH_SSO_PROVIDERS?: string;
      AUTH_TRUSTED_ORIGINS?: string;
      /**
       * Comma-separated SSO providers (subset of AUTH_SSO_PROVIDERS) whose sign-ins may be linked
       * to an existing account with the same email even when the provider does not report the
       * email as verified. Empty by default.
       */
      AUTH_TRUSTED_SSO_PROVIDERS?: string;

      AUTH_WECHAT_ID?: string;
      AUTH_WECHAT_SECRET?: string;

      AUTH_ZITADEL_ID?: string;
      AUTH_ZITADEL_ISSUER?: string;
      AUTH_ZITADEL_SECRET?: string;

      /**
       * Where LobeHub presents itself to the services that users connect, in place of
       * `<APP_URL>/oauth/connector`. `<address>/client-metadata.json` serves its Client ID Metadata
       * Document, and `<address>/callback` passes the browser on to `/oauth/connector/callback` of
       * LobeHub with the query unchanged. Connectors keep the address that they were authorized
       * with: when this one goes away or changes, those that use it have to be authorized again.
       */
      CONNECTOR_OAUTH_URL?: string;

      /**
       * Internal JWT expiration time for lambda → async calls.
       * Format: number followed by unit (s=seconds, m=minutes, h=hours)
       * Examples: '10s', '1m', '1h'
       * Should be as short as possible for security, but long enough to account for network latency and server processing time.
       * @default '30s'
       */
      INTERNAL_JWT_EXPIRATION?: string;

      // ===== JWKS Key ===== //
      /**
       * Generic JWKS key for signing/verifying JWTs.
       * Used for internal service authentication and other cryptographic operations.
       * Must be a JWKS JSON string containing an RS256 RSA key pair.
       * Can be generated using `node scripts/generate-oidc-jwk.mjs`.
       * Not read when `OIDC_SERVICE_URL` is set: the service has the key, and tells the public part.
       */
      JWKS_KEY?: string;

      OIDC_DYNAMIC_REGISTRATION_REQUIRE_APPROVAL?: string;
      OIDC_ENABLE_API_SCOPES?: string;
      OIDC_ENABLE_CLIENT_CREDENTIALS?: string;
      OIDC_ENABLE_DYNAMIC_REGISTRATION?: string;
      /**
       * Public address of the OIDC service, the same value as there. LobeHub's own clients read it
       * from the global config and then use its endpoints (`<address>/token`) instead of the ones
       * below `/oidc` of this server. Has no effect without `OIDC_SERVICE_URL`.
       */
      OIDC_PUBLIC_URL?: string;
      /** The credential named `lobehub` in the service's `OIDC_SERVICE_TOKENS`. */
      OIDC_SERVICE_TOKEN?: string;
      /**
       * Internal address of the OIDC service written in Go (see `go/README.md`). When set, it
       * answers every `/oidc` protocol request, keeps the state, signs the internal tokens and
       * provides the public keys that this server checks tokens with; without it, this server and
       * the provider built into it do. Both use the same tables, so a deployment can switch either
       * way.
       */
      OIDC_SERVICE_URL?: string;
      /**
       * Internal address of the service for internal tokens only, `OIDC_SERVICE_URL` by default.
       * With this one alone, the service signs them and tells their keys, while signing in stays
       * with the provider built into this server and `JWKS_KEY`.
       */
      OIDC_TOKEN_SERVICE_URL?: string;
    }
  }
}

export const getAuthConfig = () => {
  return createEnv({
    clientPrefix: 'NEXT_PUBLIC_',
    client: {},
    server: {
      AUTH_COOKIE_PREFIX: z.string().optional(),
      AUTH_SECRET: z.string().optional(),
      AUTH_SSO_PROVIDERS: z.string().optional().default(''),
      AUTH_ADDITIONAL_TRUSTED_ORIGINS: z.string().optional(),
      AUTH_TRUSTED_ORIGINS: z.string().optional(),
      AUTH_TRUSTED_SSO_PROVIDERS: z.string().optional(),
      AUTH_EMAIL_VERIFICATION: z.boolean().optional().default(false),
      AUTH_ENABLE_MAGIC_LINK: z.boolean().optional().default(false),
      AUTH_ALLOWED_EMAILS: z.string().optional(),
      AUTH_DISABLE_EMAIL_PASSWORD: z.boolean().optional().default(false),

      AUTH_GOOGLE_ID: z.string().optional(),
      AUTH_GOOGLE_SECRET: z.string().optional(),

      AUTH_APPLE_CLIENT_ID: z.string().optional(),
      AUTH_APPLE_CLIENT_SECRET: z.string().optional(),
      AUTH_APPLE_APP_BUNDLE_IDENTIFIER: z.string().optional(),

      AUTH_GITHUB_ID: z.string().optional(),
      AUTH_GITHUB_SECRET: z.string().optional(),

      AUTH_COGNITO_ID: z.string().optional(),
      AUTH_COGNITO_SECRET: z.string().optional(),
      AUTH_COGNITO_ISSUER: z.string().optional(),
      AUTH_COGNITO_DOMAIN: z.string().optional(),
      AUTH_COGNITO_REGION: z.string().optional(),
      AUTH_COGNITO_USERPOOL_ID: z.string().optional(),

      AUTH_MICROSOFT_AUTHORITY_URL: z.string().optional(),
      AUTH_MICROSOFT_ID: z.string().optional(),
      AUTH_MICROSOFT_SECRET: z.string().optional(),
      AUTH_MICROSOFT_TENANT_ID: z.string().optional(),

      AUTH_AUTH0_ID: z.string().optional(),
      AUTH_AUTH0_SECRET: z.string().optional(),
      AUTH_AUTH0_ISSUER: z.string().optional(),

      AUTH_AUTHELIA_ID: z.string().optional(),
      AUTH_AUTHELIA_SECRET: z.string().optional(),
      AUTH_AUTHELIA_ISSUER: z.string().optional(),

      AUTH_AUTHENTIK_ID: z.string().optional(),
      AUTH_AUTHENTIK_SECRET: z.string().optional(),
      AUTH_AUTHENTIK_ISSUER: z.string().optional(),

      AUTH_CASDOOR_ID: z.string().optional(),
      AUTH_CASDOOR_SECRET: z.string().optional(),
      AUTH_CASDOOR_ISSUER: z.string().optional(),

      AUTH_CLOUDFLARE_ZERO_TRUST_ID: z.string().optional(),
      AUTH_CLOUDFLARE_ZERO_TRUST_SECRET: z.string().optional(),
      AUTH_CLOUDFLARE_ZERO_TRUST_ISSUER: z.string().optional(),

      AUTH_FEISHU_APP_ID: z.string().optional(),
      AUTH_FEISHU_APP_SECRET: z.string().optional(),

      AUTH_GENERIC_OIDC_ID: z.string().optional(),
      AUTH_GENERIC_OIDC_SECRET: z.string().optional(),
      AUTH_GENERIC_OIDC_ISSUER: z.string().optional(),

      AUTH_KEYCLOAK_ID: z.string().optional(),
      AUTH_KEYCLOAK_SECRET: z.string().optional(),
      AUTH_KEYCLOAK_ISSUER: z.string().optional(),

      AUTH_LOGTO_ID: z.string().optional(),
      AUTH_LOGTO_SECRET: z.string().optional(),
      AUTH_LOGTO_ISSUER: z.string().optional(),

      AUTH_OKTA_ID: z.string().optional(),
      AUTH_OKTA_SECRET: z.string().optional(),
      AUTH_OKTA_ISSUER: z.string().optional(),

      AUTH_WECHAT_ID: z.string().optional(),
      AUTH_WECHAT_SECRET: z.string().optional(),

      AUTH_ZITADEL_ID: z.string().optional(),
      AUTH_ZITADEL_SECRET: z.string().optional(),
      AUTH_ZITADEL_ISSUER: z.string().optional(),

      LOGTO_WEBHOOK_SIGNING_KEY: z.string().optional(),

      // Casdoor
      CASDOOR_WEBHOOK_SECRET: z.string().optional(),

      // Generic JWKS key for signing/verifying JWTs
      JWKS_KEY: z.string().optional(),
      ENABLE_OIDC: z.boolean(),
      OIDC_SERVICE_URL: z.string().url().optional(),
      OIDC_SERVICE_TOKEN: serviceCredential.optional(),
      OIDC_TOKEN_SERVICE_URL: z.string().url().optional(),
      OIDC_PUBLIC_URL: z.string().url().optional(),
      CONNECTOR_OAUTH_URL: z.url({ protocol: /^https$/ }).optional(),

      // OAuth open platform — every switch is off unless set to `1`
      // Advertise API key scopes (`agent:read`, …) as OAuth scopes and narrow tokens to them
      OIDC_ENABLE_API_SCOPES: z.boolean(),
      // RFC 7591 dynamic client registration, gated by an owner-issued initial access token
      OIDC_ENABLE_DYNAMIC_REGISTRATION: z.boolean(),
      // Dynamically registered clients start disabled until their owner enables them
      OIDC_DYNAMIC_REGISTRATION_REQUIRE_APPROVAL: z.boolean(),
      // client_credentials grant for confidential clients (needs OIDC_ENABLE_API_SCOPES)
      OIDC_ENABLE_CLIENT_CREDENTIALS: z.boolean(),

      // Internal JWT expiration time (e.g., '10s', '1m', '1h')
      INTERNAL_JWT_EXPIRATION: z
        .string()
        .regex(
          INTERNAL_JWT_EXPIRATION_PATTERN,
          'INTERNAL_JWT_EXPIRATION needs a positive duration with a unit, e.g. "15s" or "1m"',
        )
        .default('30s'),
    },

    runtimeEnv: {
      AUTH_ADDITIONAL_TRUSTED_ORIGINS: process.env.AUTH_ADDITIONAL_TRUSTED_ORIGINS,
      AUTH_COOKIE_PREFIX: process.env.AUTH_COOKIE_PREFIX,
      AUTH_EMAIL_VERIFICATION: process.env.AUTH_EMAIL_VERIFICATION === '1',
      AUTH_ENABLE_MAGIC_LINK: process.env.AUTH_ENABLE_MAGIC_LINK === '1',
      AUTH_SECRET: process.env.AUTH_SECRET,
      AUTH_SSO_PROVIDERS: process.env.AUTH_SSO_PROVIDERS,
      AUTH_TRUSTED_ORIGINS: process.env.AUTH_TRUSTED_ORIGINS,
      AUTH_TRUSTED_SSO_PROVIDERS: process.env.AUTH_TRUSTED_SSO_PROVIDERS,
      AUTH_ALLOWED_EMAILS: process.env.AUTH_ALLOWED_EMAILS,
      AUTH_DISABLE_EMAIL_PASSWORD: process.env.AUTH_DISABLE_EMAIL_PASSWORD === '1',

      // Cognito provider specific env vars
      AUTH_COGNITO_DOMAIN: process.env.AUTH_COGNITO_DOMAIN,
      AUTH_COGNITO_REGION: process.env.AUTH_COGNITO_REGION,
      AUTH_COGNITO_USERPOOL_ID: process.env.AUTH_COGNITO_USERPOOL_ID,

      // Auth Provider Credentials
      AUTH_GOOGLE_ID: process.env.AUTH_GOOGLE_ID,
      AUTH_GOOGLE_SECRET: process.env.AUTH_GOOGLE_SECRET,

      AUTH_APPLE_CLIENT_ID: process.env.AUTH_APPLE_CLIENT_ID,
      AUTH_APPLE_CLIENT_SECRET: process.env.AUTH_APPLE_CLIENT_SECRET,
      AUTH_APPLE_APP_BUNDLE_IDENTIFIER: process.env.AUTH_APPLE_APP_BUNDLE_IDENTIFIER,

      AUTH_GITHUB_ID: process.env.AUTH_GITHUB_ID,
      AUTH_GITHUB_SECRET: process.env.AUTH_GITHUB_SECRET,

      AUTH_MICROSOFT_AUTHORITY_URL: process.env.AUTH_MICROSOFT_AUTHORITY_URL,
      AUTH_MICROSOFT_ID: process.env.AUTH_MICROSOFT_ID,
      AUTH_MICROSOFT_SECRET: process.env.AUTH_MICROSOFT_SECRET,
      AUTH_MICROSOFT_TENANT_ID: process.env.AUTH_MICROSOFT_TENANT_ID,

      AUTH_COGNITO_ID: process.env.AUTH_COGNITO_ID,
      AUTH_COGNITO_SECRET: process.env.AUTH_COGNITO_SECRET,
      AUTH_COGNITO_ISSUER: process.env.AUTH_COGNITO_ISSUER,

      AUTH_AUTH0_ID: process.env.AUTH_AUTH0_ID,
      AUTH_AUTH0_SECRET: process.env.AUTH_AUTH0_SECRET,
      AUTH_AUTH0_ISSUER: process.env.AUTH_AUTH0_ISSUER,

      AUTH_AUTHELIA_ID: process.env.AUTH_AUTHELIA_ID,
      AUTH_AUTHELIA_SECRET: process.env.AUTH_AUTHELIA_SECRET,
      AUTH_AUTHELIA_ISSUER: process.env.AUTH_AUTHELIA_ISSUER,

      AUTH_AUTHENTIK_ID: process.env.AUTH_AUTHENTIK_ID,
      AUTH_AUTHENTIK_SECRET: process.env.AUTH_AUTHENTIK_SECRET,
      AUTH_AUTHENTIK_ISSUER: process.env.AUTH_AUTHENTIK_ISSUER,

      AUTH_CASDOOR_ID: process.env.AUTH_CASDOOR_ID,
      AUTH_CASDOOR_SECRET: process.env.AUTH_CASDOOR_SECRET,
      AUTH_CASDOOR_ISSUER: process.env.AUTH_CASDOOR_ISSUER,

      AUTH_CLOUDFLARE_ZERO_TRUST_ID: process.env.AUTH_CLOUDFLARE_ZERO_TRUST_ID,
      AUTH_CLOUDFLARE_ZERO_TRUST_SECRET: process.env.AUTH_CLOUDFLARE_ZERO_TRUST_SECRET,
      AUTH_CLOUDFLARE_ZERO_TRUST_ISSUER: process.env.AUTH_CLOUDFLARE_ZERO_TRUST_ISSUER,

      AUTH_FEISHU_APP_ID: process.env.AUTH_FEISHU_APP_ID,
      AUTH_FEISHU_APP_SECRET: process.env.AUTH_FEISHU_APP_SECRET,

      AUTH_GENERIC_OIDC_ID: process.env.AUTH_GENERIC_OIDC_ID,
      AUTH_GENERIC_OIDC_SECRET: process.env.AUTH_GENERIC_OIDC_SECRET,
      AUTH_GENERIC_OIDC_ISSUER: process.env.AUTH_GENERIC_OIDC_ISSUER,

      AUTH_KEYCLOAK_ID: process.env.AUTH_KEYCLOAK_ID,
      AUTH_KEYCLOAK_SECRET: process.env.AUTH_KEYCLOAK_SECRET,
      AUTH_KEYCLOAK_ISSUER: process.env.AUTH_KEYCLOAK_ISSUER,

      AUTH_LOGTO_ID: process.env.AUTH_LOGTO_ID,
      AUTH_LOGTO_SECRET: process.env.AUTH_LOGTO_SECRET,
      AUTH_LOGTO_ISSUER: process.env.AUTH_LOGTO_ISSUER,

      AUTH_OKTA_ID: process.env.AUTH_OKTA_ID,
      AUTH_OKTA_SECRET: process.env.AUTH_OKTA_SECRET,
      AUTH_OKTA_ISSUER: process.env.AUTH_OKTA_ISSUER,

      AUTH_WECHAT_ID: process.env.AUTH_WECHAT_ID,
      AUTH_WECHAT_SECRET: process.env.AUTH_WECHAT_SECRET,

      AUTH_ZITADEL_ID: process.env.AUTH_ZITADEL_ID,
      AUTH_ZITADEL_SECRET: process.env.AUTH_ZITADEL_SECRET,
      AUTH_ZITADEL_ISSUER: process.env.AUTH_ZITADEL_ISSUER,

      // LOGTO
      LOGTO_WEBHOOK_SIGNING_KEY: process.env.LOGTO_WEBHOOK_SIGNING_KEY,

      // Casdoor
      CASDOOR_WEBHOOK_SECRET: process.env.CASDOOR_WEBHOOK_SECRET,

      JWKS_KEY: process.env.JWKS_KEY,
      ENABLE_OIDC: !!(process.env.JWKS_KEY || process.env.OIDC_SERVICE_URL),
      OIDC_SERVICE_URL: process.env.OIDC_SERVICE_URL || undefined,
      OIDC_SERVICE_TOKEN: process.env.OIDC_SERVICE_TOKEN || undefined,
      OIDC_TOKEN_SERVICE_URL: process.env.OIDC_TOKEN_SERVICE_URL || undefined,
      OIDC_PUBLIC_URL: process.env.OIDC_PUBLIC_URL || undefined,
      CONNECTOR_OAUTH_URL: process.env.CONNECTOR_OAUTH_URL || undefined,

      OIDC_ENABLE_API_SCOPES: process.env.OIDC_ENABLE_API_SCOPES === '1',
      OIDC_ENABLE_DYNAMIC_REGISTRATION: process.env.OIDC_ENABLE_DYNAMIC_REGISTRATION === '1',
      OIDC_DYNAMIC_REGISTRATION_REQUIRE_APPROVAL:
        process.env.OIDC_DYNAMIC_REGISTRATION_REQUIRE_APPROVAL === '1',
      OIDC_ENABLE_CLIENT_CREDENTIALS: process.env.OIDC_ENABLE_CLIENT_CREDENTIALS === '1',

      // Internal JWT expiration time
      INTERNAL_JWT_EXPIRATION: process.env.INTERNAL_JWT_EXPIRATION,
    },
  });
};

export const authEnv = getAuthConfig();

// Auth headers and constants
export const LOBE_CHAT_AUTH_HEADER = 'X-lobe-chat-auth';
export const LOBE_CHAT_OIDC_AUTH_HEADER = 'Oidc-Auth';
