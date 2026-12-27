/**
 * OIDC business slot.
 *
 * The open-source distribution registers its own first-party clients in
 * `src/libs/oidc-provider/config.ts`. A distribution adds further statically
 * registered clients here; the default registers none.
 */

/**
 * The subset of oidc-provider client metadata a distribution registers.
 * Kept structural so this package does not depend on oidc-provider.
 */
export interface BusinessOidcClientMetadata {
  [key: string]: unknown;
  application_type?: 'native' | 'web';
  client_id: string;
  client_name?: string;
  grant_types?: string[];
  logo_uri?: string;
  post_logout_redirect_uris?: string[];
  redirect_uris?: string[];
  response_types?: string[];
  scope?: string;
  token_endpoint_auth_method?: string;
}

export const BUSINESS_OIDC_CLIENTS: BusinessOidcClientMetadata[] = [];

/**
 * An app whose OIDC authorizations start on sign-in pages of its own instead of `/signin`.
 *
 * A signed-out authorization for one of its clients lands on `signInPath`; a web session
 * created during that authorization finishes it without the confirmation page; the
 * confirmation page offers to switch accounts; and a sign-up continues the authorization
 * instead of going through onboarding. The distribution that lists an app renders its
 * pages through `@/business/client/BusinessAppSignInPage`. The default lists none.
 */
export interface BusinessOidcAppSignIn {
  /** Product name in the titles of the app's pages. */
  appName: string;
  /** The app's OIDC clients. */
  clientIds: readonly string[];
  /**
   * Absolute URL of the app's square icon. Pages and emails of the app's sign-in flow show it
   * in place of the product logo; without it they keep the product logo.
   */
  logoUrl?: string;
  /** Entry page, `/signin/<name>`: the auth routes serve `/signin/:app`. */
  signInPath: string;
  /** Account creation page, `/signup/<name>`, served by `/signup/:app`. */
  signUpPath: string;
}

export const BUSINESS_OIDC_APP_SIGN_INS: BusinessOidcAppSignIn[] = [];
