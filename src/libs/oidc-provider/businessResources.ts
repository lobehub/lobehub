import {
  type BusinessResourceServer,
  businessResourceServers,
} from '@/business/server/oidcResources';

/** The `aud` of a token for LobeHub's own API. */
export const API_AUDIENCE = 'urn:lobehub:chat';

const isUnder = (pathname: string, base: string) =>
  pathname === base || pathname.startsWith(`${base}/`);

/** The deployment's resource registered for this indicator. */
export const businessResourceFor = (indicator: string): BusinessResourceServer | undefined =>
  businessResourceServers()[indicator];

/** The `aud` of every token issued for one of the deployment's own resources. */
export const businessAudiences = (): string[] =>
  Object.values(businessResourceServers()).map(({ audience }) => audience);

/**
 * Whether a token with this audience may be used on this request. Tokens for the deployment's own
 * resources work only on that resource's paths, so one issued to a third-party client for, e.g.,
 * the MCP endpoint never reaches the REST API or tRPC. Every other audience is unaffected.
 */
export const isAudienceAllowedOn = (aud: unknown, pathname: string | undefined) => {
  const audiences = Array.isArray(aud) ? aud : [aud];
  const resources = Object.values(businessResourceServers());
  return audiences.every((audience) => {
    const resource = resources.find((it) => it.audience === audience);
    if (!resource) return true;
    return !!pathname && resource.paths.some((path) => isUnder(pathname, path));
  });
};
