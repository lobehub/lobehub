import { rm } from 'node:fs/promises';
import os from 'node:os';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  loadExpectClaudeAiConnectors,
  resolveMcpStartupWait,
  saveClaudeAiConnectorsSeen,
} from './mcpStartupMemory';

const home = vi.hoisted(() => ({ dir: '' }));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  home.dir = actual.default.tmpdir() + `/lobehub-cli-test-mcp-startup-${process.pid}`;
  return { ...actual, default: { ...actual.default, homedir: () => home.dir } };
});

const env = { CLAUDE_CONFIG_DIR: '/tmp/claude-a' } as NodeJS.ProcessEnv;
const DAY = 24 * 60 * 60 * 1000;

/** Let the fire-and-forget save in `onSettled` land. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 50));

const settle = async (outcome: 'settled' | 'timeout', claudeAi: boolean) => {
  const wait = await resolveMcpStartupWait(env);
  wait.onSettled!({
    outcome,
    servers: claudeAi ? [{ name: 'claude.ai Docs', scope: 'claudeai', status: 'connected' }] : [],
    waitedMs: 0,
  });
  await flush();
  return wait.expectClaudeAiConnectors;
};

describe('MCP startup memory', () => {
  afterEach(async () => {
    // The mocked home, never the real one.
    expect(os.homedir()).toBe(home.dir);
    await rm(home.dir, { force: true, recursive: true });
  });

  it('is unknown at first and learns from a full discovery wait', async () => {
    expect(await settle('settled', false)).toBeUndefined();
    expect(await loadExpectClaudeAiConnectors(env)).toBe(false);
  });

  it('forgets "no connectors" after a day so a new connector is found', async () => {
    await saveClaudeAiConnectorsSeen(false, env);

    expect(await loadExpectClaudeAiConnectors(env, Date.now() + DAY - 1000)).toBe(false);
    expect(await loadExpectClaudeAiConnectors(env, Date.now() + DAY + 1000)).toBeUndefined();
  });

  it('does not renew "no connectors" from a run that settled on the first answer', async () => {
    await saveClaudeAiConnectorsSeen(false, env);
    const before = await loadExpectClaudeAiConnectors(env, Date.now() + DAY - 1000);

    expect(await settle('settled', false)).toBe(false);
    expect(before).toBe(false);
    // Still expires a day after the full discovery, not after this run.
    expect(await loadExpectClaudeAiConnectors(env, Date.now() + DAY + 1000)).toBeUndefined();
  });

  it('forgets connectors that stopped showing up', async () => {
    await saveClaudeAiConnectorsSeen(true, env);

    expect(await settle('timeout', false)).toBe(true);
    expect(await loadExpectClaudeAiConnectors(env)).toBeUndefined();
  });

  it('remembers connectors from any run that saw one', async () => {
    await settle('timeout', true);

    expect(await loadExpectClaudeAiConnectors(env)).toBe(true);
  });
});
