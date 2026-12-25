import { authEnv } from '@/envs/auth';
import { apiOriginFor } from '@/libs/oidc-provider/businessResources';
import { buildProtectedResourceMetadata } from '@/libs/oidc-provider/discovery-metadata';
import { requestedHost } from '@/libs/oidc-provider/http-adapter';
import { oidcIssuerUrl } from '@/libs/oidc-provider/issuer';
import { oidcServiceTarget } from '@/libs/oidc-provider/service';
import { forwardToOidcService } from '@/server/services/oidc/forward';
import type { RouteRequest } from '@/server/utils/routeRequest';

/**
 * RFC 9728 protected resource metadata of the public REST API at `/api/v1`. The OIDC service
 * answers when this deployment uses one: it knows which issuer clients should sign in at.
 */
export const GET = async (req: RouteRequest) => {
  const service = authEnv.ENABLE_OIDC && oidcServiceTarget();
  if (service) return forwardToOidcService(req, service);

  const origin = apiOriginFor(requestedHost(Object.fromEntries(req.headers)));
  return Response.json(
    buildProtectedResourceMetadata(origin, authEnv.ENABLE_OIDC, oidcIssuerUrl()),
    {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=3600',
        'Vary': 'Host, X-Forwarded-Host',
      },
    },
  );
};
