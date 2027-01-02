import { describe, expect, it } from 'vitest';

import { buildRunCommandEnv, isAncestorRunEnvKey } from './runEnv';

describe('buildRunCommandEnv', () => {
  const ancestorEnv = {
    HOME: '/home/u',
    LOBEHUB_AGENT_ID: 'agt_ancestor',
    LOBEHUB_ASSISTANT_MESSAGE_ID: 'msg_ancestor',
    LOBEHUB_CLI_API_KEY: 'ancestor-key',
    LOBEHUB_CONNECT_SERVICE: '1',
    LOBEHUB_HETERO_TOKEN: 'ancestor-relay-token',
    LOBEHUB_JWT: 'ancestor-jwt',
    LOBEHUB_JWT_FILE: '/tmp/ancestor/jwt',
    LOBEHUB_OPERATION_ID: 'op_ancestor',
    LOBEHUB_SERVER: 'https://example.com',
    LOBEHUB_TASK_ID: 'task_ancestor',
    LOBEHUB_TOPIC_ID: 'topic_ancestor',
    LOBEHUB_WORKSPACE_ID: 'ws_ancestor',
    PATH: '/usr/bin',
  };

  it('strips ancestor run identity the dispatched run omits, keeping host settings', () => {
    // A personal-scope dispatched run: its own JWT and operation, no workspace.
    const env = buildRunCommandEnv(
      { LOBEHUB_JWT: 'current-jwt', LOBEHUB_OPERATION_ID: 'op_current' },
      ancestorEnv,
    );

    expect(env).toEqual({
      HOME: '/home/u',
      LOBEHUB_CONNECT_SERVICE: '1',
      LOBEHUB_JWT: 'current-jwt',
      LOBEHUB_OPERATION_ID: 'op_current',
      LOBEHUB_SERVER: 'https://example.com',
      PATH: '/usr/bin',
    });
  });

  it('strips the ancestor JWT when the dispatched run carries none', () => {
    const env = buildRunCommandEnv(undefined, ancestorEnv);

    expect(env.LOBEHUB_JWT).toBeUndefined();
    expect(env.LOBEHUB_JWT_FILE).toBeUndefined();
    expect(env.LOBEHUB_WORKSPACE_ID).toBeUndefined();
  });

  it('matches inherited keys case-insensitively (Windows env lookup)', () => {
    const env = buildRunCommandEnv(undefined, {
      lobehub_jwt: 'ancestor-jwt',
      Lobehub_Jwt_File: '/tmp/ancestor/jwt',
      lobehub_workspace_id: 'ws_ancestor',
    });

    expect(env).toEqual({});
  });

  it('keeps explicitly passed variables, including credential-shaped ones', () => {
    const env = buildRunCommandEnv(
      { LOBEHUB_CLI_API_KEY: 'current-key', LOBEHUB_WORKSPACE_ID: 'ws_current' },
      ancestorEnv,
    );

    expect(env.LOBEHUB_CLI_API_KEY).toBe('current-key');
    expect(env.LOBEHUB_WORKSPACE_ID).toBe('ws_current');
  });

  it('does not mutate the inherited env', () => {
    buildRunCommandEnv(undefined, ancestorEnv);

    expect(ancestorEnv.LOBEHUB_JWT_FILE).toBe('/tmp/ancestor/jwt');
  });
});

describe('isAncestorRunEnvKey', () => {
  it('flags LobeHub-scoped credentials but not host settings or generic provider keys', () => {
    expect(isAncestorRunEnvKey('LOBEHUB_CODEX_API_KEY')).toBe(true);
    expect(isAncestorRunEnvKey('LOBEHUB_MANAGED_DEVICE_SECRET')).toBe(true);
    expect(isAncestorRunEnvKey('LOBEHUB_SERVER')).toBe(false);
    expect(isAncestorRunEnvKey('LOBEHUB_CONNECT_SERVICE')).toBe(false);
    expect(isAncestorRunEnvKey('ANTHROPIC_API_KEY')).toBe(false);
  });
});
