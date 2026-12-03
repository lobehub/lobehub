import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { spawnAgent } from './spawnAgent';

const spawnCalls: Array<{ args: string[]; command: string }> = [];
let nextFakeProc: any = null;

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof childProcess>('node:child_process');
  return {
    ...actual,
    spawn: vi.fn((command: string, args: string[]) => {
      spawnCalls.push({ args, command });
      return nextFakeProc;
    }),
  };
});

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'linux') };
});

/** A one-shot Claude Code child that records what it was sent on stdin. */
const createProc = () => {
  const proc = new EventEmitter() as any;
  const stdinWrites: string[] = [];
  proc.stdin = {
    end: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
    write: vi.fn((chunk: string, cb?: () => void) => {
      stdinWrites.push(chunk);
      cb?.();
      return true;
    }),
  };
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = vi.fn();
  proc.pid = 4321;
  return {
    exit: () => {
      proc.stdout.end();
      proc.stderr.end();
      proc.emit('exit', 0, null);
    },
    proc,
    stdin: () => stdinWrites.join(''),
  };
};

/**
 * Spawns, reads the appended file while the "process" runs, then exits and
 * waits for the run to finish.
 */
const run = async (options: Partial<Parameters<typeof spawnAgent>[0]>) => {
  const fake = createProc();
  nextFakeProc = fake.proc;
  const handle = await spawnAgent({
    agentType: 'claude-code',
    commandVersion: '2.1.332',
    operationId: 'op-1',
    prompt: 'Write the weekly report.',
    ...options,
  });
  const { args } = spawnCalls[0];
  const flagIndex = args.indexOf('--append-system-prompt-file');
  const filePath = flagIndex === -1 ? undefined : args[flagIndex + 1];
  const fileText = filePath ? await readFile(filePath, 'utf8') : undefined;

  const drained = (async () => {
    for await (const _event of handle.events);
  })();
  fake.exit();
  await drained;
  await handle.exit;

  return { args, filePath, fileText, stdin: fake.stdin() };
};

const coreInstruction = 'You are the release manager. Always answer in Chinese.';

describe('spawnAgent — appended system prompt for Claude Code', () => {
  let tempRoot: string;
  const originalTmpdir = process.env.TMPDIR;

  beforeEach(async () => {
    spawnCalls.length = 0;
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'lobehub-system-prompt-spawn-'));
    process.env.TMPDIR = tempRoot;
  });

  afterEach(async () => {
    nextFakeProc = null;
    if (originalTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = originalTmpdir;
    await rm(tempRoot, { force: true, recursive: true });
  });

  it("appends the core instruction to the system prompt, never to the user's turn", async () => {
    const { args, filePath, fileText, stdin } = await run({ systemPrompt: coreInstruction });

    expect(fileText).toBe(coreInstruction);
    expect(args).toEqual(expect.arrayContaining(['--system-prompt-snapshot', 'off']));
    expect(stdin).toContain('Write the weekly report.');
    expect(stdin).not.toContain(coreInstruction);
    // Removed once the process is gone.
    await vi.waitFor(() => expect(existsSync(path.dirname(filePath!))).toBe(false));
  });

  it('appends it on a resumed launch too, so an edit takes effect next turn', async () => {
    const { args, fileText } = await run({
      resumeSessionId: 'session-1',
      systemPrompt: coreInstruction,
    });

    expect(args).toEqual(expect.arrayContaining(['--resume', 'session-1']));
    expect(fileText).toBe(coreInstruction);
  });

  it('launches an older Claude Code as before', async () => {
    const { args } = await run({ commandVersion: '2.0.32', systemPrompt: coreInstruction });

    expect(args.join(' ')).not.toContain('system-prompt');
  });

  it("defers to the user's own appended system prompt", async () => {
    const { args } = await run({
      extraArgs: ['--append-system-prompt', 'Mine.'],
      systemPrompt: coreInstruction,
    });

    expect(args).not.toContain('--append-system-prompt-file');
    expect(args).toEqual(expect.arrayContaining(['--append-system-prompt', 'Mine.']));
  });

  it('appends it to Codex as a developer_instructions override, resumed launches included', async () => {
    for (const resumeSessionId of [undefined, 'thread-1']) {
      spawnCalls.length = 0;
      const { args } = await run({
        agentType: 'codex',
        commandVersion: undefined,
        resumeSessionId,
        systemPrompt: coreInstruction,
      });

      expect(args).toContain(`developer_instructions=${JSON.stringify(coreInstruction)}`);
      expect(args).not.toContain('--append-system-prompt-file');
    }
  });
});
