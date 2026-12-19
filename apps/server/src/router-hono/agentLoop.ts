import { timingSafeEqual } from 'node:crypto';

import type { Handler } from 'hono';

import { readLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { handleLoopRpc } from '@/server/services/agentLoop/rpc';

/** Authenticate before loading the runtime or reading any request bytes. */
export const agentLoop: Handler = async (c) => {
  const deployment = readLoopDeployment();
  if (!deployment) return c.notFound();
  const token = Buffer.from(c.req.header('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + deployment.LOOP_SERVICE_TOKEN);
  if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
    return c.json({ code: 'unauthenticated', message: 'Unauthorized' }, 401);
  }
  return handleLoopRpc(c.req.raw, deployment);
};
