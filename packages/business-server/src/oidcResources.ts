/**
 * A protected resource a deployment adds to its OIDC issuer (RFC 8707 resource indicator), such
 * as its own MCP endpoint. Tokens issued for it carry `audience` and are accepted only on
 * requests under one of `paths`; the REST API and tRPC refuse them.
 */
export interface BusinessResourceServer {
  /** Access token lifetime in seconds; the issuer's default when unset. */
  accessTokenTTL?: number;
  /** The `aud` the token carries; usually the resource URL itself. */
  audience: string;
  /**
   * What the consent page says a token for it can do, whichever scopes the client asked for: names
   * with a `consent.scope.*` text. Just `scope` when unset.
   */
  consentScopes?: string[];
  /** Request paths (exact or below) the token is accepted on. */
  paths: string[];
  /**
   * The scope granted with the token; what the client may ask for anyway when unset. The consent
   * page describes it, so it needs a name of its own (`mcp`), or `consentScopes` next to it.
   */
  scope?: string;
}

/**
 * OAuth Client ID Metadata Documents (CIMD): a client identifies itself with the https URL of its
 * metadata. A deployment that turns it on decides which documents may be fetched and which
 * clients they describe may sign in.
 */
export interface BusinessClientIdMetadataDocument {
  /** Whether the fetched client may sign in, e.g. by its name and redirect URIs. */
  allowClient: (client: {
    clientId: string;
    clientName?: string;
    redirectUris: string[];
  }) => boolean;
  /** Whether the issuer may fetch this client id (a URL). */
  allowFetch: (clientId: string) => boolean;
  /**
   * Whether the deployment knows this client, and not only its document: it may ask for the API,
   * and the consent page shows its logo. Any other one may only ask for resources with a scope of
   * their own, such as the MCP endpoint. Nobody is known when unset.
   */
  isKnown?: (clientId: string) => boolean;
}

/**
 * The deployment's extra resources, keyed by resource indicator. The open-source build has none
 * besides its MCP endpoint, which every build has; an entry for another `/mcp` address replaces it.
 */
export const businessResourceServers = (): Record<string, BusinessResourceServer> => ({});

/** CIMD settings, or `undefined` to keep it off, as in the open-source build. */
export const businessClientIdMetadataDocument = (): BusinessClientIdMetadataDocument | undefined =>
  undefined;
