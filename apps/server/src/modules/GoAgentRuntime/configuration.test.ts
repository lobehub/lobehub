import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  agentRuntimeRollout,
  isAgentRuntimeOpenForNewTopics,
} from '@/business/server/agent-run/agentRuntimeAccess';
import { lacksGo, servesGo } from '@/database/utils/agentEngine';

import { admitsNewTopics, followsAgentEngine, openRollout } from './admission';
import {
  checkGoAgentRuntimeDeployment,
  getGoAgentRuntimeClientConfig,
  goServesDevices,
  readGoAgentRuntimeDeployment,
  reportGoAgentRuntimeConfiguration,
  traceReadService,
} from './configuration';

vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
  agentRuntimeRollout: vi.fn(),
  isAgentRuntimeOpenForNewTopics: vi.fn(),
  isAgentRuntimeSwitchUnreadable: () => false,
}));

const env = {
  APP_URL: 'http://localhost:3010',
  INTERNAL_RPC_PORT: '3313',
  INTERNAL_RPC_TOKENS: `oidc=${'o'.repeat(32)}, agent-runtime=${'h'.repeat(32)}`,
  JWKS_KEY: 'configured',
  AGENT_RUNTIME_DEPLOYMENT_ID: 'local',
  AGENT_RUNTIME_GATEWAY_URL: 'http://localhost:8001/',
  AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
  AGENT_RUNTIME_WORKER_URL: 'http://localhost:8002/',
};

beforeEach(() => {
  vi.mocked(isAgentRuntimeOpenForNewTopics).mockReset().mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

describe('Go deployment policy', () => {
  it.each([
    { AGENT_RUNTIME_DEPLOYMENT_ID: 'two words' },
    { AGENT_RUNTIME_SERVICE_TOKEN: 'wrong' },
    { AGENT_RUNTIME_DEVICE_GRANT_TOKEN: env.AGENT_RUNTIME_SERVICE_TOKEN },
    // Nobody could sign a ticket for the gateway.
    { JWKS_KEY: undefined },
    { JWKS_KEY: ' ' },
    {
      AGENT_RUNTIME_DEVICE_GRANT_TOKEN: 'd'.repeat(32),
      AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32),
    },
    {
      DEVICE_GATEWAY_SERVICE_TOKEN: 'd'.repeat(32),
      AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32),
    },
    { AGENT_RUNTIME_GATEWAY_URL: 'https://token@localhost' },
    { AGENT_RUNTIME_WORKER_URL: 'http://localhost?token=bad' },
    { AGENT_RUNTIME_WORKER_URL: 'file:///socket' },
    // Turns would start, and their tools would have nobody to call.
    { INTERNAL_RPC_PORT: undefined },
    { INTERNAL_RPC_PORT: ' ' },
    { INTERNAL_RPC_TOKENS: undefined },
    { INTERNAL_RPC_TOKENS: `oidc=${'o'.repeat(32)}` },
    { INTERNAL_RPC_TOKENS: `agent-runtime=${env.AGENT_RUNTIME_SERVICE_TOKEN}` },
    { AGENT_RUNTIME_GATEWAY_URL: 'javascript:alert(1)' },
  ])('keeps incomplete or invalid deployments off (%j)', (change) => {
    expect(readGoAgentRuntimeDeployment({ ...env, ...change })).toBeUndefined();
  });

  // What production sets: the callers with a token are others.
  const certified = {
    ...env,
    AGENT_RUNTIME_SERVICE_TOKEN: undefined,
    AGENT_RUNTIME_WORKER_URL: 'https://worker.test',
    INTERNAL_RPC_TOKENS: `oidc=${'o'.repeat(32)}`,
    INTERNAL_TLS_DIR: '/etc/lobehub/internal-tls',
  };
  it.each([
    {},
    { AGENT_RUNTIME_SERVICE_TOKEN: '' },
    { INTERNAL_RPC_PORT: undefined, INTERNAL_RPC_TOKENS: undefined },
    // Both, while the callers move from one to the other.
    { AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32) },
    { AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32), AGENT_RUNTIME_WORKER_URL: 'http://worker.test' },
  ])('takes a certificate instead of tokens (%j)', (change) => {
    expect(checkGoAgentRuntimeDeployment({ ...certified, ...change })).toMatchObject({
      deployment: { AGENT_RUNTIME_DEPLOYMENT_ID: 'local' },
      problems: [],
    });
  });

  it.each([
    // This address gets a token.
    [{ AGENT_RUNTIME_WORKER_URL: 'http://worker.test' }, ['AGENT_RUNTIME_SERVICE_TOKEN']],
    [{ AGENT_RUNTIME_SERVICE_TOKEN: 'short' }, ['AGENT_RUNTIME_SERVICE_TOKEN']],
    [{ INTERNAL_TLS_DIR: ' ' }, ['AGENT_RUNTIME_SERVICE_TOKEN', 'INTERNAL_RPC_TOKENS']],
  ])('names what is missing next to a certificate (%j)', (change, problems) => {
    expect(checkGoAgentRuntimeDeployment({ ...certified, ...change })).toEqual({
      deployment: undefined,
      problems,
    });
  });

  it('has the deployment ID of the services in Go when none is set', () => {
    const settings = readFileSync(
      path.resolve(import.meta.dirname, '../../../../../go/internal/settings/settings.go'),
      'utf8',
    );
    expect(/^const Deployment = "(.*)"$/m.exec(settings)?.[1]).toBe('lobehub');
    for (const id of [undefined, '']) {
      const settings = { ...env, AGENT_RUNTIME_DEPLOYMENT_ID: id };
      expect(readGoAgentRuntimeDeployment(settings)?.AGENT_RUNTIME_DEPLOYMENT_ID).toBe('lobehub');
    }
    expect(readGoAgentRuntimeDeployment(env)?.AGENT_RUNTIME_DEPLOYMENT_ID).toBe('local');
  });

  it('needs no key of its own where the OIDC service signs the tickets', () => {
    const service = { ...env, JWKS_KEY: undefined, OIDC_SERVICE_URL: 'http://localhost:3400' };
    expect(readGoAgentRuntimeDeployment(service)).toBeDefined();
  });

  it('serves devices by Go only without another device gateway', () => {
    const go = {
      ...env,
      AGENT_RUNTIME_DEVICE_GATEWAY_URL: 'https://go.test/',
      AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32),
    };
    expect(goServesDevices(go)).toBe('https://go.test');
    expect(goServesDevices({ ...go, DEVICE_GATEWAY_URL: ' ' })).toBe('https://go.test');
    expect(goServesDevices({ ...go, DEVICE_GATEWAY_URL: 'https://devices.test' })).toBeUndefined();
    expect(
      goServesDevices({ ...go, AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: undefined }),
    ).toBeUndefined();
    expect(goServesDevices(env)).toBeUndefined();
  });

  it('sends clients to the agent gateway they already use, unless Go has an address of its own', () => {
    const { AGENT_RUNTIME_GATEWAY_URL, ...bridged } = env;
    const addressOf = (change: Record<string, string>) =>
      readGoAgentRuntimeDeployment({ ...bridged, ...change })?.AGENT_RUNTIME_GATEWAY_URL;
    expect(addressOf({ AGENT_GATEWAY_URL: 'https://gateway.test/' })).toBe('https://gateway.test');
    expect(
      addressOf({ AGENT_GATEWAY_URL: 'https://gateway.test', AGENT_RUNTIME_GATEWAY_URL }),
    ).toBe('http://localhost:8001');
    // Turns would run, and nobody could follow them.
    expect(addressOf({})).toBeUndefined();
  });

  it('has the shares of the rollout only while it starts topics on Go', async () => {
    const shares = { 'existing-topics': 5, 'new-topics': 0.5 };
    vi.mocked(agentRuntimeRollout).mockReturnValue(shares);
    expect(await openRollout()).toEqual({ 'existing-topics': 0, 'new-topics': 0 });
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect(await openRollout()).toEqual(shares);
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    expect(await openRollout()).toEqual({ 'existing-topics': 0, 'new-topics': 0 });
  });

  it('starts a topic on Go only with the engine, the switch and a client that knows it', async () => {
    const shares = { 'existing-topics': 5, 'new-topics': 0.5 };
    vi.mocked(agentRuntimeRollout).mockReturnValue(shares);
    const answers = async () => [
      await admitsNewTopics(),
      await followsAgentEngine(['go-v1']),
      await followsAgentEngine(['other']),
      await followsAgentEngine(),
    ];
    expect(await answers()).toEqual([false, false, false, false]);
    expect(isAgentRuntimeOpenForNewTopics).not.toHaveBeenCalled();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect(await answers()).toEqual([shares, shares, false, false]);
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    expect(await answers()).toEqual([false, false, false, false]);
  });

  it('stays off without a worker, whatever else is set, and says nothing', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A deployment ID says nothing about an engine: every server has one.
    expect(readGoAgentRuntimeDeployment({ AGENT_RUNTIME_DEPLOYMENT_ID: 'local' })).toBeUndefined();
    for (const url of [undefined, '', ' ']) {
      const settings = { ...env, AGENT_RUNTIME_WORKER_URL: url };
      expect(readGoAgentRuntimeDeployment(settings)).toBeUndefined();
      reportGoAgentRuntimeConfiguration(settings);
    }
    reportGoAgentRuntimeConfiguration({});
    reportGoAgentRuntimeConfiguration(env);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('names what an incomplete deployment lacks, and never a value', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    reportGoAgentRuntimeConfiguration({
      ...env,
      INTERNAL_RPC_PORT: undefined,
      JWKS_KEY: undefined,
      AGENT_RUNTIME_SERVICE_TOKEN: 'too short',
    });
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0]).toEqual([
      '[GoAgentRuntime] AGENT_RUNTIME_WORKER_URL is set, but the Go engine stays off. Missing or invalid: AGENT_RUNTIME_SERVICE_TOKEN, INTERNAL_RPC_PORT, JWKS_KEY',
    ]);
    log.mockRestore();
  });

  it('decides which engine takes a conversation', () => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect([servesGo(), lacksGo()]).toEqual([true, false]);
    vi.stubEnv('AGENT_RUNTIME_WORKER_URL', '');
    expect([servesGo(), lacksGo()]).toEqual([false, true]);
  });

  it('works on any address, since only the settings count', () => {
    expect(
      readGoAgentRuntimeDeployment({ ...env, APP_URL: 'https://chat.example.com' }),
    ).toBeDefined();
  });

  it('tells only a signed-in browser where the gateway is, and nothing else', () => {
    const deployment = readGoAgentRuntimeDeployment(env)!;
    expect(deployment.AGENT_RUNTIME_GATEWAY_URL).toBe('http://localhost:8001');
    expect(getGoAgentRuntimeClientConfig('bob', deployment)).toEqual({
      goAgentGatewayUrl: deployment.AGENT_RUNTIME_GATEWAY_URL,
    });
    expect(getGoAgentRuntimeClientConfig(undefined, deployment)).toEqual({});
    expect(getGoAgentRuntimeClientConfig('bob', undefined)).toEqual({});
  });

  it('takes no credential of another kind for reading traces', () => {
    const read = (token: string) =>
      traceReadService({ ...env, AGENT_RUNTIME_TRACE_READ_TOKEN: token });
    expect(read('r'.repeat(32))).toEqual({ deploymentId: 'local', token: 'r'.repeat(32) });
    expect(read(env.AGENT_RUNTIME_SERVICE_TOKEN)).toBeUndefined();
    expect(read('h'.repeat(32))).toBeUndefined();
    expect(traceReadService(env)).toBeUndefined();
  });
});
