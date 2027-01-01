import { getUserAuth } from '@lobechat/utils/server';
import debug from 'debug';

import { getOIDCClientAccess } from '@/business/server/oidcClientAccess';
import { getServerDB } from '@/database/core/db-adaptor';
import { authEnv } from '@/envs/auth';
import { isAcceptanceReviewClient } from '@/libs/oidc-provider/acceptanceReview';
import { consentScopesFor } from '@/libs/oidc-provider/businessResources';
import { canRestartAuthorization } from '@/libs/oidc-provider/restartAuthorization';
import { withNoStore } from '@/server/routeHandlers/middleware/cacheControl';
import { describeReviewTarget } from '@/server/services/acceptanceReview/reviewTarget';
import { OIDCService } from '@/server/services/oidc';
import { InteractionNotFoundError } from '@/server/services/oidc/types';
import type { RouteRequest } from '@/server/utils/routeRequest';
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

async function interaction(request: RouteRequest, props: { params: Promise<{ uid: string }> }) {
  if (!authEnv.ENABLE_OIDC) {
    log('OIDC is not enabled');
    return new Response(null, { status: 404 });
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
      return Response.json(
        {
          error: 'unsupported_interaction',
          promptName: details.prompt.name,
        } satisfies OidcInteractionErrorResponse,
        { status: 409 },
      );
    }

    const clientId = (details.params.client_id as string) || 'unknown';
    const scopes = consentScopesFor({
      clientId,
      missing: details.prompt.details?.missingResourceScopes as Record<string, string[]>,
      resource: details.params.resource,
      scopes: (details.params.scope as string)?.split(' ') || [],
    });

    const clientMetadata = await oidcService.getConsentClientMetadata(clientId);
    const acceptanceReview =
      details.prompt.name === 'consent' && isAcceptanceReviewClient(clientId)
        ? await acceptanceReviewOf(details.params.resource)
        : undefined;
    const clientAccess =
      details.prompt.name === 'consent' ? await clientAccessOf(clientId) : undefined;
    const signInConfirmed =
      details.prompt.name === 'consent' && Boolean(details.lastSubmission?.login);

    return Response.json({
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
    } satisfies OidcInteractionDetailsResponse);
  } catch (error) {
    // An expired or foreign link (e.g. a crawler replaying an old consent URL): the consent page
    // shows its "session expired" state for a 400.
    if (error instanceof InteractionNotFoundError) {
      log('Interaction %s can no longer be resumed', uid);
      return Response.json({ error: 'session_invalid' } satisfies OidcInteractionErrorResponse, {
        status: 400,
      });
    }

    log('Error handling OIDC interaction: %O', error);
    return Response.json({ error: 'server_error' } satisfies OidcInteractionErrorResponse, {
      status: 500,
    });
  }
}

// Interaction details are bound to one OIDC session: never cache them.
export async function GET(request: RouteRequest, props: { params: Promise<{ uid: string }> }) {
  return withNoStore(await interaction(request, props));
}
