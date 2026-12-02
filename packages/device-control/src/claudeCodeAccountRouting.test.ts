import { describe, expect, it } from 'vitest';

import {
  CLAUDE_POOL_ROUTED_RUN_UNSET_ENV,
  resolveClaudeAccountSpawnEnv,
} from './claudeCodeAccountRouting';

const deps = (inheritedEnv: Record<string, string | undefined> = {}) => ({
  inheritedEnv,
  listLogins: async () => [{ configDir: null, identity: { externalAccountId: 'acc-1' } }],
});

const routing = (poolRouted?: boolean) => ({
  candidates: [{ externalAccountId: 'acc-1', name: 'Team' }],
  mode: 'pinned' as const,
  ...(poolRouted !== undefined && { poolRouted }),
});

describe('resolveClaudeAccountSpawnEnv API keys', () => {
  it('drops the env API key and auth token of a pool-routed run', async () => {
    const result = await resolveClaudeAccountSpawnEnv(routing(true), deps());
    expect(result).toMatchObject({ kind: 'spawn', unsetEnv: CLAUDE_POOL_ROUTED_RUN_UNSET_ENV });
    expect(CLAUDE_POOL_ROUTED_RUN_UNSET_ENV).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']);
  });

  it('keeps them for the device own account selection', async () => {
    const result = await resolveClaudeAccountSpawnEnv(routing(), deps());
    expect(result).toEqual({ env: {}, kind: 'spawn' });
  });

  it('leaves a Bedrock run as configured, even from a pool', async () => {
    const result = await resolveClaudeAccountSpawnEnv(
      routing(true),
      deps({ CLAUDE_CODE_USE_BEDROCK: '1' }),
    );
    expect(result).toEqual({ env: {}, kind: 'spawn' });
  });

  it('still rejects a pool run whose pinned account is not signed in here', async () => {
    const result = await resolveClaudeAccountSpawnEnv(routing(true), {
      inheritedEnv: {},
      listLogins: async () => [{ configDir: null, identity: { externalAccountId: 'other' } }],
    });
    expect(result.kind).toBe('reject');
  });
});
