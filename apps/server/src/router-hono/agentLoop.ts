import { timingSafeEqual } from 'node:crypto';

import type { Handler } from 'hono';

import { readLoopDeployment } from '@/server/modules/AgentLoop/configuration';

/** Model requests the deployment pays for, in the vendor's own format. */
export const loopModelGateway: Handler = async (c) => {
  const deployment = readLoopDeployment();
  if (!deployment) return c.notFound();
  // Before the runtime is loaded or anything of the request is read.
  const token = Buffer.from(c.req.header('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + deployment.AGENT_RUNTIME_SERVICE_TOKEN);
  if (token.length !== expected.length || !timingSafeEqual(token, expected))
    return c.json({ code: 'unauthenticated', message: 'Unauthorized' }, 401);

  const { forwardLoopModelRequest } = await import('@/business/server/agent-run/loopModelGateway');
  const answer = await forwardLoopModelRequest(c.req.raw, {
    deploymentId: deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
    protocol: c.req.param('protocol')!,
  });
  if (!answer) return c.notFound();
  if (answer instanceof Response) return answer;

  const [{ create, toJson }, { ModelRouteSchema }] = await Promise.all([
    import('@bufbuild/protobuf'),
    import('@lobechat/proto/loop/input'),
  ]);
  return Response.json(
    {
      ...(answer.inlineImages && { inlineImages: true }),
      route: toJson(ModelRouteSchema, create(ModelRouteSchema, answer.route)),
    },
    { headers: { 'Loop-Gateway': 'route' }, status: 409 },
  );
};
