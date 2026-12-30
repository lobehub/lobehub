import type { Context } from 'hono';

import { redisService } from '@/server/services/redis';

/**
 * Sends the window of a flow started by `connector.startOAuth` on to
 * Composio's sign-in page. The flow id is the unguessable, short-lived secret
 * of that flow; the desktop window opening this has no session of its own, and
 * finishing the flow checks who is signed in.
 */
export const composioOAuthStart = async (c: Context) => {
  const flowId = c.req.query('state');
  const flow = flowId ? await redisService.connectorOAuth.readComposioFlow(flowId) : null;
  if (!flow) return c.text('This authorization has expired. Start it again from LobeHub.', 410);
  return c.redirect(flow.redirectUrl, 302);
};
