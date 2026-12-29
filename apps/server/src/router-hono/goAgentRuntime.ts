import { timingSafeEqual } from 'node:crypto';

import type { HttpRoute } from '@lobechat/proto/server';
import type { Handler } from 'hono';

import {
  type GoAgentRuntimeDeployment,
  readGoAgentRuntimeDeployment,
} from '@/server/modules/GoAgentRuntime/configuration';

const NOT_FOUND = { status: 404 };

/** The caller is known. The protocol names the vendor's format of the request. */
const forward = async (
  deployment: GoAgentRuntimeDeployment,
  request: Request,
  protocol: string,
) => {
  const { forwardAgentRuntimeModelRequest } =
    await import('@/business/server/agent-run/agentRuntimeModelGateway');
  const answer = await forwardAgentRuntimeModelRequest(request, {
    deploymentId: deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
    protocol,
  });
  if (!answer) return new Response(null, NOT_FOUND);
  if (answer instanceof Response) return answer;

  const [{ create, toJson }, { ModelRouteSchema }] = await Promise.all([
    import('@bufbuild/protobuf'),
    import('@lobechat/proto/agent-runtime/input'),
  ]);
  return Response.json(
    {
      ...(answer.inlineImages && { inlineImages: true }),
      route: toJson(ModelRouteSchema, create(ModelRouteSchema, answer.route)),
    },
    { headers: { 'Agent-Runtime-Gateway': 'route' }, status: 409 },
  );
};

/**
 * Model requests the deployment pays for, in the vendor's own format, on the port of the
 * application. A worker with a certificate sends them to the port for internal calls, where
 * `internalModelGateway` answers. Without a token this address does not exist.
 */
export const agentRuntimeModelGateway: Handler = async (c) => {
  const deployment = readGoAgentRuntimeDeployment();
  const token = deployment?.AGENT_RUNTIME_SERVICE_TOKEN;
  if (!deployment || !token) return c.notFound();
  // Before the runtime is loaded or anything of the request is read.
  const presented = Buffer.from(c.req.header('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + token);
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected))
    return c.json({ code: 'unauthenticated', message: 'Unauthorized' }, 401);
  return forward(deployment, c.req.raw, c.req.param('protocol')!);
};

/** The same on the ports for internal calls. The access table has decided who may ask. */
export const internalModelGateway: HttpRoute = {
  handle: async (request, { protocol }) => {
    const deployment = readGoAgentRuntimeDeployment();
    if (!deployment) return new Response(null, NOT_FOUND);
    return forward(deployment, request, protocol);
  },
  method: 'POST /internal/llm/{protocol}',
};
