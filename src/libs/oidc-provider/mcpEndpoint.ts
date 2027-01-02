import urlJoin from 'url-join';

import type { BusinessResourceServer } from '@/business/server/oidcResources';
import { appEnv } from '@/envs/app';

import { buildProtectedResourceMetadata } from './discovery-metadata';
import { oidcIssuerUrl } from './issuer';

/** Where this server answers MCP clients (`packages/openapi/src/mcp`). */
export const MCP_PATH = '/mcp';

export const MCP_PROTECTED_RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`;

/**
 * The scope of a token for the MCP endpoint. `go/pkg/oidc/provider/builtin.go` has the same one.
 * Clients need not ask for it: the audience is what lets a token in.
 */
export const MCP_TOKEN_SCOPE = 'mcp';

/**
 * One address of the MCP endpoint, a protected resource of its own (RFC 9728): a client checks that
 * the metadata names the URL it connected to, and signs in at the issuer the metadata names.
 */
export interface McpEndpoint {
  issuer: string;
  metadataUrl: string;
  /** What clients connect to, and the audience of their tokens. */
  url: string;
}

export const defaultMcpEndpoint = (): McpEndpoint => {
  const { origin } = new URL(appEnv.APP_URL!);
  return {
    issuer: oidcIssuerUrl(),
    metadataUrl: urlJoin(origin, MCP_PROTECTED_RESOURCE_METADATA_PATH),
    url: urlJoin(origin, MCP_PATH),
  };
};

/** The endpoint as a target of access tokens (RFC 8707). */
export const mcpResourceServer = (): Record<string, BusinessResourceServer> => {
  const { url } = defaultMcpEndpoint();
  return { [url]: { audience: url, paths: [MCP_PATH], scope: MCP_TOKEN_SCOPE } };
};

/** RFC 9728 metadata. Without OIDC it names no authorization server: only API keys work. */
export const buildMcpProtectedResourceMetadata = (
  { issuer, url }: McpEndpoint,
  oidcEnabled: boolean,
) => ({
  ...buildProtectedResourceMetadata(new URL(url).origin, oidcEnabled, issuer),
  resource: url,
  resource_documentation: 'https://lobehub.com/docs/usage/integrations/mcp-server',
  resource_name: 'LobeHub MCP',
});

/** The `WWW-Authenticate` challenge a 401 from the endpoint carries (RFC 6750, RFC 9728 §5.1). */
export const mcpBearerChallenge = ({ metadataUrl }: McpEndpoint) =>
  `Bearer realm="LobeHub MCP", resource_metadata="${metadataUrl}"`;
