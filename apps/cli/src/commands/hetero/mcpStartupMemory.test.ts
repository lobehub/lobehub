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

const scope = { cwd: '/work/a', env: { CLAUDE_CONFIG_DIR: '/tmp/claude-a' } };
const DAY = 24 * 60 * 60 * 1000;

/** Let the fire-and-forget save in `onSettled` land. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 50));

const settle = async (outcome: 'settled' | 'timeout', claudeAi: boolean) => {
  const wait = await resolveMcpStartupWait(scope);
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
    expect(await loadExpectClaudeAiConnectors(scope)).toBe(false);
  });

  it('forgets "no connectors" after a day so a new connector is found', async () => {
    await saveClaudeAiConnectorsSeen(false, scope);

    expect(await loadExpectClaudeAiConnectors(scope, Date.now() + DAY - 1000)).toBe(false);
    expect(await loadExpectClaudeAiConnectors(scope, Date.now() + DAY + 1000)).toBeUndefined();
  });

  it('does not renew "no connectors" from a run that settled on the first answer', async () => {
    const discoveredAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(discoveredAt);
    await saveClaudeAiConnectorsSeen(false, scope);

    // Half a day later, a run settles on its first answer.
    clock.mockReturnValue(discoveredAt + DAY / 2);
    expect(await settle('settled', false)).toBe(false);
    clock.mockRestore();

    // Still expires a day after the full discovery, not after this run.
    expect(await loadExpectClaudeAiConnectors(scope, discoveredAt + DAY - 1000)).toBe(false);
    expect(await loadExpectClaudeAiConnectors(scope, discoveredAt + DAY + 1000)).toBeUndefined();
  });

  it('forgets connectors that stopped showing up', async () => {
    await saveClaudeAiConnectorsSeen(true, scope);

    expect(await settle('timeout', false)).toBe(true);
    expect(await loadExpectClaudeAiConnectors(scope)).toBeUndefined();
  });

  it('keeps each project apart', async () => {
    await saveClaudeAiConnectorsSeen(false, scope);

    expect(await loadExpectClaudeAiConnectors({ ...scope, cwd: '/work/b' })).toBeUndefined();
  });

  it('remembers connectors from any run that saw one', async () => {
    await settle('timeout', true);

    expect(await loadExpectClaudeAiConnectors(scope)).toBe(true);
  });
});
