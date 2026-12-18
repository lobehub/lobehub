import { getUserAuth } from '@lobechat/utils/server';
import debug from 'debug';
import { type NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { withNoStore } from '@/app/(backend)/middleware/cacheControl';
import { getOIDCClientAccess } from '@/business/server/oidcClientAccess';
import { getServerDB } from '@/database/core/db-adaptor';
import { authEnv } from '@/envs/auth';
import { isAcceptanceReviewClient } from '@/libs/oidc-provider/acceptanceReview';
import { isInteractionSessionGone } from '@/libs/oidc-provider/interactionSession';
import { canRestartAuthorization } from '@/libs/oidc-provider/restartAuthorization';
import { describeReviewTarget } from '@/server/services/acceptanceReview/reviewTarget';
import { OIDCService } from '@/server/services/oidc';
import type { OidcInteractionDetailsResponse, OidcInteractionErrorResponse } from '@/types/oidc';

const log = debug('lobe-oidc:interaction');

// Site and acceptance details are only revealed once the signed-in reviewer may review them.
const acceptanceReviewOf = async (
  resource: unknown,
): Promise<OidcInteractionDetailsResponse['acceptanceReview']> => {
  const { userId } = await getUserAuth();
  return describeReviewTarget(await getServerDB(), userId, resource);
};

const clientAccessOf = async (
  clientId: string,
): Promise<OidcInteractionDetailsResponse['clientAccess']> => {
  const { userId } = await getUserAuth();
  if (!userId) return undefined;
  return getOIDCClientAccess({ clientId, userId });
};

async function interaction(request: NextRequest, props: { params: Promise<{ uid: string }> }) {
  if (!authEnv.ENABLE_OIDC) {
    log('OIDC is not enabled');
    return new NextResponse(null, { status: 404 });
  }

  const { uid } = await props.params;
  log('Received GET request for /oidc/interaction/%s, URL: %s', uid, request.url);

  try {
    const oidcService = await OIDCService.initialize();
    const details = await oidcService.getInteractionDetails(uid);

    log(
      'Interaction details found - prompt=%s, client=%s',
      details.prompt.name,
      details.params.client_id,
    );

    if (details.prompt.name !== 'consent' && details.prompt.name !== 'login') {
      return NextResponse.json<OidcInteractionErrorResponse>(
        { error: 'unsupported_interaction', promptName: details.prompt.name },
        { status: 409 },
      );
    }

    const clientId = (details.params.client_id as string) || 'unknown';
    const scopes = (details.params.scope as string)?.split(' ') || [];

    const clientMetadata = await oidcService.getConsentClientMetadata(clientId);
    const acceptanceReview =
      details.prompt.name === 'consent' && isAcceptanceReviewClient(clientId)
        ? await acceptanceReviewOf(details.params.resource)
        : undefined;
    const clientAccess =
      details.prompt.name === 'consent' ? await clientAccessOf(clientId) : undefined;
    const signInConfirmed =
      details.prompt.name === 'consent' && Boolean(details.lastSubmission?.login);

    return NextResponse.json<OidcInteractionDetailsResponse>({
      acceptanceReview,
      canSwitchAccount: canRestartAuthorization(details),
      clientAccess,
      clientId,
      clientMetadata,
      prompt: details.prompt.name,
      redirectUri: details.params.redirect_uri as string,
      scopes,
      signInConfirmed,
      uid,
    });
  } catch (error) {
    // An expired or foreign link (e.g. a crawler replaying an old consent URL): the consent page
    // shows its "session expired" state for a 400.
    if (isInteractionSessionGone(error)) {
      log('Interaction %s can no longer be resumed', uid);
      return NextResponse.json<OidcInteractionErrorResponse>(
        { error: 'session_invalid' },
        { status: 400 },
      );
    }

    log('Error handling OIDC interaction: %O', error);
    return NextResponse.json<OidcInteractionErrorResponse>(
      { error: 'server_error' },
      { status: 500 },
    );
  }
}

// Interaction details are bound to one OIDC session: never cache them.
export async function GET(request: NextRequest, props: { params: Promise<{ uid: string }> }) {
  return withNoStore(await interaction(request, props));
}
