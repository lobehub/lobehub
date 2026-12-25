import urlJoin from 'url-join';

import {
  type BusinessResourceServer,
  businessResourceServers,
} from '@/business/server/oidcResources';

import { API_V1_PATH } from './discovery-metadata';
import { oidcIssuerOrigin } from './issuer';

const isUnder = (pathname: string, base: string) =>
  pathname === base || pathname.startsWith(`${base}/`);

/** The REST API under the address that its metadata names (RFC 9728). */
const apiResourceServer = (): Record<string, BusinessResourceServer> => {
  const url = urlJoin(oidcIssuerOrigin(), API_V1_PATH);
  return { [url]: { audience: url, paths: [API_V1_PATH] } };
};

/** The REST API and the deployment's own resources, by resource indicator. */
const resourceServers = (): Record<string, BusinessResourceServer> => ({
  ...apiResourceServer(),
  ...businessResourceServers(),
});

/** The resource registered for this indicator. */
export const businessResourceFor = (indicator: string): BusinessResourceServer | undefined =>
  resourceServers()[indicator];

/**
 * The origin under which the client that asked this host knows the REST API. A client only trusts
 * metadata of the address it has used. Hosts that are not registered get the deployment's own.
 */
export const apiOriginFor = (host: string): string => {
  const known = Object.keys(resourceServers())
    .filter((it) => URL.canParse(it))
    .map((it) => new URL(it))
    .find((it) => it.host === host && it.pathname === API_V1_PATH);
  return known?.origin ?? oidcIssuerOrigin();
};

/**
 * Whether a token with this audience may be used on this request. Tokens for a resource of its own
 * work only on that resource's paths, so one issued to a third-party client for, e.g., the MCP
 * endpoint never reaches the REST API or tRPC. The address of a resource that is not registered (any
 * more) opens nothing. Every other audience is a URN and is unaffected.
 */
export const isAudienceAllowedOn = (aud: unknown, pathname: string | undefined) => {
  const audiences = Array.isArray(aud) ? aud : [aud];
  const resources = Object.values(resourceServers());
  return audiences.every((audience) => {
    const resource = resources.find((it) => it.audience === audience);
    if (!resource) return !/^https?:/i.test(String(audience));
    return !!pathname && resource.paths.some((path) => isUnder(pathname, path));
  });
};
