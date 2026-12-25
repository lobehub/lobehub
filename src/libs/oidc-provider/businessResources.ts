import {
  type BusinessResourceServer,
  businessResourceServers,
} from '@/business/server/oidcResources';

import { MCP_PATH, mcpResourceServer } from './mcpEndpoint';

const isUnder = (pathname: string, base: string) =>
  pathname === base || pathname.startsWith(`${base}/`);

/** The MCP endpoint and the deployment's own resources, by resource indicator. */
const resourceServers = (): Record<string, BusinessResourceServer> => ({
  ...mcpResourceServer(),
  ...businessResourceServers(),
});

const resourcesOf = (aud: unknown) => {
  const audiences = Array.isArray(aud) ? aud : [aud];
  const resources = Object.values(resourceServers());
  return audiences.map((audience) => resources.find((it) => it.audience === audience));
};

/** The resource registered for this indicator. */
export const businessResourceFor = (indicator: string): BusinessResourceServer | undefined =>
  resourceServers()[indicator];

/**
 * Whether a token with this audience may be used on this request. Tokens for a resource of its own
 * work only on that resource's paths, so one issued to a third-party client for the MCP endpoint
 * never reaches the REST API or tRPC. Every other audience is unaffected.
 */
export const isAudienceAllowedOn = (aud: unknown, pathname: string | undefined) =>
  resourcesOf(aud).every(
    (resource) => !resource || (!!pathname && resource.paths.some((it) => isUnder(pathname, it))),
  );

/** Whether a token was issued for the MCP endpoint, not for the whole API. */
export const isMcpAudience = (aud: unknown) =>
  resourcesOf(aud).some((resource) => !!resource?.paths.includes(MCP_PATH));

/**
 * What the consent page lists: the scopes the client asks for, and what a token for the requested
 * resources can do in any case.
 */
export const consentScopesFor = (scopes: string[], resource: unknown): string[] => {
  const indicators = Array.isArray(resource) ? resource : [resource];
  const implied = indicators.flatMap((indicator) => {
    const it = typeof indicator === 'string' ? businessResourceFor(indicator) : undefined;
    return it ? (it.consentScopes ?? it.scope.split(' ')) : [];
  });
  return [...new Set([...scopes, ...implied])];
};
