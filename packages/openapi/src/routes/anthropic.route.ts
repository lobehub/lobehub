import { parseOpenAIModelId } from '@lobechat/model-runtime/providers/openai/modelId';
import {
  formatServerDefaultHeterogeneousModel,
  isServerDefaultHeterogeneousModel,
} from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';
import type { Context, MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

import type { HeteroOperationJwtClaims } from '@/libs/trpc/utils/internalJwt';

import { ModelGatewayController } from '../controllers/model-gateway.controller';
import { requireAuth } from '../middleware/auth';
import { requireHeteroModelInvocation } from '../middleware/hetero-operation-auth';
import {
  describeRelayFailure,
  encodeAnthropicStream,
  invokeServerDefaultModel,
  normalizeAnthropicRequest,
  SERVER_DEFAULT_MODEL_ALIAS,
} from '../services/heterogeneous-direct.service';
import { requireGatewayInvoke, requireGatewayList } from './model-gateway.middleware';
import {
  anthropicMessageDoc,
  anthropicModelDoc,
  anthropicModelListDoc,
} from './model-gateway.openapi';

/**
 * Anthropic-compatible base URL: `/api/v1/anthropic`. `/v1/messages` serves
 * two callers: a LobeHub API key or OAuth token reaches the caller's own
 * enabled chat models (`<provider>/<model>`); anything else is the
 * heterogeneous-agent relay's operation token.
 */
const app = new Hono();

/** The relay for server-default heterogeneous agents (Claude Code / Kimi Code runs). */
const relayMessages = async (c: Context) => {
  const request = await c.req.json().catch(() => null);
  if (!isRecord(request)) throw new HTTPException(400, { message: 'Invalid JSON request' });
  const context = c as Context;
  const claims = context.get('heteroOperationClaims') as HeteroOperationJwtClaims;
  if (!claims.provider_id || !claims.model) {
    throw new HTTPException(403, { message: 'Operation token has no server model selection' });
  }
  if (!isServerDefaultHeterogeneousModel(request.model, claims.model)) {
    throw new HTTPException(400, { message: 'model must match the server operation selection' });
  }
  if (request.stream !== true) {
    throw new HTTPException(400, { message: 'server-default Anthropic requests must stream' });
  }
  const workspaceId = context.get('workspaceId');
  const agentType = context.get('heteroAgentType');
  const requestModel = formatServerDefaultHeterogeneousModel(claims.model);
  const unwrapSystemReminders =
    agentType === 'claude-code' && parseOpenAIModelId(claims.model) !== undefined;

  // Anything the model runtime throws has to be turned into an Anthropic error
  // envelope here. Letting it escape hands the client a bodyless 500 — see
  // `describeRelayFailure` for what that cost.
  let body: ReadableStream<Uint8Array> | null;
  try {
    const { response } = await invokeServerDefaultModel({
      agentType,
      model: claims.model,
      operationId: claims.operation_id,
      payload: normalizeAnthropicRequest(request, SERVER_DEFAULT_MODEL_ALIAS, {
        unwrapSystemReminders,
      }),
      signal: c.req.raw.signal,
      userId: String(context.get('userId')),
      workspaceId: typeof workspaceId === 'string' ? workspaceId : undefined,
    });
    body = response.body;
  } catch (error) {
    const { message, retryable, status } = describeRelayFailure(error);
    return c.json({ error: { message, type: 'api_error' }, type: 'error' }, status, {
      'x-should-retry': String(retryable),
    });
  }
  if (!body) {
    return c.json(
      { error: { message: 'Upstream returned no stream', type: 'api_error' }, type: 'error' },
      500,
    );
  }
  return new Response(encodeAnthropicStream(body, requestModel), {
    headers: { 'Cache-Control': 'no-cache', 'Content-Type': 'text/event-stream' },
  });
};

/** Run a middleware chain and its handler inside one route, as Hono would. */
const runChain = async (
  c: Context,
  middleware: MiddlewareHandler[],
  handler: (c: Context) => Promise<Response>,
) => {
  let response: Response | undefined;
  const step = async (index: number): Promise<void> => {
    if (index === middleware.length) {
      response = await handler(c);
      return;
    }
    const early = await middleware[index](c, () => step(index + 1));
    if (early instanceof Response) response = early;
  };
  await step(0);
  return response ?? c.res;
};

const relayChain = [requireHeteroModelInvocation('anthropic-messages')];
const gatewayChain = [requireAuth, requireGatewayInvoke];

app.post('/v1/messages', anthropicMessageDoc, (c) =>
  // `userAuthMiddleware` only identifies LobeHub API keys and OAuth tokens;
  // operation tokens never authenticate there and stay with the relay.
  (c as Context).get('userId')
    ? runChain(c, gatewayChain, (ctx) => new ModelGatewayController().anthropicMessages(ctx))
    : runChain(c, relayChain, relayMessages),
);

app.get('/v1/models', anthropicModelListDoc, requireAuth, requireGatewayList, (c) =>
  new ModelGatewayController().listAnthropicModels(c),
);
// Model ids contain `/` (`<provider>/<model>`), so the id is the rest of the path.
app.get('/v1/models/:id{.+}', anthropicModelDoc, requireAuth, requireGatewayList, (c) =>
  new ModelGatewayController().getAnthropicModel(c),
);

export default app;
