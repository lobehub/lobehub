import { getUserAuth } from '@lobechat/utils/server';
import debug from 'debug';
import { type NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { authorizeOIDCClientAccess } from '@/business/server/oidcClientAccess';
import { getServerDB } from '@/database/core/db-adaptor';
import { isAcceptanceReviewClient } from '@/libs/oidc-provider/acceptanceReview';
import { describeReviewTarget } from '@/server/services/acceptanceReview/reviewTarget';
import { OIDCService } from '@/server/services/oidc';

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

export async function POST(request: NextRequest) {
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
      if (error instanceof Error && error.message.includes('interaction session not found')) {
        return NextResponse.json(
          {
            error: 'invalid_request',
            error_description:
              'Authorization session expired or invalid, please restart the authorization flow',
          },
          { status: 400 },
        );
      }
      throw error;
    }

    const { prompt } = details;
    const reviewTarget =
      prompt.name === 'consent' && isAcceptanceReviewClient(details.params.client_id as string)
        ? await reviewTargetOf(details.params.resource)
        : undefined;
    let result;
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
          const { pathname, search, hash } = new URL(denied);
          return new NextResponse(null, {
            headers: { location: `${pathname}${search}${hash}` },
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
          return new NextResponse(null, {
            headers: {
              location: `/oauth/consent/${encodeURIComponent(uid)}?accessError=${access.reason}`,
            },
            status: 303,
          });
        }

        const grantId = await oidcService.grantConsentPrompt(userId!, details);
        result = { consent: { grantId } };

        log('Consent result prepared with grantId');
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

    const internalRedirectUrlString = await oidcService.getInteractionResult(uid, result);
    log('OIDC Provider internal redirect URL string: %s', internalRedirectUrlString);

    // The gateway rewrites Host on the way to the origin, so the server cannot tell which
    // public origin the browser is on. A relative Location keeps it on the origin that holds
    // the interaction cookies.
    const { pathname, search, hash } = new URL(internalRedirectUrlString);
    const location = `${pathname}${search}${hash}`;

    log('Redirecting to: %s', location);
    return new NextResponse(null, { headers: { location }, status: 303 });
  } catch (error) {
    console.error('Error processing consent:', error);
    return NextResponse.json(
      {
        error: 'server_error',
        error_description: 'Error processing consent',
      },
      { status: 500 },
    );
  }
}
