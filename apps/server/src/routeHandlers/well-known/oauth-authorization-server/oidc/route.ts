import { oidcDiscoveryUrl } from '@/libs/oidc-provider/discovery-metadata';
import { oidcIssuerOrigin } from '@/libs/oidc-provider/issuer';
import { GET as oidcHandler } from '@/server/routeHandlers/oidc/[...oidc]/route';
import { createRouteRequest, type RouteRequest } from '@/server/utils/routeRequest';

/**
 * RFC 8414 authorization server metadata of the issuer `<origin>/oidc`, at its
 * path-inserted well-known URL. It is the provider's own OpenID discovery document
 * (a superset of RFC 8414), served by the provider, so the two can never disagree.
 * With OIDC disabled the provider handler answers 404, and so does this route.
 */
export const GET = async (req: RouteRequest) => {
  const discovery = await oidcHandler(
    createRouteRequest(oidcDiscoveryUrl(oidcIssuerOrigin()), {
      headers: req.headers,
      method: 'GET',
    }),
  );
  if (!discovery.ok) return discovery;

  return Response.json(await discovery.json(), {
    headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' },
  });
};
