import { isDesktopOidcClient, LOBOT_MOBILE_CLIENT_ID } from '@lobechat/const';

/**
 * Built-in apps whose consent page submits itself: each receives its code on a redirect only that
 * app can receive (a native scheme, an app link, or its own server), so the page has nothing to
 * ask the user. Desktop apps are not among them; see `consentViewFor`.
 */
const AUTO_CONSENT_CLIENTS = new Set(['lobehub-mobile', 'lobehub-market', LOBOT_MOBILE_CLIENT_ID]);

export type ConsentView =
  /** Submit the consent without asking. */
  | 'auto'
  /** Ask the user to confirm the desktop app's sign-in. */
  | 'desktop'
  /** The full consent page with the client's details and scopes. */
  | 'full';

/**
 * Which consent page a client gets.
 *
 * A desktop app picks its code up from the shared desktop callback, so the server cannot tell the
 * app that started the authorization apart from anything else that knows its `state`. Its consent
 * is submitted only after the user confirmed the sign-in in this authorization, on the login page
 * or on the desktop confirmation page.
 */
export const consentViewFor = ({
  clientId,
  signInConfirmed,
}: {
  clientId: string;
  signInConfirmed?: boolean;
}): ConsentView => {
  if (isDesktopOidcClient(clientId)) return signInConfirmed ? 'auto' : 'desktop';
  if (AUTO_CONSENT_CLIENTS.has(clientId)) return 'auto';
  return 'full';
};
