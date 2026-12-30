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

/**
 * The runtime end `spawnAgent` reports when Claude Code stops its own turn:
 * the user rejected a tool approval with "reject and interrupt", so the result
 * line carries `is_error: true` + `terminal_reason: 'aborted_tools'` and the
 * process exits 1 (Claude Code 2.1.332).
 */
const selfInterruptedEnd = {
  data: {
    kind: 'aborted',
    reason: 'interrupted',
    terminalReason: 'aborted_tools',
    transport: 'cli-live',
  },
  operationId: 'op-1',
  stepIndex: 1,
  timestamp: 2,
  type: 'agent_runtime_end',
};

const fakeAgent = (events: any[], exit: { code: number | null; signal: NodeJS.Signals | null }) => {
  const stderr = new PassThrough();
  stderr.end();
  return {
    events: {
      [Symbol.asyncIterator]: () => {
        let index = 0;
        return {
          next: async () =>
            index < events.length
              ? { done: false, value: events[index++] }
              : { done: true, value: undefined },
        };
      },
    } as AsyncIterable<any>,
    exit: Promise.resolve(exit),
    kill: vi.fn(),
    pid: 12_345,
    stderr,
  };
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
        '--render',
        'none',
      ],
      { from: 'user' },
    )
    .catch((error: Error) => error.message);
};

describe('hetero exec when the agent stops its own turn', () => {
  beforeEach(() => {
    vi.stubEnv(HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV, '1');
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

  it('finishes a rejected tool approval as interrupted, not failed', async () => {
    mockSpawnAgent.mockResolvedValue(fakeAgent([selfInterruptedEnd], { code: 1, signal: null }));

    const exit = await runExec();

    expect(mockHeteroFinishMutate).toHaveBeenCalledTimes(1);
    expect(mockHeteroFinishMutate).toHaveBeenCalledWith(
      expect.objectContaining({ error: undefined, result: 'interrupted' }),
    );
    expect(exit).toBe('__exit__0');
  });

  it('falls back to error on a server that predates the interrupted result', async () => {
    mockSpawnAgent.mockResolvedValue(fakeAgent([selfInterruptedEnd], { code: 1, signal: null }));
    mockHeteroFinishMutate.mockImplementation(async ({ result }) => {
      if (result === 'interrupted')
        throw Object.assign(new Error('invalid'), { data: { code: 'BAD_REQUEST' } });
      return { ack: true };
    });

    const exit = await runExec();

    expect(mockHeteroFinishMutate.mock.calls.map(([receipt]) => receipt.result)).toEqual([
      'interrupted',
      'error',
    ]);
    expect(exit).toBe('__exit__0');
  });

  it('still fails a run that crashed after its turn was interrupted', async () => {
    mockSpawnAgent.mockResolvedValue(
      fakeAgent(
        [
          selfInterruptedEnd,
          {
            data: { message: 'Claude Code crashed' },
            operationId: 'op-1',
            stepIndex: 1,
            timestamp: 3,
            type: 'error',
          },
        ],
        { code: 1, signal: null },
      ),
    );

    const exit = await runExec();

    expect(mockHeteroFinishMutate).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'error' }),
    );
    expect(exit).toBe('__exit__1');
  });

  it('still fails a Codex turn lost to an app-server transport crash', async () => {
    // Codex ends a turn its app-server connection dropped with a bare
    // interrupted runtime end (no `kind: 'aborted'`) and exits 1 on purpose.
    mockSpawnAgent.mockResolvedValue(
      fakeAgent(
        [
          {
            data: { reason: 'interrupted' },
            operationId: 'op-1',
            stepIndex: 1,
            timestamp: 2,
            type: 'agent_runtime_end',
          },
        ],
        { code: 1, signal: null },
      ),
    );

    const exit = await runExec();

    expect(mockHeteroFinishMutate).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'error' }),
    );
    expect(exit).toBe('__exit__1');
  });

  it('still fails a non-zero exit with no interrupted end', async () => {
    mockSpawnAgent.mockResolvedValue(fakeAgent([], { code: 1, signal: null }));

    const exit = await runExec();

    expect(mockHeteroFinishMutate).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'error' }),
    );
    expect(exit).toBe('__exit__1');
  });
});
