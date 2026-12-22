import { PassThrough } from 'node:stream';

import type * as HeteroSpawn from '@lobechat/heterogeneous-agents/spawn';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerHeteroCommand } from './index';

const { getTrpcClient, spawnAgent } = vi.hoisted(() => ({
  getTrpcClient: vi.fn(),
  spawnAgent: vi.fn(),
}));

vi.mock('@lobechat/heterogeneous-agents/spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof HeteroSpawn>()),
  spawnAgent,
}));
vi.mock('@lobechat/heterogeneous-agents/resolveCliCommand', () => ({
  resolveHeteroSpawnCommand: async () => ({ command: 'agent' }),
}));
vi.mock('../../api/client', () => ({ getTrpcClient }));

afterEach(() => {
  vi.restoreAllMocks();
  getTrpcClient.mockReset();
  spawnAgent.mockReset();
});

const resume = async (
  agent: string,
  events: unknown[],
  diagnostic = '',
  secondEvents: unknown[] = [],
  ingest = false,
) => {
  const ingested: Array<{ type?: string }> = [];
  if (ingest) {
    getTrpcClient.mockResolvedValue({
      aiAgent: {
        heteroFinish: { mutate: vi.fn().mockResolvedValue({}) },
        heteroHeartbeat: { mutate: vi.fn().mockResolvedValue({}) },
        heteroIngest: {
          mutate: vi
            .fn()
            .mockImplementation(async (input: { events: Array<{ type?: string }> }) => {
              ingested.push(...input.events);
              return { accepted: true };
            }),
        },
        refreshHeteroOperationToken: { mutate: vi.fn().mockResolvedValue({}) },
      },
      device: {
        reportHeteroRoutedAccount: { mutate: vi.fn().mockResolvedValue({}) },
      },
    });
  }
  const attempt = (code: number, output: unknown[], err: string) => ({
    events: output,
    exit: Promise.resolve({ code, signal: null }),
    kill: vi.fn(),
    stderr: new PassThrough().end(err),
  });
  spawnAgent
    .mockResolvedValueOnce(attempt(1, events, diagnostic))
    .mockResolvedValueOnce(attempt(0, secondEvents, ''));
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('test exit');
  });
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const program = new Command();
  registerHeteroCommand(program);
  const ingestArgs = ingest ? ['--topic', 'tpc_test', '--operation-id', 'op_test'] : [];
  await expect(
    program.parseAsync(
      [
        'hetero',
        'exec',
        '--type',
        agent,
        '--resume',
        'saved',
        '--prompt',
        'continue',
        ...ingestArgs,
      ],
      { from: 'user' },
    ),
  ).rejects.toThrow('test exit');
  return { exit, ingested };
};

describe('hetero exec resume safety', () => {
  it('retries a missing Antigravity session before any output and withholds Attempt 1 framing from server ingest', async () => {
    const { exit, ingested } = await resume(
      'antigravity',
      [
        { data: {}, type: 'visible_output_end' },
        {
          data: {
            agentType: 'antigravity',
            details: { kind: 'resume_thread_not_found', method: 'session/load' },
            message: 'Saved conversation unavailable',
          },
          type: 'error',
        },
      ],
      '',
      [{ data: { chunkType: 'text', content: 'fresh reply' }, type: 'stream_chunk' }],
      true,
    );
    expect(spawnAgent).toHaveBeenCalledTimes(2);
    expect(spawnAgent.mock.calls[1][0].resumeSessionId).toBeUndefined();
    expect(ingested.map((e) => e.type)).toEqual(['stream_chunk']);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('does not treat a prompt path error or stderr as a missing Antigravity session and still ingests visible_output_end', async () => {
    const message = 'ACP request failed (session/prompt): Path not found.';
    const { exit, ingested } = await resume(
      'antigravity',
      [
        { data: {}, type: 'visible_output_end' },
        {
          data: { agentType: 'antigravity', details: { method: 'session/prompt' }, message },
          type: 'error',
        },
      ],
      message,
      [],
      true,
    );
    expect(spawnAgent).toHaveBeenCalledOnce();
    expect(ingested.map((e) => e.type)).toEqual(['visible_output_end', 'error']);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('preserves context-overflow fallback for Antigravity before any output', async () => {
    const message = 'ACP request failed (session/prompt): Prompt is too long for model context.';
    const { exit } = await resume(
      'antigravity',
      [
        { data: {}, type: 'visible_output_end' },
        {
          data: { agentType: 'antigravity', details: { method: 'session/prompt' }, message },
          type: 'error',
        },
      ],
      message,
    );
    expect(spawnAgent).toHaveBeenCalledTimes(2);
    expect(spawnAgent.mock.calls[1][0].resumeSessionId).toBeUndefined();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it.each(['copilot', 'cursor', 'devin', 'droid', 'trae'])(
    'does not treat a prompt not-found error as a missing %s session',
    async (agent) => {
      const message = 'ACP request failed (session/prompt): Path not found.';
      const { exit } = await resume(
        agent,
        [
          {
            data: { agentType: agent, details: { method: 'session/prompt' }, message },
            type: 'error',
          },
        ],
        message,
      );
      expect(spawnAgent).toHaveBeenCalledOnce();
      expect(exit).toHaveBeenCalledWith(1);
    },
  );

  it.each(['copilot', 'cursor', 'devin', 'droid'])(
    'retries a classified missing %s ACP session before any output',
    async (agent) => {
      const { exit } = await resume(agent, [
        { data: {}, type: 'visible_output_end' },
        {
          data: {
            agentType: agent,
            details: { kind: 'resume_thread_not_found', method: 'session/load' },
            message: 'ACP request failed (session/load): Session not found',
          },
          type: 'error',
        },
      ]);
      expect(spawnAgent).toHaveBeenCalledTimes(2);
      expect(spawnAgent.mock.calls[1][0].resumeSessionId).toBeUndefined();
      expect(exit).toHaveBeenCalledWith(0);
    },
  );

  it('does not restart from stderr alone after a tool has run', async () => {
    const { exit } = await resume(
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
      const { exit } = await resume(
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
