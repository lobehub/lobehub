import { businessMcpEndpoint } from '@/business/server/mcp';
import { authEnv } from '@/envs/auth';
import {
  buildMcpProtectedResourceMetadata,
  defaultMcpEndpoint,
} from '@/libs/oidc-provider/mcpEndpoint';

/** RFC 9728 protected resource metadata of the MCP endpoint at `/mcp`. */
export const GET = (request: Request) =>
  Response.json(
    buildMcpProtectedResourceMetadata(
      businessMcpEndpoint(request) ?? defaultMcpEndpoint(),
      authEnv.ENABLE_OIDC,
    ),
    { headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' } },
  );
