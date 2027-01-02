import { describe, expect, it } from 'vitest';

import {
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  stripInheritedCommandRunEnv,
  stripInheritedRunIdentity,
} from './runIdentityEnv';

describe('stripInheritedRunIdentity', () => {
  it('drops the ancestor run identity and JWT file, keeping everything else', () => {
    const env = {
      HOME: '/home/u',
      LOBEHUB_AGENT_ID: 'agt',
      LOBEHUB_ANTIGRAVITY_GEMINI_DIR: '/tmp/store/antigravity/relay-gemini',
      LOBEHUB_ASSISTANT_MESSAGE_ID: 'msg',
      LOBEHUB_JWT: 'launcher-token',
      LOBEHUB_JWT_FILE: '/tmp/ancestor/jwt',
      LOBEHUB_TASK_ID: 'task',
      LOBEHUB_WORKSPACE_ID: 'ws',
    };

    // The launcher overwrites LOBEHUB_JWT itself; only the file pointer could outrank it.
    expect(stripInheritedRunIdentity(env)).toEqual({
      HOME: '/home/u',
      LOBEHUB_JWT: 'launcher-token',
    });
    expect(env.LOBEHUB_JWT_FILE).toBe('/tmp/ancestor/jwt');
  });
});

describe('stripInheritedCommandRunEnv', () => {
  it('drops ancestor run tokens, ids, and scope while preserving host and server config', () => {
    const env = {
      HOME: '/home/u',
      LOBEHUB_AGENT_CREDENTIAL_RUN_DIR: '/tmp/lease',
      LOBEHUB_AGENT_ID: 'agt-old',
      LOBEHUB_ASSISTANT_MESSAGE_ID: 'msg-old',
      LOBEHUB_CODEX_API_KEY: 'codex-key',
      LOBEHUB_CODEX_RELAY_TOKEN: 'relay-token',
      LOBEHUB_CONNECT_SERVICE: '1',
      LOBEHUB_DEVICE_ID: 'dev-old',
      LOBEHUB_DROID_API_KEY: 'droid-key',
      LOBEHUB_GROK_API_KEY: 'grok-key',
      [HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV]: '1',
      LOBEHUB_HETERO_TOKEN: 'hetero-token',
      LOBEHUB_JWT: 'ancestor-jwt',
      LOBEHUB_JWT_FILE: '/tmp/ancestor/jwt',
      LOBEHUB_MASKED_ENV: 'SECRET_A',
      LOBEHUB_MODEL: 'old-model',
      LOBEHUB_OPENCODE_API_KEY: 'opencode-key',
      LOBEHUB_OPERATION_ID: 'op-old',
      LOBEHUB_PI_API_KEY: 'pi-key',
      LOBEHUB_PROVIDER: 'old-provider',
      LOBEHUB_ROUTED_ACCOUNT_ID: 'acc-old',
      LOBEHUB_SERVER: 'https://self-hosted.example.com',
      LOBEHUB_TASK_ID: 'task-old',
      LOBEHUB_TOPIC_ID: 'tpc-old',
      LOBEHUB_TRAE_API_KEY: 'trae-key',
      LOBEHUB_WORKSPACE_ID: 'ws-old',
    };

    expect(stripInheritedCommandRunEnv(env)).toEqual({
      HOME: '/home/u',
      LOBEHUB_CONNECT_SERVICE: '1',
      LOBEHUB_SERVER: 'https://self-hosted.example.com',
    });
    expect(env.LOBEHUB_JWT_FILE).toBe('/tmp/ancestor/jwt');
  });

  it('matches stripped env keys case-insensitively for Windows env blocks', () => {
    const env = {
      HOME: '/home/u',
      Lobehub_Jwt: 'ancestor-jwt',
      lobehub_jwt_file: 'C:\\tmp\\ancestor.jwt',
      lobehub_workspace_id: 'ws-old',
    };

    expect(stripInheritedCommandRunEnv(env)).toEqual({ HOME: '/home/u' });
    expect(stripInheritedRunIdentity(env)).toEqual({
      HOME: '/home/u',
      Lobehub_Jwt: 'ancestor-jwt',
    });
  });
});
