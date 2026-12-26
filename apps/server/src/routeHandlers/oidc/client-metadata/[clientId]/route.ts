import { getUserAuth } from '@lobechat/utils/server';
import debug from 'debug';

import { authEnv } from '@/envs/auth';
import { withNoStore } from '@/server/routeHandlers/middleware/cacheControl';
import { OIDCService } from '@/server/services/oidc';
import type { RouteRequest } from '@/server/utils/routeRequest';
import type { OidcClientMetadata } from '@/types/oidc';

const log = debug('lobe-oidc:client-metadata');

async function clientMetadata(
  _request: RouteRequest,
  props: { params: Promise<{ clientId: string }> },
) {
  if (!authEnv.ENABLE_OIDC) {
    log('OIDC is not enabled');
    return new Response(null, { status: 404 });
  }

  const { userId } = await getUserAuth();
  if (!userId) {
    log('Unauthenticated request rejected');
    return new Response(null, { status: 401 });
  }

  const { clientId } = await props.params;

  try {
    const oidcService = await OIDCService.initialize();
    const clientMetadata = await oidcService.getConsentClientMetadata(clientId);

    return Response.json(clientMetadata satisfies OidcClientMetadata);
  } catch (error) {
    log('Error resolving client metadata for %s: %O', clientId, error);
    return new Response(null, { status: 500 });
  }
}

// Authenticated per-user consent data: never cache it.
export async function GET(request: RouteRequest, props: { params: Promise<{ clientId: string }> }) {
  return withNoStore(await clientMetadata(request, props));
}
