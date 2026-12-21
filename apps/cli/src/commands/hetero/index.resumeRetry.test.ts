import { PassThrough } from 'node:stream';

import type * as HeteroSpawn from '@lobechat/heterogeneous-agents/spawn';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerHeteroCommand } from './index';

const { spawnAgent } = vi.hoisted(() => ({ spawnAgent: vi.fn() }));

vi.mock('@lobechat/heterogeneous-agents/spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof HeteroSpawn>()),
  spawnAgent,
}));
vi.mock('@lobechat/heterogeneous-agents/resolveCliCommand', () => ({
  resolveHeteroSpawnCommand: async () => ({ command: 'agent' }),
}));
vi.mock('../../api/client', () => ({ getTrpcClient: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  spawnAgent.mockReset();
});

const resume = async (agent: string, events: unknown[], diagnostic = '') => {
  const attempt = (code: number, output: unknown[], err: string) => ({
    events: output,
    exit: Promise.resolve({ code, signal: null }),
    kill: vi.fn(),
    stderr: new PassThrough().end(err),
  });
  spawnAgent
    .mockResolvedValueOnce(attempt(1, events, diagnostic))
    .mockResolvedValueOnce(attempt(0, [], ''));
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('test exit');
  });
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const program = new Command();
  registerHeteroCommand(program);
  await expect(
    program.parseAsync(
      ['hetero', 'exec', '--type', agent, '--resume', 'saved', '--prompt', 'continue'],
      { from: 'user' },
    ),
  ).rejects.toThrow('test exit');
  return exit;
};

describe('hetero exec resume safety', () => {
  it('retries a missing Antigravity session before any output', async () => {
    const exit = await resume('antigravity', [
      { data: {}, type: 'visible_output_end' },
      {
        data: {
          agentType: 'antigravity',
          details: { kind: 'session_not_found', method: 'session/load' },
          message: 'Saved conversation unavailable',
        },
        type: 'error',
      },
    ]);
    expect(spawnAgent).toHaveBeenCalledTimes(2);
    expect(spawnAgent.mock.calls[1][0].resumeSessionId).toBeUndefined();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('does not treat a prompt path error or stderr as a missing Antigravity session', async () => {
    const message = 'ACP request failed (session/prompt): Path not found.';
    const exit = await resume(
      'antigravity',
      [{ data: { agentType: 'antigravity', message }, type: 'error' }],
      message,
    );
    expect(spawnAgent).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('does not restart from stderr alone after a tool has run', async () => {
    const exit = await resume(
      'claude-code',
      [{ data: { content: 'done', toolCallId: 'tool' }, type: 'tool_result' }],
      'No conversation found with session ID saved',
    );
    expect(spawnAgent).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it.each(['stream_chunk', 'tool_start', 'tool_result'])(
    'never replays a run after %s',
    async (type) => {
      const message = 'No conversation found with session ID saved';
      const exit = await resume(
        'claude-code',
        [
          { data: { chunkType: 'text', content: 'started', toolCallId: 'tool' }, type },
          { data: { message }, type: 'error' },
        ],
        message,
      );
      expect(spawnAgent).toHaveBeenCalledOnce();
      expect(exit).toHaveBeenCalledWith(1);
    },
  );
});
