import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as resolveCliCommand from './resolveCliCommand';
import type { SpawnAgentOptions } from './spawnAgent';

/**
 * Golden argv of every one-shot CLI harness as `lh hetero exec` launches it.
 * A launch refactor must leave this file unchanged, or name each changed line.
 */

const spawnCalls: Array<{ args: string[]; command: string }> = [];

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof childProcess>('node:child_process');
  return {
    ...actual,
    spawn: vi.fn((command: string, args: string[]) => {
      spawnCalls.push({ args, command });
      return createFakeProc();
    }),
  };
});

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'linux') };
});

vi.mock('./resolveCliCommand', async () => {
  const actual = await vi.importActual<typeof resolveCliCommand>('./resolveCliCommand');
  return { ...actual, detectHeterogeneousCliCommand: vi.fn() };
});

const createFakeProc = () => {
  const proc = new EventEmitter() as any;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.stdin = { end: vi.fn(), on: vi.fn(), once: vi.fn(), write: vi.fn(() => true) };
  proc.kill = vi.fn();
  proc.pid = 4242;
  setImmediate(() => {
    proc.stdout.end();
    proc.stderr.end();
    proc.emit('exit', 0, null);
  });
  return proc;
};

const ONE_SHOT_TYPES = [
  'amp',
  'claude-code',
  'codebuddy',
  'codex',
  'kimi-code',
  'opencode',
  'qoder',
] as const;

const SCENARIOS: Record<string, Partial<SpawnAgentOptions>> = {
  'fresh': {},
  'resumed with caller args': {
    extraArgs: ['--model', 'caller-model'],
    resumeSessionId: 'session-1',
  },
  'partial messages and live input': {
    includePartialMessages: true,
    liveInput: true,
  },
  'permission mode without prompts': { permissionMode: 'default' },
  'run context env': {
    env: { LOBEHUB_AGENT_ID: 'agent-1', LOBEHUB_OPERATION_ID: 'op-1' },
    extraArgs: ['--model', 'caller-model'],
  },
};

let home: string;

beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'hetero-argv-'));
});

afterAll(async () => {
  await rm(home, { force: true, recursive: true });
});

beforeEach(() => {
  spawnCalls.length = 0;
});

describe('lh hetero exec argv', () => {
  for (const agentType of ONE_SHOT_TYPES) {
    for (const [scenario, options] of Object.entries(SCENARIOS)) {
      it(`${agentType}: ${scenario}`, async () => {
        const { spawnAgent } = await import('./spawnAgent');
        const handle = await spawnAgent({
          agentType,
          cwd: home,
          // A fixed HOME keeps Codex from reading the developer's config.
          operationId: 'op-argv',
          prompt: 'hello',
          ...options,
          env: { CODEX_HOME: path.join(home, '.codex'), HOME: home, ...options.env },
        });
        await handle.exit;

        expect(spawnCalls).toHaveLength(1);
        // The temp HOME doubles as the cwd (Codex `-C` on resume): keep it out of the snapshot.
        expect(spawnCalls[0].args.map((arg) => arg.replaceAll(home, '<cwd>'))).toMatchSnapshot();
      });
    }
  }
});
