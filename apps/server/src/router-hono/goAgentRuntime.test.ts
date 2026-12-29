import { fromJson } from '@bufbuild/protobuf';
import { ModelRouteSchema } from '@lobechat/proto/agent-runtime/input';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentRuntimeModelGateway, internalModelGateway } from './goAgentRuntime';

const forward = vi.hoisted(() => vi.fn());
vi.mock('@/business/server/agent-run/agentRuntimeModelGateway', () => ({
  forwardAgentRuntimeModelRequest: forward,
}));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn() }));

const token = 's'.repeat(32);
const app = new Hono();
app.post('/internal/llm/:protocol', agentRuntimeModelGateway);

const post = (authorization?: string) =>
  app.request('/internal/llm/messages', {
    body: '{"model":"m"}',
    headers: { ...(authorization && { authorization }) },
    method: 'POST',
  });

describe('the model gateway endpoint', () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    forward.mockReset();
    for (const [key, value] of Object.entries({
      APP_URL: 'http://localhost:3010',
      INTERNAL_RPC_PORT: '3313',
      INTERNAL_RPC_TOKENS: `agent-runtime=${'h'.repeat(32)}`,
      JWKS_KEY: 'configured',
      AGENT_RUNTIME_DEPLOYMENT_ID: 'local',
      AGENT_RUNTIME_GATEWAY_URL: 'http://localhost:8001/',
      AGENT_RUNTIME_SERVICE_TOKEN: token,
      AGENT_RUNTIME_WORKER_URL: 'http://localhost:8002/',
    }))
      vi.stubEnv(key, value);
  });

  it.each([undefined, 'Bearer ', `Bearer ${'x'.repeat(32)}`, `Bearer ${token}x`, token])(
    'refuses %s as authorization before anything reads the request',
    async (authorization) => {
      const response = await post(authorization);

      expect(response.status).toBe(401);
      expect(forward).not.toHaveBeenCalled();
    },
  );

  it('is not there where the deployment does not run the engine or pays for no models', async () => {
    vi.stubEnv('AGENT_RUNTIME_WORKER_URL', undefined);
    expect((await post(`Bearer ${token}`)).status).toBe(404);
    expect(forward).not.toHaveBeenCalled();

    vi.stubEnv('AGENT_RUNTIME_WORKER_URL', 'http://localhost:8002/');
    expect((await post(`Bearer ${token}`)).status).toBe(404);
    expect(forward).toHaveBeenCalledOnce();
  });

  // With certificates only, `Bearer undefined` must not be the secret.
  it.each([undefined, 'Bearer ', 'Bearer undefined', `Bearer ${token}`])(
    'is not there for %s when the worker has a certificate instead of a token',
    async (authorization) => {
      for (const name of [
        'AGENT_RUNTIME_SERVICE_TOKEN',
        'INTERNAL_RPC_PORT',
        'INTERNAL_RPC_TOKENS',
      ])
        vi.stubEnv(name, undefined);
      vi.stubEnv('INTERNAL_TLS_DIR', '/etc/lobehub/internal-tls');
      vi.stubEnv('AGENT_RUNTIME_WORKER_URL', 'https://worker.test');
      forward.mockResolvedValue(new Response('vendor'));

      expect((await post(authorization)).status).toBe(404);
      expect(forward).not.toHaveBeenCalled();

      // The port for internal calls has it.
      const request = new Request('https://main.test/internal/llm/messages', { method: 'POST' });
      const answer = await internalModelGateway.handle(request, { protocol: 'messages' });
      expect(await answer.text()).toBe('vendor');
      expect(forward).toHaveBeenCalledExactlyOnceWith(request, {
        deploymentId: 'local',
        protocol: 'messages',
      });
    },
  );

  it('returns an answer as it is', async () => {
    const answer = new Response('vendor', { headers: { 'x-vendor': '1' }, status: 418 });
    forward.mockResolvedValue(answer);

    const response = await post(`Bearer ${token}`);

    expect(forward).toHaveBeenCalledWith(expect.any(Request), {
      deploymentId: 'local',
      protocol: 'messages',
    });
    expect(response.status).toBe(418);
    expect(response.headers.get('x-vendor')).toBe('1');
    expect(response.headers.has('agent-runtime-gateway')).toBe(false);
    expect(await response.text()).toBe('vendor');
  });

  it('hands out another route in the form the engine parses strictly', async () => {
    const route = {
      apiType: 'anthropic',
      billed: true,
      channelId: 'second',
      model: 'm',
      optionsJson: '{}',
      provider: 'lobehub',
      revision: 'r2',
      rewritesJson: '{}',
      routerId: 'router',
    };
    forward.mockResolvedValue({ route });

    const response = await post(`Bearer ${token}`);

    expect(response.status).toBe(409);
    expect(response.headers.get('agent-runtime-gateway')).toBe('route');
    const body = await response.json();
    expect(Object.keys(body)).toEqual(['route']);
    expect(fromJson(ModelRouteSchema, body.route)).toMatchObject(route);

    // The same channel asks for the images themselves.
    forward.mockResolvedValue({ inlineImages: true, route });
    expect(await (await post(`Bearer ${token}`)).json()).toEqual({ ...body, inlineImages: true });
  });
});
