import { describe, expect, it } from 'vitest';

import { dispatchedModeSpawnOptions } from './dispatchedModes';

describe('dispatchedModeSpawnOptions', () => {
  it('gives each agent only its own mode', () => {
    const resolved = { collaborationMode: 'plan' as const, permissionMode: 'plan' as const };
    expect(dispatchedModeSpawnOptions('codex', resolved)).toEqual({ collaborationMode: 'plan' });
    expect(dispatchedModeSpawnOptions('claude-code', resolved)).toEqual({ permissionMode: 'plan' });
    expect(dispatchedModeSpawnOptions('cursor', resolved)).toEqual({});
  });

  it('appends the system prompt for Claude Code only', () => {
    const resolved = { systemPrompt: 'Answer in Chinese.' };
    expect(dispatchedModeSpawnOptions('claude-code', resolved)).toEqual(resolved);
    expect(dispatchedModeSpawnOptions('codex', resolved)).toEqual({});
  });

  it('denies permission requests for Claude Code only', () => {
    const resolved = { denyToolPermissions: true };
    expect(dispatchedModeSpawnOptions('claude-code', resolved)).toEqual(resolved);
    expect(dispatchedModeSpawnOptions('codex', resolved)).toEqual({});
  });

  it('loads no lh guide skill on a runtimePrompt none run, whatever the agent', () => {
    for (const agentType of ['claude-code', 'codex', 'pi']) {
      expect(dispatchedModeSpawnOptions(agentType, { runtimePrompt: 'none' })).toEqual({
        lobeHubCli: false,
      });
      expect(dispatchedModeSpawnOptions(agentType, {})).toEqual({});
    }
  });
});
