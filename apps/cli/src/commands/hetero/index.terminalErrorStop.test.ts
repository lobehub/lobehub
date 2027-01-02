import { PassThrough } from 'node:stream';

import { HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV } from '@lobechat/heterogeneous-agents/protocol';
import type * as HeteroSpawn from '@lobechat/heterogeneous-agents/spawn';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerHeteroCommand } from './index';

const { mockHeteroFinishMutate, mockSpawnAgent } = vi.hoisted(() => ({
  mockHeteroFinishMutate: vi.fn(),
  mockSpawnAgent: vi.fn(),
}));

vi.mock('@lobechat/heterogeneous-agents/spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof HeteroSpawn>()),
  spawnAgent: mockSpawnAgent,
}));
vi.mock('@lobechat/heterogeneous-agents/resolveCliCommand', () => ({
  resolveHeteroSpawnCommand: async () => ({ command: 'claude' }),
}));
vi.mock('../../api/client', () => ({
  getTrpcClient: async () => ({
    aiAgent: {
      heteroFinish: { mutate: mockHeteroFinishMutate },
      heteroIngest: { mutate: async () => ({ ack: true }) },
    },
  }),
}));
vi.mock('../../utils/OperationTokenRenewal', () => ({
  createOperationTokenRenewal: () => ({ active: true, stop: () => {} }),
}));
vi.mock('../../utils/traceStore', () => ({
  createLocalTraceStore: () => ({ write: async () => {} }),
}));

const rateLimitEvent = {
  data: {
    agentType: 'claude-code',
    clearEchoedContent: true,
    code: 'rate_limit',
    details: { kind: 'usage_limit' },
    error: "You've hit your 5-hour limit · resets 1am (Asia/Singapore)",
    message: "You've hit your 5-hour limit · resets 1am (Asia/Singapore)",
    rateLimitInfo: {
      rateLimitType: 'five_hour',
      resetsAt: 1_798_822_800,
      status: 'rejected',
    },
  },
  operationId: 'op-1',
  stepIndex: 1,
  timestamp: Date.now(),
  type: 'error',
};

const runExec = () => {
  const program = new Command();
  program.exitOverride();
  registerHeteroCommand(program);
  return program
    .parseAsync(
      [
        'hetero',
        'exec',
        '--type',
        'claude-code',
        '--prompt',
        'hi',
        '--topic',
        'topic-1',
        '--operation-id',
        'op-1',
      ],
      { from: 'user' },
    )
    .catch((error: Error) => error.message);
};

describe('hetero exec wind-down after a terminal error event', () => {
  beforeEach(() => {
    vi.stubEnv(HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV, '1');
    vi.stubEnv('LOBE_HETERO_TERMINAL_ERROR_STOP_GRACE_MS', '40');
    vi.stubEnv('LOBE_HETERO_TERMINAL_ERROR_KILL_GRACE_MS', '40');
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`__exit__${code}`);
    }) as any);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    mockHeteroFinishMutate.mockReset();
    mockHeteroFinishMutate.mockResolvedValue({ ack: true });
    mockSpawnAgent.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('sends SIGTERM to a lingering child after rate_limit, settles as error, and exits 1', async () => {
    let resolveExit!: (v: { code: number | null; signal: NodeJS.Signals | null }) => void;
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        resolveExit = resolve;
      },
    );
    const stderr = new PassThrough();
    const kill = vi.fn((signal?: NodeJS.Signals) => {
      if (signal === 'SIGTERM') {
        stderr.end();
        resolveExit({ code: null, signal: 'SIGTERM' });
      }
    });

    mockSpawnAgent.mockResolvedValue({
      events: {
        async *[Symbol.asyncIterator]() {
          yield rateLimitEvent;
          await exited;
        },
      },
      exit: exited,
      kill,
      pid: 23_456,
      stderr,
    });

    const exitCode = await runExec();

    expect(kill).toHaveBeenCalledWith('SIGTERM');
    expect(mockHeteroFinishMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          body: expect.objectContaining({
            agentType: 'claude-code',
            code: 'rate_limit',
            details: { kind: 'usage_limit' },
          }),
        }),
        result: 'error',
      }),
    );
    // Exits 1 rather than 143 so `device/agentRun` does not mistake the
    // self-initiated wind-down for an external SIGTERM leaving the op unsettled.
    expect(exitCode).toBe('__exit__1');
  });

  it('escalates from SIGTERM to SIGKILL when the lingering child ignores SIGTERM', async () => {
    let resolveExit!: (v: { code: number | null; signal: NodeJS.Signals | null }) => void;
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        resolveExit = resolve;
      },
    );
    const stderr = new PassThrough();
    const signals: Array<NodeJS.Signals | undefined> = [];
    const kill = vi.fn((signal?: NodeJS.Signals) => {
      signals.push(signal);
      if (signal === 'SIGKILL') {
        stderr.end();
        resolveExit({ code: null, signal: 'SIGKILL' });
      }
    });

    mockSpawnAgent.mockResolvedValue({
      events: {
        async *[Symbol.asyncIterator]() {
          yield rateLimitEvent;
          await exited;
        },
      },
      exit: exited,
      kill,
      pid: 23_457,
      stderr,
    });

    const exitCode = await runExec();

    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(mockHeteroFinishMutate).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'error' }),
    );
    expect(exitCode).toBe('__exit__1');
  });

  it('keeps SIGKILL escalation armed when leader exits on SIGTERM but a descendant still holds stdio open', async () => {
    let resolveExit!: (v: { code: number | null; signal: NodeJS.Signals | null }) => void;
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve) => {
        resolveExit = resolve;
      },
    );
    let releaseDescendant!: () => void;
    const descendantDone = new Promise<void>((resolve) => {
      releaseDescendant = resolve;
    });
    const stderr = new PassThrough();
    const signals: Array<NodeJS.Signals | undefined> = [];
    const kill = vi.fn((signal?: NodeJS.Signals) => {
      signals.push(signal);
      if (signal === 'SIGTERM') {
        // Leader exits on SIGTERM, but a descendant keeps stdout/stderr open.
        resolveExit({ code: null, signal: 'SIGTERM' });
      } else if (signal === 'SIGKILL') {
        stderr.end();
        releaseDescendant();
      }
    });

    mockSpawnAgent.mockResolvedValue({
      events: {
        async *[Symbol.asyncIterator]() {
          yield rateLimitEvent;
          await descendantDone;
        },
      },
      exit: exited,
      kill,
      pid: 23_459,
      stderr,
    });

    const exitCode = await runExec();

    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(mockHeteroFinishMutate).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'error' }),
    );
    expect(exitCode).toBe('__exit__1');
  });

  it('does not signal the child when it exits before the grace window', async () => {
    const stderr = new PassThrough();
    stderr.end();
    const kill = vi.fn();

    mockSpawnAgent.mockResolvedValue({
      events: {
        async *[Symbol.asyncIterator]() {
          yield rateLimitEvent;
        },
      },
      exit: Promise.resolve({ code: 0, signal: null }),
      kill,
      pid: 23_458,
      stderr,
    });

    const exitCode = await runExec();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(kill).not.toHaveBeenCalled();
    expect(mockHeteroFinishMutate).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'error' }),
    );
    expect(exitCode).toBe('__exit__1');
  });
});
