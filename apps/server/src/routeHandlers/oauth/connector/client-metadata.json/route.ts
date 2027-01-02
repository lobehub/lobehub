import { oidcServiceTarget } from '@/libs/oidc-provider/service';
import { buildConnectorClientMetadata } from '@/server/services/connector/oauth';
import { forwardToOidcService } from '@/server/services/oidc/forward';
import type { RouteRequest } from '@/server/utils/routeRequest';

/**
 * Client ID Metadata Document for custom-connector OAuth. Authorization servers
 * fetch it without a session; APP_URL is read at request time so self-hosted
 * images built once still serve their own origin.
 */
export const GET = async (request: RouteRequest) => {
  const service = oidcServiceTarget();
  if (service) return forwardToOidcService(request, service);

  return Response.json(buildConnectorClientMetadata(), {
    headers: { 'cache-control': 'public, max-age=3600' },
  });
};

export const dynamic = 'force-dynamic';
