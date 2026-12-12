import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import type * as os from 'node:os';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { spawnAgent } from './spawnAgent';

const spawnCalls: Array<{ env: NodeJS.ProcessEnv }> = [];

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof childProcess>('node:child_process');
  return {
    ...actual,
    spawn: vi.fn((_command: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      spawnCalls.push({ env: options.env });
      const proc = new EventEmitter() as any;
      proc.stdin = { end: vi.fn(), on: vi.fn(), once: vi.fn(), write: vi.fn(() => true) };
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.kill = vi.fn();
      proc.pid = 4321;
      return proc;
    }),
  };
});

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'linux') };
});

const spawnClaudeCode = async (env?: Record<string, string>) => {
  const handle = await spawnAgent({
    agentType: 'claude-code',
    env,
    operationId: 'op-preset-env',
    prompt: 'hello',
  });
  handle.kill();
  return spawnCalls.at(-1)!.env;
};

describe('spawnAgent preset env', () => {
  beforeEach(() => {
    spawnCalls.length = 0;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(['antigravity', 'claude-code', 'codex', 'opencode'] as const)(
    'only filters inherited SSH session data for Antigravity service runs (%s)',
    async (agentType) => {
      vi.stubEnv('LOBEHUB_CONNECT_SERVICE', '1');
      vi.stubEnv('SSH_CONNECTION', 'test-connection');
      vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/1000/bus');

      const handle = await spawnAgent({
        agentType,
        command: '/custom/agent-cli',
        operationId: 'op',
        prompt: 'ping',
      });
      handle.kill();

      const { env } = spawnCalls.at(-1)!;
      expect(env.SSH_CONNECTION).toBe(agentType === 'antigravity' ? undefined : 'test-connection');
      expect(env.DBUS_SESSION_BUS_ADDRESS).toBe('unix:path=/run/user/1000/bus');
      expect(process.env.SSH_CONNECTION).toBe('test-connection');
    },
  );

  // claude.ai connectors finish connecting after the first model call.
  it('makes Claude Code wait for MCP servers before its first turn', async () => {
    vi.stubEnv('MCP_CONNECTION_NONBLOCKING', undefined);

    const env = await spawnClaudeCode();

    expect(env.MCP_CONNECTION_NONBLOCKING).toBe('false');
  });

  // With `--mcp-config`, a server slower than the 5s connect wait otherwise holds
  // the first turn for up to MCP_TIMEOUT (30s).
  it('caps the first-turn MCP wait at the connect timeout', async () => {
    vi.stubEnv('CLAUDE_CODE_MCP_STARTUP_WAIT_MS', undefined);

    const env = await spawnClaudeCode();

    expect(env.CLAUDE_CODE_MCP_STARTUP_WAIT_MS).toBe('0');
  });

  it('lets an agent-configured env override the preset', async () => {
    const env = await spawnClaudeCode({
      CLAUDE_CODE_MCP_STARTUP_WAIT_MS: '30000',
      MCP_CONNECTION_NONBLOCKING: 'true',
    });

    expect(env.CLAUDE_CODE_MCP_STARTUP_WAIT_MS).toBe('30000');
    expect(env.MCP_CONNECTION_NONBLOCKING).toBe('true');
  });

  // `claude -p` defaults to the `sdk-cli` entrypoint, whose usage weighs about
  // twice as much against the subscription's 5-hour window.
  it('runs Claude Code under the fixed lobehub entrypoint and disables terminal titles', async () => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'cli');
    vi.stubEnv('CLAUDE_CODE_DISABLE_TERMINAL_TITLE', undefined);

    const env = await spawnClaudeCode();

    expect(env.CLAUDE_CODE_ENTRYPOINT).toBe('lobehub');
    expect(env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE).toBe('1');
  });

  // Existing agents may still carry a cleared or custom value saved before the setting was removed.
  it.each(['custom-app', 'sdk-cli'])(
    'pins CLAUDE_CODE_ENTRYPOINT to lobehub even when agent env has %j',
    async (legacyValue) => {
      vi.stubEnv('CLAUDE_CODE_DISABLE_TERMINAL_TITLE', undefined);

      const env = await spawnClaudeCode({ CLAUDE_CODE_ENTRYPOINT: legacyValue });

      expect(env.CLAUDE_CODE_ENTRYPOINT).toBe('lobehub');
      expect(env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE).toBe('1');
    },
  );

  it.each([true, false])(
    'uses the Claude Code defaults after opting out (local config: %s)',
    async (local) => {
      vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', local ? 'inherited' : '');
      vi.stubEnv('CLAUDE_CODE_DISABLE_TERMINAL_TITLE', undefined);

      const env = await spawnClaudeCode(local ? { CLAUDE_CODE_ENTRYPOINT: '' } : undefined);

      expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
      expect(env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE).toBeUndefined();
    },
  );

  it('keeps an agent-configured terminal title setting', async () => {
    const env = await spawnClaudeCode({
      CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '0',
    });

    expect(env.CLAUDE_CODE_ENTRYPOINT).toBe('lobehub');
    expect(env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE).toBe('0');
  });

  it('does not apply the Claude Code preset to other agents', async () => {
    vi.stubEnv('MCP_CONNECTION_NONBLOCKING', undefined);
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', undefined);
    vi.stubEnv('CLAUDE_CODE_DISABLE_TERMINAL_TITLE', undefined);
    vi.stubEnv('CLAUDE_CODE_MCP_STARTUP_WAIT_MS', undefined);

    const handle = await spawnAgent({ agentType: 'codebuddy', operationId: 'op-cb', prompt: 'hi' });
    handle.kill();

    expect(spawnCalls.at(-1)!.env.MCP_CONNECTION_NONBLOCKING).toBeUndefined();
    expect(spawnCalls.at(-1)!.env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined();
    expect(spawnCalls.at(-1)!.env.CLAUDE_CODE_DISABLE_TERMINAL_TITLE).toBeUndefined();
    expect(spawnCalls.at(-1)!.env.CLAUDE_CODE_MCP_STARTUP_WAIT_MS).toBeUndefined();
    expect(spawnCalls.at(-1)!.env.CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS).toBe('1');
  });
});
