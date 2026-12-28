import { jwtVerify } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { lacksGo, servesGo } from '@/database/utils/agentEngine';

import {
  getLoopClientConfig,
  goServesDevices,
  issueLoopGatewayTicket,
  readLoopDeployment,
  reportLoopConfiguration,
  traceReadService,
} from './configuration';

const env = {
  APP_URL: 'http://localhost:3010',
  INTERNAL_RPC_PORT: '3313',
  INTERNAL_RPC_TOKENS: `oidc=${'o'.repeat(32)}, loop=${'h'.repeat(32)}`,
  LOOP_DEPLOYMENT_ID: 'local',
  LOOP_GATEWAY_JWT_SECRET: 't'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:8001/',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:8002/',
};

afterEach(() => vi.unstubAllEnvs());

describe('Go deployment policy', () => {
  it.each([
    { LOOP_DEPLOYMENT_ID: '' },
    { LOOP_SERVICE_TOKEN: 'wrong' },
    { LOOP_GATEWAY_JWT_SECRET: env.LOOP_SERVICE_TOKEN },
    { LOOP_DEVICE_GRANT_TOKEN: env.LOOP_GATEWAY_JWT_SECRET },
    { LOOP_DEVICE_GRANT_TOKEN: 'd'.repeat(32), LOOP_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32) },
    { DEVICE_GATEWAY_SERVICE_TOKEN: 'd'.repeat(32), LOOP_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32) },
    { LOOP_GATEWAY_URL: 'https://token@localhost' },
    { LOOP_WORKER_URL: 'http://localhost?token=bad' },
    { LOOP_WORKER_URL: 'file:///socket' },
    // Turns would start, and their tools would have nobody to call.
    { INTERNAL_RPC_PORT: undefined },
    { INTERNAL_RPC_PORT: ' ' },
    { INTERNAL_RPC_TOKENS: undefined },
    { INTERNAL_RPC_TOKENS: `oidc=${'o'.repeat(32)}` },
    { INTERNAL_RPC_TOKENS: `loop=${env.LOOP_SERVICE_TOKEN}` },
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

  it('stays off without a worker, whatever else is set, and says nothing', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const url of [undefined, '', ' ']) {
      const settings = { ...env, LOOP_WORKER_URL: url };
      expect(readLoopDeployment(settings)).toBeUndefined();
      reportLoopConfiguration(settings);
    }
    reportLoopConfiguration({});
    reportLoopConfiguration(env);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('names what an incomplete deployment lacks, and never a value', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportLoopConfiguration({
      ...env,
      INTERNAL_RPC_PORT: undefined,
      LOOP_DEPLOYMENT_ID: undefined,
      LOOP_GATEWAY_JWT_SECRET: 'too short',
    });
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]).toEqual([
      '[AgentLoop] LOOP_WORKER_URL is set, but the Go engine stays off. Missing or invalid: INTERNAL_RPC_PORT, LOOP_DEPLOYMENT_ID, LOOP_GATEWAY_JWT_SECRET',
    ]);
    log.mockRestore();
  });

  it('decides which engine takes a conversation', () => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect([servesGo(), lacksGo()]).toEqual([true, false]);
    vi.stubEnv('LOOP_WORKER_URL', '');
    expect([servesGo(), lacksGo()]).toEqual([false, true]);
  });

  it('works on any address, since only the settings count', () => {
    expect(readLoopDeployment({ ...env, APP_URL: 'https://chat.example.com' })).toBeDefined();
  });

  it('issues only an actor-bound, short-lived gateway ticket', async () => {
    const deployment = readLoopDeployment(env)!;
    expect(deployment.LOOP_GATEWAY_URL).toBe('http://localhost:8001');
    expect(getLoopClientConfig('bob', deployment)).toEqual({
      goAgentGatewayUrl: deployment.LOOP_GATEWAY_URL,
    });
    expect(getLoopClientConfig(undefined, deployment)).toEqual({});
    expect(getLoopClientConfig('bob', undefined)).toEqual({});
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

  it('takes no credential of another kind for reading traces', () => {
    const read = (token: string) => traceReadService({ ...env, LOOP_TRACE_READ_TOKEN: token });
    expect(read('r'.repeat(32))).toEqual({ deploymentId: 'local', token: 'r'.repeat(32) });
    expect(read(env.LOOP_SERVICE_TOKEN)).toBeUndefined();
    expect(read('h'.repeat(32))).toBeUndefined();
  });
});
