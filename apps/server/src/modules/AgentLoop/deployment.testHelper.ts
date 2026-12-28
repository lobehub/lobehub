// Says that a deployment has the engine, as in a running server.
import './configuration';

import { afterEach, beforeEach, vi } from 'vitest';

/** The settings of a complete deployment of the Go engine. */
export const loopEnv = {
  APP_URL: 'http://localhost:3010',
  INTERNAL_RPC_PORT: '3313',
  INTERNAL_RPC_TOKENS: `loop=${'h'.repeat(32)}`,
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: 'agent',
  LOOP_ENABLED_USERS: 'user',
  LOOP_GATEWAY_JWT_SECRET: 't'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:8001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:8002',
};

export const deployGo = () => {
  for (const [name, value] of Object.entries(loopEnv)) vi.stubEnv(name, value);
};

/** Gives every test of the file such a deployment. */
export const useGoDeployment = () => {
  beforeEach(deployGo);
  afterEach(() => vi.unstubAllEnvs());
};
