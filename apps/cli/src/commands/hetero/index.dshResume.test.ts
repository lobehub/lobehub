import type * as HeteroSpawn from '@lobechat/heterogeneous-agents/spawn';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerHeteroCommand } from './index';

const { getTrpcClient, spawnDsh } = vi.hoisted(() => ({
  getTrpcClient: vi.fn(),
  spawnDsh: vi.fn(),
}));

vi.mock('@lobechat/heterogeneous-agents/spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof HeteroSpawn>()),
  resolveDshSpawnCommand: async () => ({ command: 'dsh' }),
  spawnDshAcpSession: spawnDsh,
}));
vi.mock('../../api/client', () => ({ getTrpcClient }));

const LOST = 'ACP request failed (session/resume): Invalid params: session is not resumable: saved';
const errorEvent = (message: string, details: Record<string, unknown>) => ({
  data: { details, message },
  type: 'error',
});
const lostSession = [
  { data: {}, type: 'visible_output_end' },
  errorEvent(LOST, { kind: 'resume_thread_not_found', method: 'session/resume' }),
];
const text = (content: string) => ({ data: { chunkType: 'text', content }, type: 'stream_chunk' });

/** One harness turn; it throws after an error event, as the real handle does. */
const turn = (events: Array<{ data: any; type: string }>, sessionId?: string) => ({
  dispose: vi.fn().mockResolvedValue(undefined),
  prompt: vi.fn(async function* (_text: string) {
    yield* events;
    const failed = events.find((event) => event.type === 'error');
    if (failed) throw new Error(failed.data.message);
  }),
  sessionId,
});

const run = async (...turns: ReturnType<typeof turn>[]) => {
  const ingested: Array<{ data: any; type: string }> = [];
  const finish = vi.fn().mockResolvedValue({});
  getTrpcClient.mockResolvedValue({
    aiAgent: {
      heteroFinish: { mutate: finish },
      heteroHeartbeat: { mutate: vi.fn().mockResolvedValue({}) },
      heteroIngest: {
        mutate: vi.fn(async (input: { events: typeof ingested }) => {
          ingested.push(...input.events);
          return { accepted: true };
        }),
      },
      refreshHeteroOperationToken: { mutate: vi.fn().mockResolvedValue({}) },
    },
    device: { reportHeteroRoutedAccount: { mutate: vi.fn().mockResolvedValue({}) } },
  });
  for (const item of turns) spawnDsh.mockReturnValueOnce(item);
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('test exit');
  });
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const program = new Command();
  registerHeteroCommand(program);
  await expect(
    program.parseAsync(
      [
        'hetero',
        'exec',
        '--type',
        'deepseek-harness',
        '--resume',
        'saved',
        '--prompt',
        'go on',
      ].concat(['--topic', 'tpc_test', '--operation-id', 'op_test']),
      { from: 'user' },
    ),
  ).rejects.toThrow('test exit');
  return { exit, finish, ingested };
};

describe('hetero exec, DeepSeek Harness session that can no longer be resumed', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    getTrpcClient.mockReset();
    spawnDsh.mockReset();
  });

  it('answers in a new session and binds it, without showing the failure', async () => {
    const lost = turn(lostSession);
    const fresh = turn([text('fresh reply')], 'dsh-new');

    const { exit, finish, ingested } = await run(lost, fresh);

    expect(spawnDsh.mock.calls.map(([options]) => options.resumeSessionId)).toEqual([
      'saved',
      undefined,
    ]);
    expect(lost.dispose).toHaveBeenCalled();
    expect(ingested.map((event) => event.type)).toEqual(['stream_chunk']);
    expect(finish).toHaveBeenCalledWith(
      expect.objectContaining({
        resumeSessionInvalidated: true,
        result: 'success',
        sessionId: 'dsh-new',
      }),
    );
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('forgets the lost session even when the new one fails too', async () => {
    const { finish } = await run(
      turn(lostSession),
      turn([errorEvent('no API key', { method: 'session/prompt' })]),
    );

    expect(finish).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({ message: 'no API key' }),
        resumeSessionInvalidated: true,
        result: 'error',
        sessionId: undefined,
      }),
    );
  });

  it.each([
    {
      events: [errorEvent('session is already active: saved', { method: 'session/resume' })],
      name: 'another process holds the session',
    },
    { events: [text('half a reply'), ...lostSession], name: 'the agent already answered' },
  ])('does not start over when $name', async ({ events }) => {
    const { finish } = await run(turn(events));

    expect(spawnDsh).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'error', sessionId: 'saved' }),
    );
  });
});
