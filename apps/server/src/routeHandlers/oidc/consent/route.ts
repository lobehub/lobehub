import { getUserAuth } from '@lobechat/utils/server';
import debug from 'debug';

import { authorizeOIDCClientAccess } from '@/business/server/oidcClientAccess';
import { getServerDB } from '@/database/core/db-adaptor';
import { isAcceptanceReviewClient } from '@/libs/oidc-provider/acceptanceReview';
import { restartAuthorizationUrl, resumeLocation } from '@/libs/oidc-provider/restartAuthorization';
import {
  clearCurrentOIDCSession,
  type OIDCSessionCookieContext,
} from '@/libs/oidc-provider/session-cleanup';
import { describeReviewTarget } from '@/server/services/acceptanceReview/reviewTarget';
import { OIDCService } from '@/server/services/oidc';
import {
  InteractionNotFoundError,
  type OidcInteraction,
  type OidcInteractionResult,
} from '@/server/services/oidc/types';
import { appendSetCookie, type RouteRequest } from '@/server/utils/routeRequest';

const log = debug('lobe-oidc:consent');

const reviewTargetOf = async (resource: unknown) => {
  const { userId } = await getUserAuth();
  return describeReviewTarget(await getServerDB(), userId, resource);
};

const accessCodeOf = (formData: FormData) => {
  const value = formData.get('accessCode');
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

const WRONG_ORIGIN = {
  error: 'wrong_origin',
  error_description: 'Open this acceptance from its preview address',
};

/**
 * The provider session still belongs to another account than the one signed in to LobeHub, e.g.
 * after an account switch the sign-in hook missed. Finishing the interaction would issue a grant
 * for the signed-in account while the provider resumes the old one, which it rejects with
 * `accountId mismatch`; submitting a login for the new account instead makes the provider sign
 * the old one out and revoke its grants. Drop only this browser's provider session, keeping every
 * grant, and start the same authorization over so it runs for the signed-in account. On the OIDC
 * service's own domain there is no session to drop, and the one of this domain is not involved.
 */
const restartWithoutStaleSession = async (
  request: RouteRequest,
  details: Pick<OidcInteraction, 'directUrl' | 'params'>,
) => {
  const cookieWrites: Parameters<OIDCSessionCookieContext['setCookie']>[] = [];
  if (!details.directUrl)
    await clearCurrentOIDCSession(await getServerDB(), {
      getCookie: (name) => request.cookies.get(name)?.value ?? null,
      setCookie: (...args) => cookieWrites.push(args),
    }).catch((error) => {
      // Enough when the browser forgets the session.
      if (cookieWrites.length === 0) throw error;
    });
  log('Restarting the authorization without the stale OIDC session');

  const response = new Response(null, {
    headers: { location: restartAuthorizationUrl(details) },
    status: 303,
  });
  for (const cookieWrite of cookieWrites) appendSetCookie(response, ...cookieWrite);
  return response;
};

export async function POST(request: RouteRequest) {
  log('Received POST request for /oidc/consent, URL: %s', request.url);
  try {
    const formData = await request.formData();
    const consent = formData.get('consent') as string;
    const uid = formData.get('uid') as string;

    log('POST /oauth/consent - uid=%s, choice=%s', uid, consent);

    const oidcService = await OIDCService.initialize();

    let details;
    try {
      details = await oidcService.getInteractionDetails(uid);
      log(
        'Interaction details found - prompt=%s, client=%s',
        details.prompt.name,
        details.params.client_id,
      );
    } catch (error) {
      log(
        'Error: Interaction details not found - %s',
        error instanceof Error ? error.message : 'unknown error',
      );
      throw error;
    }

    const { prompt } = details;
    const reviewTarget =
      prompt.name === 'consent' && isAcceptanceReviewClient(details.params.client_id as string)
        ? await reviewTargetOf(details.params.resource)
        : undefined;
    let result: OidcInteractionResult | undefined;
    let approvedBy: string | undefined;
    if (
      reviewTarget?.allowed === false &&
      reviewTarget.kind === 'acceptance' &&
      reviewTarget.reason === 'wrongOrigin'
    ) {
      result = WRONG_ORIGIN;
    } else if (consent === 'accept') {
      log(`User accepted the request, Handling 'login' prompt`);
      const { userId } = await getUserAuth();
      log('Obtained userId: %s', userId);

      if (userId && details.session?.accountId && details.session.accountId !== userId) {
        return await restartWithoutStaleSession(request, details);
      }

      if (details.prompt.name === 'login') {
        result = {
          login: { accountId: userId, remember: true },
        };
      } else {
        log(`Handling 'consent' prompt`);

        if (reviewTarget?.allowed === false) {
          const denied = await oidcService.getInteractionResult(uid, {
            error: 'access_denied',
            error_description: 'No access to this acceptance',
          });
          return new Response(null, {
            headers: { location: resumeLocation(denied, details) },
            status: 303,
          });
        }

        // A gated client: without access, send the user back to the consent page to enter an
        // access code. The interaction stays open, so the client keeps waiting for the result.
        const clientId = details.params.client_id as string;
        const access = await authorizeOIDCClientAccess({
          accessCode: accessCodeOf(formData),
          clientId,
          userId: userId!,
        });
        if (!access.allowed) {
          log('Client access denied - client=%s, reason=%s', clientId, access.reason);
          return new Response(null, {
            headers: {
              location: `/oauth/consent/${encodeURIComponent(uid)}?accessError=${access.reason}`,
            },
            status: 303,
          });
        }

        approvedBy = userId!;
      }
      log('User %s the authorization', consent);
    } else {
      log('User rejected the request');
      result = {
        error: 'access_denied',
        error_description: 'User denied the authorization request',
      };
      log('User %s the authorization', consent);
    }

    log('Interaction Result: %O', result);

    const internalRedirectUrlString = approvedBy
      ? await oidcService.approveConsent(details, approvedBy)
      : await oidcService.getInteractionResult(uid, result!);
    log('OIDC Provider internal redirect URL string: %s', internalRedirectUrlString);

    const location = resumeLocation(internalRedirectUrlString, details);

    log('Redirecting to: %s', location);
    return new Response(null, { headers: { location }, status: 303 });
  } catch (error) {
    // Also when the browser has gone on with an earlier answer meanwhile.
    if (error instanceof InteractionNotFoundError) {
      return Response.json(
        {
          error: 'invalid_request',
          error_description:
            'Authorization session expired or invalid, please restart the authorization flow',
        },
        { status: 400 },
      );
    }
    console.error('Error processing consent:', error);
    return Response.json(
      {
        error: 'server_error',
        error_description: 'Error processing consent',
      },
      { status: 500 },
    );
  }
}
