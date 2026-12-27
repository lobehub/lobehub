import { describe, expect, it } from 'vitest';

import {
  isBlockedDeviceAgentEnvKey,
  isSecretEnvKey,
  sanitizeDeviceAgentEnv,
} from './deviceAgentEnv';

describe('deviceAgentEnv', () => {
  it('preserves CLAUDE_CONFIG_DIR, CODEX_HOME, and user variables while stripping internal/loader keys', () => {
    expect(
      sanitizeDeviceAgentEnv({
        CLAUDE_CODE_CRED_KEY: 'cred-1',
        CLAUDE_CODE_ENTRYPOINT: 'lobehub',
        CLAUDE_CONFIG_DIR: '  /home/agent/.claude-work  ',
        CODEX_HOME: '/home/agent/.codex-alt',
        DISABLE_TELEMETRY: '1',
        DYLD_INSERT_LIBRARIES: '/tmp/bad.dylib',
        ELECTRON_RUN_AS_NODE: '0',
        EMPTY_VAL: '   ',
        GITHUB_CRED_KEY: 'gh',
        GITHUB_REPOS: '["org/repo"]',
        HOME: '/tmp',
        LD_PRELOAD: '/tmp/bad.so',
        LOBEHUB_JWT: 'spoofed',
        LOBE_DESIGN: '~/.claude/skills/lobe-design',
        NODE_OPTIONS: '--inspect',
        PATH: '/bad',
      }),
    ).toEqual({
      CLAUDE_CONFIG_DIR: '/home/agent/.claude-work',
      CODEX_HOME: '/home/agent/.codex-alt',
      DISABLE_TELEMETRY: '1',
      LOBE_DESIGN: '~/.claude/skills/lobe-design',
    });
  });

  it('returns undefined when no valid variables remain', () => {
    expect(sanitizeDeviceAgentEnv(undefined)).toBeUndefined();
    expect(sanitizeDeviceAgentEnv({})).toBeUndefined();
    expect(
      sanitizeDeviceAgentEnv({
        CLAUDE_CODE_ENTRYPOINT: 'lobehub',
        EMPTY: '  ',
        GITHUB_REPOS: '[]',
      }),
    ).toBeUndefined();
  });

  it('drops the excluded keys, even when written with surrounding spaces', () => {
    const env = { ' ANTHROPIC_API_KEY ': 'sk-agent', 'DISABLE_TELEMETRY': '1' };

    expect(sanitizeDeviceAgentEnv(env, ['ANTHROPIC_API_KEY'])).toEqual({ DISABLE_TELEMETRY: '1' });
    expect(sanitizeDeviceAgentEnv(env)).toEqual({
      ANTHROPIC_API_KEY: 'sk-agent',
      DISABLE_TELEMETRY: '1',
    });
  });

  it('detects secret-like keys accurately', () => {
    expect(isSecretEnvKey('DESIGN_CLI_TOKEN')).toBe(true);
    expect(isSecretEnvKey('ANTHROPIC_AUTH_TOKEN')).toBe(true);
    expect(isSecretEnvKey('API_KEY')).toBe(true);
    expect(isSecretEnvKey('DB_PASSWORD')).toBe(true);
    expect(isSecretEnvKey('MY_SECRET_VALUE')).toBe(true);
    expect(isSecretEnvKey('LOBE_DESIGN')).toBe(false);
    expect(isSecretEnvKey('DISABLE_TELEMETRY')).toBe(false);
    expect(isSecretEnvKey('CLAUDE_CONFIG_DIR')).toBe(false);
  });

  it('blocks runtime-reserved keys', () => {
    expect(isBlockedDeviceAgentEnvKey('LOBEHUB_OPERATION_ID')).toBe(true);
    expect(isBlockedDeviceAgentEnvKey('NODE_OPTIONS')).toBe(true);
    expect(isBlockedDeviceAgentEnvKey('GITHUB_CRED_KEY')).toBe(true);
    expect(isBlockedDeviceAgentEnvKey('CLAUDE_CONFIG_DIR')).toBe(false);
    expect(isBlockedDeviceAgentEnvKey('DISABLE_TELEMETRY')).toBe(false);
  });
});
