/** This browser has not started the interaction, or it is over. */
export class InteractionNotFoundError extends Error {
  constructor(options?: ErrorOptions) {
    super('interaction session not found', options);
    this.name = 'InteractionNotFoundError';
  }
}

export interface ConsentClientMetadata {
  clientName?: string;
  developerName?: string;
  isFirstParty: boolean;
  logo?: string;
  policyUri?: string;
}

/** What the sign-in pages need to know about an interaction. */
export interface OidcInteraction {
  /** Set when a device code asked for it, so no authorization request can be started over. */
  deviceCode?: unknown;
  /**
   * Where the endpoints are when the authorization started on the OIDC service's own domain, e.g.
   * `https://oidc.example.com`. The browser goes on there, not on this server's domain.
   */
  directUrl?: string;
  /** Only from the built-in provider, as are the details of the prompt. */
  grantId?: string;
  /** What the user has already answered in this authorization. */
  lastSubmission?: { login?: unknown };
  params: Record<string, unknown>;
  prompt: { details?: Record<string, unknown>; name: string };
  /** The provider's own session in this browser. */
  session?: { accountId?: string };
  uid: string;
}

export type OidcInteractionResult =
  | { error: string; error_description?: string }
  | { login: { accountId?: string; remember?: boolean } };

/** What LobeHub's own pages and API ask the OIDC provider for, wherever it runs. */
export interface OidcBackend {
  /** Grants everything the interaction asks for. Returns where the browser goes on. */
  approveConsent: (details: OidcInteraction, accountId: string) => Promise<string>;
  /** A device code the user has already approved, for `lh login --pair <code>`. */
  createCliPairingCode: (accountId: string) => Promise<{ code: string; expiresIn: number }>;
  findAuthorizationCodeResource: (code: string) => Promise<string | string[] | undefined>;
  getConsentClientMetadata: (clientId: string) => Promise<ConsentClientMetadata>;
  /** Throws `InteractionNotFoundError` for one this browser has not started. */
  getInteractionDetails: (uid: string) => Promise<OidcInteraction>;
  /** Records another answer than an approved consent. Returns where the browser goes on. */
  getInteractionResult: (uid: string, result: OidcInteractionResult) => Promise<string>;
}
