import { timingSafeEqual } from 'node:crypto';

import type { Context, Handler } from 'hono';

import { type LoopDeployment, readLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { handleHostRpc } from '@/server/services/agentLoop/host/rpc';

/** Authenticate before loading the runtime or reading any request bytes. */
const authenticated =
  (handle: (c: Context, deployment: LoopDeployment) => Promise<Response> | Response): Handler =>
  async (c) => {
    const deployment = readLoopDeployment();
    if (!deployment) return c.notFound();
    const token = Buffer.from(c.req.header('authorization') ?? '');
    const expected = Buffer.from('Bearer ' + deployment.LOOP_SERVICE_TOKEN);
    if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
      return c.json({ code: 'unauthenticated', message: 'Unauthorized' }, 401);
    }
    return handle(c, deployment);
  };

/** `HostService`, which the engine calls for the tools and the events of its turns. */
export const agentLoop = authenticated((c, deployment) => handleHostRpc(c.req.raw, deployment));

/** Model requests the deployment pays for, in the vendor's own format. */
export const loopModelGateway = authenticated(async (c, deployment) => {
  const { forwardLoopModelRequest } = await import('@/business/server/agent-run/loopModelGateway');
  const answer = await forwardLoopModelRequest(c.req.raw, {
    deploymentId: deployment.LOOP_DEPLOYMENT_ID,
    protocol: c.req.param('protocol')!,
  });
  if (!answer) return c.notFound();
  if (answer instanceof Response) return answer;

  const [{ create, toJson }, { ModelRouteSchema }] = await Promise.all([
    import('@bufbuild/protobuf'),
    import('@/server/modules/AgentLoop/proto/input_pb'),
  ]);
  return Response.json(
    { route: toJson(ModelRouteSchema, create(ModelRouteSchema, answer.route)) },
    { headers: { 'Loop-Gateway': 'route' }, status: 409 },
  );
});
