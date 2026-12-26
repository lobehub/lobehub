/** An OAuth app either talks to a browser redirect or polls a device code. */
export type OAuthAppType = 'device' | 'web';

export interface OAuthAppItem {
  applicationType?: string | null;
  createdAt: Date;
  description?: string | null;
  enabled?: boolean | null;
  grants?: string[] | null;
  /** Whether a client secret has been issued; the secret itself is never read back. */
  hasSecret?: boolean;
  id: string;
  /** What to set the app up with. A server that does not send it has one issuer for all apps. */
  issuer?: string;
  /** When the owner said that the app has moved to the issuer of new apps. */
  issuerMigratedAt?: Date | null;
  lastUsedAt?: Date | null;
  logoUri?: string | null;
  name: string;
  /** The issuer that the app should move to, while it is set up with an older one. */
  nextIssuer?: string;
  redirectUris?: string[] | null;
  scopes?: string[] | null;
  updatedAt?: Date;
}

export interface CreateOAuthAppParams {
  description?: string;
  /**
   * Whether a web app gets its client secret at creation (returned once as
   * `clientSecret`). Clients that generate it on demand send `false`; older
   * clients omit it and rely on the server default of `true`.
   */
  issueSecret?: boolean;
  logoUri?: string;
  name: string;
  redirectUris?: string[];
  type?: OAuthAppType;
}

export interface UpdateOAuthAppParams {
  description?: string;
  /** `null` removes the logo. */
  logoUri?: string | null;
  name?: string;
  redirectUris?: string[];
}
