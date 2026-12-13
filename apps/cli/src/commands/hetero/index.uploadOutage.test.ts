import { PassThrough } from 'node:stream';

import { HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV } from '@lobechat/heterogeneous-agents/protocol';
import type * as HeteroSpawn from '@lobechat/heterogeneous-agents/spawn';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerHeteroCommand } from './index';

const { mockHeteroFinishMutate, mockHeteroIngestMutate, mockSpawnAgent } = vi.hoisted(() => ({
  mockHeteroFinishMutate: vi.fn(),
  mockHeteroIngestMutate: vi.fn(),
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
      heteroIngest: { mutate: mockHeteroIngestMutate },
    },
  }),
}));
vi.mock('../../utils/OperationTokenRenewal', () => ({
  createOperationTokenRenewal: () => ({ active: true, stop: () => {} }),
}));
vi.mock('../../utils/traceStore', () => ({
  createLocalTraceStore: () => ({ write: async () => {} }),
}));

const finishedAgent = () => {
  const stderr = new PassThrough();
  stderr.end();
  const events = [
    {
      data: { reason: 'success' },
      operationId: 'op-1',
      stepIndex: 0,
      timestamp: 1,
      type: 'agent_runtime_end',
    },
  ];
  return {
    events: (async function* () {
      yield* events;
    })(),
    exit: Promise.resolve({ code: 0, signal: null }),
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

/**
 * The edge answers with its HTML error page while cloud pods fail readiness;
 * the tRPC client surfaces it as `Unexpected token '<'`. The upload used to
 * give up after ~16s and that parse error became the finished run's error card.
 */
describe('hetero exec when a server outage swallows the finished run upload', () => {
  beforeEach(() => {
    vi.stubEnv(HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV, '1');
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`__exit__${code}`);
    }) as any);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    mockHeteroFinishMutate.mockReset();
    mockHeteroFinishMutate.mockResolvedValue({ ack: true });
    mockHeteroIngestMutate.mockReset();
    mockSpawnAgent.mockReset();
    mockSpawnAgent.mockResolvedValue(finishedAgent());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('retries for minutes, then says the agent finished and only the upload was lost', async () => {
    // Hold the first upload until the clock is faked, so every retry wait runs
    // on fake time while the setup before it runs for real.
    let clockFaked!: () => void;
    const fakeClock = new Promise<void>((resolve) => (clockFaked = resolve));
    mockHeteroIngestMutate.mockImplementation(async () => {
      await fakeClock;
      throw new SyntaxError(`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`);
    });

    const run = runExec();
    await vi.waitFor(() => expect(mockHeteroIngestMutate).toHaveBeenCalled());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    clockFaked();
    let settled = false;
    void run.finally(() => (settled = true));
    for (let i = 0; i < 400 && !settled; i++) await vi.advanceTimersByTimeAsync(1000);
    const exit = await run;

    // Waited out the outage instead of giving up after the ~16s schedule.
    expect(mockHeteroIngestMutate.mock.calls.length).toBeGreaterThan(6);
    const finish = mockHeteroFinishMutate.mock.calls[0][0];
    expect(finish.result).toBe('error');
    expect(finish.error.message).toContain(
      'The agent finished, but its output could not be uploaded',
    );
    expect(finish.error.message).toContain('Retry');
    expect(finish.error.message).not.toContain('DOCTYPE');
    expect(exit).toBe('__exit__1');
  });
});
