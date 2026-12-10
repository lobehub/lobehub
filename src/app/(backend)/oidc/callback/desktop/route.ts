import debug from 'debug';
import { type NextRequest } from 'next/server';
import { after, NextResponse } from 'next/server';

import { withNoStore } from '@/app/(backend)/middleware/cacheControl';
import { OAuthHandoffModel } from '@/database/models/oauthHandoff';
import { serverDB } from '@/database/server';

const log = debug('lobe-oidc:callback:desktop');

const errorPathname = '/oauth/callback/error';

/**
 * OAuth 2.0 / OIDC authorization error codes the provider can send back to the redirect URI.
 * Anything else collapses to `server_error`, so the handoff record and the error page never
 * carry an arbitrary value from the query string.
 * @see https://www.rfc-editor.org/rfc/rfc6749#section-4.1.2.1
 * @see https://openid.net/specs/openid-connect-core-1_0.html#AuthError
 */
const OAUTH_ERRORS = new Set([
  'access_denied',
  'account_selection_required',
  'consent_required',
  'interaction_required',
  'invalid_request',
  'invalid_scope',
  'login_required',
  'server_error',
  'temporarily_unavailable',
  'unauthorized_client',
  'unsupported_response_type',
]);

const redirectTo = (pathname: string, params?: Record<string, string>) => {
  const location = params ? `${pathname}?${new URLSearchParams(params)}` : pathname;
  log('Redirect target: %s', location);
  return new NextResponse(null, { headers: { location }, status: 307 });
};

const oidcDesktopCallback = async (req: NextRequest) => {
  try {
    const searchParams = req.nextUrl.searchParams;
    const code = searchParams.get('code');
    const state = searchParams.get('state'); // This `state` is the handoff ID
    const rawError = searchParams.get('error');

    // The client is 'desktop' because this redirect_uri is for the desktop client.
    const client = 'desktop';
    const authHandoffModel = new OAuthHandoffModel(serverDB);

    if (rawError) {
      const error = OAUTH_ERRORS.has(rawError) ? rawError : 'server_error';
      log('Authorization failed with %s. state(handoffId): %s', error, state);

      // Hand the failure to the polling client so it stops waiting instead of timing out,
      // e.g. when the user clicks Cancel on the consent page (`access_denied`).
      if (state) {
        await authHandoffModel.create({ client, id: state, payload: { error, state } });
      }

      return redirectTo(errorPathname, { reason: error });
    }

    if (!code || !state) {
      log('Missing code or state in form data');

      return redirectTo(errorPathname, { reason: 'invalid_request' });
    }

    log('Received OIDC callback. state(handoffId): %s', state);

    await authHandoffModel.create({ client, id: state, payload: { code, state } });
    log('Handoff record created successfully for id: %s', state);

    // cleanup expired
    after(async () => {
      const cleanedCount = await authHandoffModel.cleanupExpired();

      log('Cleaned up %d expired handoff records', cleanedCount);
    });

    return redirectTo('/oauth/callback/success');
  } catch (error) {
    log('Error in OIDC callback: %O', error);

    return redirectTo(errorPathname, {
      reason: 'internal_error',
      ...(error instanceof Error && { errorMessage: error.message }),
    });
  }
};

// One-time `code`/`state` handoff for desktop sign-in: never cache it.
export const GET = async (req: NextRequest) => withNoStore(await oidcDesktopCallback(req));
