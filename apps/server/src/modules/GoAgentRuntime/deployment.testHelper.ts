// Says that a deployment has the engine, as in a running server.
import './configuration';

import { afterEach, beforeEach, vi } from 'vitest';

/** The settings of a complete deployment of the Go engine. */
export const goAgentRuntimeEnv = {
  APP_URL: 'http://localhost:3010',
  INTERNAL_RPC_PORT: '3313',
  INTERNAL_RPC_TOKENS: `agent-runtime=${'h'.repeat(32)}`,
  JWKS_KEY: 'configured',
  AGENT_RUNTIME_DEPLOYMENT_ID: 'test',
  AGENT_RUNTIME_GATEWAY_URL: 'http://localhost:8001',
  AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
  AGENT_RUNTIME_WORKER_URL: 'http://localhost:8002',
};

export const deployGo = () => {
  for (const [name, value] of Object.entries(goAgentRuntimeEnv)) vi.stubEnv(name, value);
};

/** Gives every test of the file such a deployment. */
export const useGoDeployment = () => {
  beforeEach(deployGo);
  afterEach(() => vi.unstubAllEnvs());
};
