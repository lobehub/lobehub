import { fromJson } from '@bufbuild/protobuf';
import { ModelRouteSchema } from '@lobechat/proto/loop/input';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loopModelGateway } from './agentLoop';

const forward = vi.hoisted(() => vi.fn());
vi.mock('@/business/server/agent-run/loopModelGateway', () => ({
  forwardLoopModelRequest: forward,
}));
vi.mock('@/business/server/agent-run/loopDeployment', () => ({
  isLoopDeploymentAllowed: (url: string) => url !== 'https://production.test',
}));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn() }));

const token = 's'.repeat(32);
const app = new Hono();
app.post('/internal/llm/:protocol', loopModelGateway);

const post = (authorization?: string) =>
  app.request('/internal/llm/messages', {
    body: '{"model":"m"}',
    headers: { ...(authorization && { authorization }) },
    method: 'POST',
  });

describe('the model gateway endpoint', () => {
  beforeEach(() => {
    forward.mockReset();
    for (const [key, value] of Object.entries({
      APP_URL: 'http://localhost:3010',
      INTERNAL_RPC_PORT: '3313',
      INTERNAL_RPC_TOKENS: `loop=${'h'.repeat(32)}`,
      LOOP_DEPLOYMENT_ID: 'local',
      LOOP_ENABLED_AGENTS: 'test',
      LOOP_ENABLED_USERS: 'owner',
      LOOP_GATEWAY_JWT_SECRET: 'j'.repeat(32),
      LOOP_GATEWAY_URL: 'http://localhost:8001/',
      LOOP_SERVICE_TOKEN: token,
      LOOP_WORKER_URL: 'http://localhost:8002/',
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
    vi.stubEnv('APP_URL', 'https://production.test');
    expect((await post(`Bearer ${token}`)).status).toBe(404);
    expect(forward).not.toHaveBeenCalled();

    vi.stubEnv('APP_URL', 'http://localhost:3010');
    expect((await post(`Bearer ${token}`)).status).toBe(404);
    expect(forward).toHaveBeenCalledOnce();
  });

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
    expect(response.headers.has('loop-gateway')).toBe(false);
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
    expect(response.headers.get('loop-gateway')).toBe('route');
    const body = await response.json();
    expect(Object.keys(body)).toEqual(['route']);
    expect(fromJson(ModelRouteSchema, body.route)).toMatchObject(route);

    // The same channel asks for the images themselves.
    forward.mockResolvedValue({ inlineImages: true, route });
    expect(await (await post(`Bearer ${token}`)).json()).toEqual({ ...body, inlineImages: true });
  });
});
