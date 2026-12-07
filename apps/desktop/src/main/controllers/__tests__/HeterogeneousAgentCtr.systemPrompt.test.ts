import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import type * as spawnModule from '@lobechat/heterogeneous-agents/spawn';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import HeterogeneousAgentCtr from '../HeterogeneousAgentImpl';

/** What each launch handed Claude Code: its argv, the appended file's text and its stdin. */
interface Launch {
  appended?: string;
  args: string[];
  stdin: string[];
}

const launches = vi.hoisted(() => [] as Launch[]);

/** Reads the appended file while the "process" runs: it is removed once the run ends. */
const readAppended = (args: string[]) => {
  const index = args.indexOf('--append-system-prompt-file');
  return index === -1 ? undefined : readFileSync(args[index + 1], 'utf8');
};

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof childProcess>();
  return {
    ...actual,
    spawn: (_command: string, args: string[]) => {
      const launch: Launch = { appended: readAppended(args), args, stdin: [] };
      launches.push(launch);

      const proc = new EventEmitter() as any;
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.stdin = Object.assign(new EventEmitter(), {
        end: vi.fn(),
        write: vi.fn((chunk: string, cb?: () => void) => {
          launch.stdin.push(chunk);
          cb?.();
          return true;
        }),
      });
      proc.kill = vi.fn();
      proc.killed = false;
      setImmediate(() => {
        proc.stdout.end();
        proc.stderr.end();
        proc.emit('exit', 0);
      });
      return proc;
    },
  };
});

vi.mock('@lobechat/heterogeneous-agents/spawn', async (importOriginal) => {
  const actual = await importOriginal<typeof spawnModule>();

  /** The SDK lab transport: records its launch instead of starting Claude Code. */
  class MockClaudeAgentSdkSession {
    constructor(private readonly options: any) {}

    close() {}

    async run() {
      launches.push({
        appended: readAppended(this.options.args),
        args: this.options.args,
        stdin: [this.options.stdinPayload],
      });
      this.options.onSessionId('sess_sdk');
      await this.options.onEvents([
        {
          data: { reason: 'complete', transport: 'claude-sdk' },
          stepIndex: 0,
          timestamp: Date.now(),
          type: 'agent_runtime_end',
        },
      ]);
      this.options.onRuntimeStatus({
        activeTasks: [],
        lastEventAt: Date.now(),
        sessionId: this.options.sessionId,
        state: 'closed',
        transport: 'claude-sdk',
      });
    }
  }

  return { ...actual, ClaudeAgentSdkSession: MockClaudeAgentSdkSession };
});

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: {
    getAppPath: vi.fn(() => '/fake/appPath'),
    getPath: vi.fn((name: string) => `/fake/${name}`),
    getVersion: vi.fn(() => '1.0.0-test'),
    isPackaged: false,
    on: vi.fn(),
    quit: vi.fn(),
  },
  ipcMain: { handle: vi.fn() },
}));

vi.mock('@/utils/logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    verbose: vi.fn(),
    warn: vi.fn(),
  }),
}));

const coreInstruction = 'You are the release manager. Always answer in Chinese.';

/** @example A local Claude Code run carries the agent's core instruction in its system prompt. */
describe('HeterogeneousAgentCtr — core instruction for a local Claude Code run', () => {
  let tempRoot: string;

  beforeEach(async () => {
    launches.length = 0;
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'lobehub-hetero-system-prompt-'));
    vi.stubEnv('TMPDIR', tempRoot);
    // These runs need no wall-clock session-completion grace.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.setTimerTickMode('nextTimerAsync');
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(tempRoot, { force: true, recursive: true });
  });

  const run = async (systemPrompt: string | undefined) => {
    const ctr = new HeterogeneousAgentCtr({
      appStoragePath: tempRoot,
      binaryManager: { detect: async () => ({ available: true, version: '2.1.332' }) },
      storeManager: { get: vi.fn() },
    } as unknown as App);
    const { sessionId } = await ctr.startSession({
      agentType: 'claude-code',
      command: 'claude',
      cwd: tempRoot,
    });
    await ctr.sendPrompt({
      operationId: 'op-1',
      prompt: 'Write the weekly report.',
      sessionId,
      systemPrompt,
    });

    expect(launches).toHaveLength(1);
    const [launch] = launches;
    const index = launch.args.indexOf('--append-system-prompt-file');
    return { ...launch, file: index === -1 ? undefined : launch.args[index + 1] };
  };

  describe.each([
    ['the CLI driver', ''],
    ['the SDK lab', '1'],
  ])('through %s', (_transport, sdkLab) => {
    beforeEach(() => {
      vi.stubEnv('LOBE_CLAUDE_CODE_SDK', sdkLab);
    });

    it("appends it to Claude Code's system prompt, never to the user's turn", async () => {
      const { appended, args, file, stdin } = await run(coreInstruction);

      expect(appended).toBe(coreInstruction);
      expect(args).toEqual(expect.arrayContaining(['--system-prompt-snapshot', 'off']));
      expect(stdin.join('')).toContain('Write the weekly report.');
      expect(stdin.join('')).not.toContain(coreInstruction);
      // The file goes with the run.
      expect(existsSync(path.dirname(file!))).toBe(false);
    });

    it('launches as before when the agent has no core instruction', async () => {
      const { args } = await run(undefined);

      expect(args).not.toContain('--append-system-prompt-file');
      expect(args).not.toContain('--system-prompt-snapshot');
    });
  });
});
