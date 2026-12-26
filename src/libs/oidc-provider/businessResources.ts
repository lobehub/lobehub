import { isOAuthApiScope } from '@lobechat/const';
import urlJoin from 'url-join';

import {
  type BusinessResourceServer,
  businessResourceServers,
} from '@/business/server/oidcResources';

import { API_V1_PATH } from './discovery-metadata';
import { oidcIssuerOrigin } from './issuer';
import { MCP_PATH, mcpResourceServer } from './mcpEndpoint';
import { getOpenPlatformFlags, oauthTokenApiScopes, OIDC_SCOPES } from './openPlatform';
import { isUrlClient } from './urlClients';

export const API_AUDIENCE = 'urn:lobehub:chat';

/** The scope in a grant that allows all of LobeHub's API. */
export const WHOLE_API_SCOPE = 'read';

/** What the consent page calls that. */
const WHOLE_API_CONSENT_SCOPE = 'api';

const isUnder = (pathname: string, base: string) =>
  pathname === base || pathname.startsWith(`${base}/`);

/** The REST API under the address that its metadata names (RFC 9728). */
const apiResourceServer = (): Record<string, BusinessResourceServer> => {
  const url = urlJoin(oidcIssuerOrigin(), API_V1_PATH);
  return { [url]: { audience: url, paths: [API_V1_PATH] } };
};

const isMcpAddress = (indicator: string) =>
  URL.canParse(indicator) && new URL(indicator).pathname === MCP_PATH;

/**
 * The REST API, the MCP endpoint and the deployment's own resources, by resource indicator. Clients
 * know the MCP endpoint by one address, so one that a deployment names takes the place of the usual
 * one. `go/oidc/provider/builtin.go` has the same rule.
 */
const resourceServers = (): Record<string, BusinessResourceServer> => {
  const own = businessResourceServers();
  return {
    ...apiResourceServer(),
    ...(!Object.keys(own).some(isMcpAddress) && mcpResourceServer()),
    ...own,
  };
};

const audiencesOf = (aud: unknown) => {
  const resources = Object.values(resourceServers());
  return (Array.isArray(aud) ? aud : [aud]).map((audience) => ({
    audience,
    resource: resources.find((it) => it.audience === audience),
  }));
};

/** The resource registered for this indicator. */
export const businessResourceFor = (indicator: string): BusinessResourceServer | undefined =>
  resourceServers()[indicator];

/** Whether a token for it opens all of it, whichever scopes the client asks for. */
export const isOpened = (indicator: string) => !!businessResourceFor(indicator)?.scope;

/** Whether tokens for it are for the API, limited to its scopes in them, if there are any. */
export const isApi = (indicator: string) =>
  indicator === API_AUDIENCE || (!!businessResourceFor(indicator) && !isOpened(indicator));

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
export const isAudienceAllowedOn = (aud: unknown, pathname: string | undefined) =>
  audiencesOf(aud).every(({ audience, resource }) => {
    if (!resource) return !/^https?:/i.test(String(audience));
    return !!pathname && resource.paths.some((path) => isUnder(pathname, path));
  });

/** Whether a token was issued for the MCP endpoint, not for the whole API. */
export const isMcpAudience = (aud: unknown) =>
  audiencesOf(aud).some(({ resource }) => !!resource?.paths.includes(MCP_PATH));

export interface ConsentRequest {
  clientId?: string;
  /** The scopes the user has not allowed yet, by resource indicator. */
  missing?: Record<string, string[]>;
  /** The `resource` parameter. */
  resource: unknown;
  scopes: string[];
}

const scopesOf = ({ consentScopes, scope }: BusinessResourceServer): string[] =>
  consentScopes ?? scope?.split(' ') ?? [];

/**
 * What the consent page lists: the scopes the client asks for, and what a token for the requested
 * resources can do in any case. A scope of a resource that the request is not for says nothing,
 * unless every request can have it.
 *
 * All of the API is named for a client that is identified by a URL, which nobody has registered. For
 * any other one it is only named where the user could take the request for one about the MCP endpoint
 * alone: when it is for both, or for the API after a consent to the endpoint.
 */
export const consentScopesFor = ({
  clientId,
  missing = {},
  resource,
  scopes,
}: ConsentRequest): string[] => {
  const indicators = [resource].flat().filter((it): it is string => typeof it === 'string');
  const implied = indicators.flatMap((indicator) => {
    const it = businessResourceFor(indicator);
    return it ? scopesOf(it) : [];
  });

  const besidesMcp =
    indicators.some(isOpened) || indicators.some((it) => missing[it]?.includes(WHOLE_API_SCOPE));
  const isUnlimited = !oauthTokenApiScopes({
    clientCredentials: false,
    clientId,
    scope: getOpenPlatformFlags().apiScopes ? scopes.join(' ') : undefined,
  });
  if (indicators.some(isApi) && (besidesMcp || isUrlClient(clientId)) && isUnlimited)
    implied.push(WHOLE_API_CONSENT_SCOPE);

  const isGeneral = (it: string) => OIDC_SCOPES.has(it) || isOAuthApiScope(it);
  const elsewhere = new Set(
    Object.values(resourceServers()).flatMap((it) => (it.scope ? scopesOf(it) : [])),
  );
  return [...new Set([...scopes.filter((it) => isGeneral(it) || !elsewhere.has(it)), ...implied])];
};
