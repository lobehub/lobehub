import { Hono } from 'hono';
import { jwtVerify } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { agentLoop } from '@/server/router-hono/agentLoop';

import {
  getLoopClientConfig,
  goServesDevices,
  issueLoopGatewayTicket,
  readLoopDeployment,
  requireLoopConfiguration,
  requireLoopDeployment,
} from './configuration';

const env = {
  APP_URL: 'http://localhost:3010',
  LOOP_DEPLOYMENT_ID: 'local',
  LOOP_ENABLED_AGENTS: 'a, b,a',
  LOOP_ENABLED_USERS: 'alice',
  LOOP_GATEWAY_JWT_SECRET: 't'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:8001/',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:8002/',
};

afterEach(() => vi.unstubAllEnvs());

describe('Go deployment policy', () => {
  it.each([
    { LOOP_DEPLOYMENT_ID: '' },
    { LOOP_ENABLED_AGENTS: ' , ' },
    { LOOP_ENABLED_USERS: undefined },
    { LOOP_ENABLED_AGENTS: undefined },
    { LOOP_ENABLED_USERS: ' , ' },
    { LOOP_SERVICE_TOKEN: 'wrong' },
    { LOOP_GATEWAY_JWT_SECRET: env.LOOP_SERVICE_TOKEN },
    { LOOP_DEVICE_GRANT_TOKEN: env.LOOP_GATEWAY_JWT_SECRET },
    { LOOP_DEVICE_GRANT_TOKEN: 'd'.repeat(32), LOOP_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32) },
    { DEVICE_GATEWAY_SERVICE_TOKEN: 'd'.repeat(32), LOOP_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32) },
    { LOOP_GATEWAY_URL: 'https://token@localhost' },
    { LOOP_WORKER_URL: 'http://localhost?token=bad' },
    { LOOP_WORKER_URL: 'file:///socket' },
    { LOOP_GATEWAY_URL: 'javascript:alert(1)' },
  ])('keeps incomplete or invalid deployments off (%j)', (change) => {
    expect(readLoopDeployment({ ...env, ...change })).toBeUndefined();
  });

  it('serves devices by Go only without another device gateway', () => {
    const go = {
      ...env,
      LOOP_DEVICE_GATEWAY_URL: 'https://go.test/',
      LOOP_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32),
    };
    expect(goServesDevices(go)).toBe('https://go.test');
    expect(goServesDevices({ ...go, DEVICE_GATEWAY_URL: ' ' })).toBe('https://go.test');
    expect(goServesDevices({ ...go, DEVICE_GATEWAY_URL: 'https://devices.test' })).toBeUndefined();
    expect(goServesDevices({ ...go, LOOP_DEVICE_RECEIPT_TOKEN: undefined })).toBeUndefined();
    expect(goServesDevices(env)).toBeUndefined();
  });

  it.each(['LOOP_ENABLED_AGENTS', 'LOOP_ENABLED_USERS'] as const)(
    'keeps the runtime available when %s explicitly suspends new selections',
    async (field) => {
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      vi.stubEnv(field, '');
      const config = requireLoopDeployment();
      expect(config[field]).toEqual([]);
      expect(() => requireLoopConfiguration('alice', 'a')).toThrow();
      expect(await getLoopClientConfig('alice', config)).toEqual({
        goAgentGatewayUrl: 'http://localhost:8001',
        goAgentGatewayAgentIds: [],
      });
      const token = await issueLoopGatewayTicket('alice', config, {
        scope: 'owner',
        operationId: 'prior',
      });
      const { payload } = await jwtVerify(
        token,
        new TextEncoder().encode(env.LOOP_GATEWAY_JWT_SECRET),
      );
      expect(payload).toMatchObject({ sub: 'alice', operationId: 'prior', scope: 'owner' });
    },
  );

  it('issues only an actor-bound, short-lived gateway ticket', async () => {
    const deployment = readLoopDeployment(env)!;
    expect(deployment.LOOP_ENABLED_AGENTS).toEqual(['a', 'b']);
    expect(deployment.LOOP_GATEWAY_URL).toBe('http://localhost:8001');
    expect(await getLoopClientConfig('bob', deployment)).toEqual({
      goAgentGatewayAgentIds: [],
      goAgentGatewayUrl: deployment.LOOP_GATEWAY_URL,
    });
    expect(await getLoopClientConfig(undefined, deployment)).toEqual({});
    const ticket = await issueLoopGatewayTicket('alice', deployment);
    const { payload } = await jwtVerify(
      ticket,
      new TextEncoder().encode(env.LOOP_GATEWAY_JWT_SECRET),
      {
        algorithms: ['HS256'],
        audience: 'urn:lobehub:loop:gateway',
        issuer: 'urn:lobehub:loop',
        subject: 'alice',
      },
    );
    expect(payload.exp! - payload.iat!).toBe(300);
    expect(payload).not.toHaveProperty('LOOP_SERVICE_TOKEN');
  });

  it('rejects unauthorized RPC calls before parsing or loading the service', async () => {
    const app = new Hono().post('/*', agentLoop);
    const call = (token: string) =>
      app.request('/lobehub.loop.v1.LeaseService/Acquire', {
        body: 'intentionally invalid',
        headers: { Authorization: 'Bearer ' + token },
        method: 'POST',
      });
    vi.stubEnv('LOOP_DEPLOYMENT_ID', '');
    expect((await call(env.LOOP_SERVICE_TOKEN)).status).toBe(404);
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect((await call('')).status).toBe(401);
    expect((await call(env.LOOP_GATEWAY_JWT_SECRET)).status).toBe(401);
  });
});
