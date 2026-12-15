import { describe, expect, it } from 'vitest';

import {
  buildNextConfigDirEnv,
  extractCustomEnvEntries,
  validateCustomEnvEntry,
} from './deviceConfigEnv';

describe('deviceConfigEnv', () => {
  it('normalizes default path back to unset when saving config dir', () => {
    expect(
      buildNextConfigDirEnv({
        currentEnv: { DISABLE_TELEMETRY: '1' },
        nextRaw: ' /home/agent/.claude-work ',
        providerType: 'claude-code',
      }),
    ).toEqual({
      changed: true,
      env: { CLAUDE_CONFIG_DIR: '/home/agent/.claude-work', DISABLE_TELEMETRY: '1' },
    });

    expect(
      buildNextConfigDirEnv({
        currentEnv: { CLAUDE_CONFIG_DIR: '/home/agent/.claude-work', DISABLE_TELEMETRY: '1' },
        nextRaw: '~/.claude',
        providerType: 'claude-code',
      }),
    ).toEqual({
      changed: true,
      env: { DISABLE_TELEMETRY: '1' },
    });
  });

  it('filters out internal, config-dir, and Coding Plan keys from custom env entries', () => {
    expect(
      extractCustomEnvEntries({
        env: {
          ANTHROPIC_AUTH_TOKEN: 'plan-token',
          CLAUDE_CODE_ENTRYPOINT: 'lobehub',
          CLAUDE_CONFIG_DIR: '/home/agent/.claude-2',
          DESIGN_CLI_TOKEN: 'secret',
          LOBE_DESIGN: '~/.claude/skills/lobe-design',
        },
        isCodingPlan: true,
        providerType: 'claude-code',
      }),
    ).toEqual([
      ['DESIGN_CLI_TOKEN', 'secret'],
      ['LOBE_DESIGN', '~/.claude/skills/lobe-design'],
    ]);
  });

  it('validates custom env keys against format, config-dir, Coding Plan, and reserved keys', () => {
    expect(
      validateCustomEnvEntry({
        isCodingPlan: false,
        key: 'CLAUDE_CONFIG_DIR',
        providerType: 'claude-code',
        value: '/x',
      }),
    ).toEqual({ code: 'useConfigDir', key: 'CLAUDE_CONFIG_DIR' });

    expect(
      validateCustomEnvEntry({
        isCodingPlan: true,
        key: 'ANTHROPIC_BASE_URL',
        providerType: 'claude-code',
        value: 'https://example.com',
      }),
    ).toEqual({ code: 'managedByPlan', key: 'ANTHROPIC_BASE_URL' });

    expect(
      validateCustomEnvEntry({
        isCodingPlan: false,
        key: 'LOBEHUB_JWT',
        providerType: 'claude-code',
        value: 'bad',
      }),
    ).toEqual({ code: 'reservedKey', key: 'LOBEHUB_JWT' });

    expect(
      validateCustomEnvEntry({
        isCodingPlan: false,
        key: 'LOBE_DESIGN',
        providerType: 'claude-code',
        value: '~/.claude/skills/lobe-design',
      }),
    ).toBeNull();
  });
});
