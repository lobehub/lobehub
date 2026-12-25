import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';

import { businessMcpEndpoint, businessMcpExtension } from '@/business/server/mcp';
import { getServerDB } from '@/database/core/db-adaptor';
import { defaultMcpEndpoint, MCP_PATH, mcpBearerChallenge } from '@/libs/oidc-provider/mcpEndpoint';

import {
  ApiException,
  errorInitFromException,
  getRequestId,
  renderApiError,
} from '../common/errors';
import { userAuthMiddleware } from '../middleware/auth';
import { WWW_AUTHENTICATE_HEADER } from '../middleware/auth-challenge';
import { noStoreMiddleware } from '../middleware/no-store';
import { RATE_LIMIT_HEADERS, rateLimit } from '../middleware/rate-limit';
import { REQUEST_ID_HEADER, requestIdMiddleware } from '../middleware/request-id';
import { OPENAPI_WORKSPACE_HEADER, workspaceAuthMiddleware } from '../middleware/workspace';
import { resolveMcpReach } from './access';
import { mcpContextFromHono } from './context';
import { serveMcp } from './server';

/**
 * `/mcp` — LobeHub as an MCP server over Streamable HTTP, for Claude Code, Codex, Cursor and other
 * MCP clients.
 *
 * Callers authenticate as in the REST API: an API key or an OIDC token as a Bearer token, and
 * `X-Workspace-Id` for a workspace. The endpoint is also an OAuth resource of its own, so a client
 * can sign its user in; such a token works here only. It is stateless: every POST is answered by a
 * server built for this caller, so GET and DELETE answer 405.
 */
const app = new Hono<{ Variables: Record<string, any> }>().basePath(MCP_PATH);

app.use('*', requestIdMiddleware);
app.use('*', noStoreMiddleware);
app.use(
  '*',
  cors({
    allowHeaders: [
      'Authorization',
      'Content-Type',
      'Mcp-Method',
      'Mcp-Name',
      'Mcp-Protocol-Version',
      'Mcp-Session-Id',
      OPENAPI_WORKSPACE_HEADER,
    ],
    exposeHeaders: [
      REQUEST_ID_HEADER,
      WWW_AUTHENTICATE_HEADER,
      'Mcp-Session-Id',
      ...Object.values(RATE_LIMIT_HEADERS),
    ],
  }),
);
app.use('*', userAuthMiddleware);
app.use('*', workspaceAuthMiddleware);
app.use('*', rateLimit());

app.onError((error, c) => {
  if (!(error instanceof HTTPException)) {
    console.error(`MCP request failed [${getRequestId(c)}]:`, error);
    return renderApiError(c, { message: 'Internal Server Error', status: 500 });
  }
  if (error.status === 401)
    c.header(
      WWW_AUTHENTICATE_HEADER,
      mcpBearerChallenge(businessMcpEndpoint(c.req.raw) ?? defaultMcpEndpoint()),
    );
  return renderApiError(c, errorInitFromException(error));
});

app.all('/', async (c) => {
  if (!c.get('userId')) throw new HTTPException(401, { message: 'Authentication required' });

  const { scopes, ...access } = resolveMcpReach(c);
  const extension = businessMcpExtension(c, access);
  if (scopes === false && !extension)
    throw new ApiException(403, 'forbidden', 'An agent inbox key has nothing to use here');

  const context =
    scopes === false
      ? undefined
      : { ...mcpContextFromHono(c, await getServerDB()), apiKeyScopes: scopes };
  const response = await serveMcp(c.req.raw, { context, extension });
  if (response.status === 405) response.headers.set('Allow', 'POST');
  return response;
});

export { app as mcpApp };
