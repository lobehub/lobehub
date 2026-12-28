import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../../utils/logger';
import { registerOpInspectCommand } from './inspect';
import { registerOpReplayCommand } from './replay';
import { resolveTraceTarget } from './selection';

const mocks = vi.hoisted(() => ({ find: vi.fn(), read: vi.fn(), full: vi.fn(), chat: vi.fn() }));
vi.mock('../../../api/client', () => ({
  getTrpcClient: async () => ({
    agentTrace: { operationsByMessage: { query: mocks.find }, getTraceStep: { query: mocks.read } },
  }),
}));
vi.mock('../../../api/fetch', () => ({ cliFetch: mocks.chat }));
vi.mock('../../../api/http', () => ({
  getAuthInfo: async () => ({ headers: {}, serverUrl: 'http://localhost:3010' }),
}));
vi.mock('./snapshot', () => ({ resolveSnapshotOrExit: mocks.full }));

const operationId = 'op_1798459200000_agt_a_tpc_b_go_' + 'c'.repeat(32);
it('looks past the first page and rejects repeated cursors', async () => {
  mocks.find
    .mockResolvedValueOnce({ data: [{ operationId: 'op_1' }], nextCursor: 'op_1' })
    .mockResolvedValueOnce({ data: [{ operationId }] });
  await expect(resolveTraceTarget('msg_pages', operationId)).resolves.toBe(operationId);
  expect(mocks.find).toHaveBeenLastCalledWith({ messageId: 'msg_pages', cursor: 'op_1' });
  mocks.find
    .mockResolvedValueOnce({ data: [], nextCursor: 'loop' })
    .mockResolvedValueOnce({ data: [], nextCursor: 'loop' });
  await expect(resolveTraceTarget('msg_pages')).rejects.toThrow('Repeated');
});
const tools = [{ type: 'function', function: { name: 'readFile' } }];
const step = (stepIndex: number) => ({
  stepIndex,
  stepType: 'call_llm',
  loop: { provider: 'openai', model: 'recorded-model' },
  contextEngine: {
    input: { tools, temperature: 0 },
    output: [{ role: 'system', content: 'hello' + stepIndex }],
  },
});

const run = async (...args: string[]) => {
  const program = new Command();
  registerOpInspectCommand(program);
  registerOpReplayCommand(program);
  await program.parseAsync(args, { from: 'user' });
};
let output: string[];
beforeEach(() => {
  output = [];
  vi.spyOn(console, 'log').mockImplementation((line) => output.push(line));
  mocks.read.mockImplementation(async ({ stepIndex, compareTo }) => ({
    data: {
      operationId,
      step: step(stepIndex),
      comparison: compareTo === undefined ? undefined : step(compareTo),
    },
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  mocks.full.mockReset();
});

describe('traces of the previous engine', () => {
  const legacy = 'op_1_agt_a_tpc_b_c';

  it.each([
    ['inspect', '--diff', '1'],
    ['inspect', '--step', '-1'],
    ['replay', '--all-steps', '--step', '1'],
  ])(
    'looks for the snapshot before it checks the options of %s %s %s',
    async (command, ...args) => {
      mocks.full.mockRejectedValue(new Error('No snapshot found'));
      await expect(run(command, legacy, ...args)).rejects.toThrow('No snapshot found');
    },
  );

  it('accepts a step the way it always did', async () => {
    mocks.full.mockResolvedValue({
      model: 'm',
      operationId: legacy,
      provider: 'openai',
      steps: [{ ...step(1), loop: undefined }],
    });
    mocks.chat.mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { content: 'done' } }],
        usage: { completion_tokens: 1, prompt_tokens: 5, total_tokens: 6 },
      }),
    );
    await run('replay', legacy, '--step', '1.5');
    expect(output.join('\n')).toContain('in 5  out 1');
    expect(output.join('\n')).not.toContain('total 6');
  });
});

describe('selected Go trace steps', () => {
  it.each(['-1', 'x'])('refuses step %s without a request', async (value) => {
    const report = vi.spyOn(log, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    await expect(run('inspect', operationId, '--step', value)).rejects.toThrow('exit 1');
    expect(report).toHaveBeenCalledWith('Expected a non-negative step index.');
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('resolves an unambiguous message to one authorized inspection, without issuing a model call', async () => {
    mocks.find.mockResolvedValueOnce({ data: [{ operationId }, { operationId }] });
    await run('inspect', 'msg_source', '--step', '0', '--json');
    expect(mocks.find).toHaveBeenCalledWith({ messageId: 'msg_source' });
    expect(mocks.read).toHaveBeenCalledWith({ operationId, stepIndex: 0, compareTo: undefined });
    expect(mocks.chat).not.toHaveBeenCalled();
    expect(mocks.full).not.toHaveBeenCalled();
  });

  it.each(['inspect', 'replay'])(
    'requires an authorized selection for %s with overlapping runs',
    async (command) => {
      mocks.find.mockResolvedValue({ data: [{ operationId }, { operationId: 'op_other' }] });
      await expect(run(command, 'msg_pair', '--step', '1')).rejects.toThrow(/Choose --operation/);
      await expect(
        run(command, 'msg_pair', '--operation', 'op_missing', '--step', '1'),
      ).rejects.toThrow(/does not match/);
      mocks.find.mockResolvedValueOnce({ data: [] });
      await expect(run(command, 'msg_denied', '--step', '1')).rejects.toThrow(
        /No visible operations/,
      );
      expect(mocks.read).not.toHaveBeenCalled();
      expect(mocks.chat).not.toHaveBeenCalled();
      expect(mocks.full).not.toHaveBeenCalled();
    },
  );

  it('replays a selected message step without a whole download or executing the new tool call', async () => {
    mocks.find.mockResolvedValueOnce({ data: [{ operationId }, { operationId: 'op_other' }] });
    mocks.chat.mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: 'call', type: 'function', function: { name: 'readFile', arguments: '{}' } },
              ],
            },
          },
        ],
      }),
    );
    await run('replay', 'msg_pair', '--operation', operationId, '--step', '2', '--json');
    expect(mocks.read).toHaveBeenCalledWith({ operationId, stepIndex: 2 });
    expect(mocks.chat).toHaveBeenCalledOnce();
    expect(mocks.full).not.toHaveBeenCalled();
    expect(output[0]).toContain('readFile');
  });

  it.each([['--step', '0'], []])(
    'uses the frozen route after a model change in a local export (%s)',
    async (...selection) => {
      const selected = {
        ...step(0),
        loop: { ...step(0).loop, schema: 'loop.trace.v1', inputSource: 'adapter' },
      };
      mocks.full.mockResolvedValueOnce({
        operationId,
        model: 'changed',
        provider: 'wrong',
        steps: [selected],
      });
      mocks.chat.mockResolvedValueOnce(Response.json({ choices: [] }));
      await run('replay', 'file.json', ...selection, '--json');
      expect(mocks.chat.mock.calls[0][0]).toBe('http://localhost:3010/webapi/chat/openai');
      expect(JSON.parse(mocks.chat.mock.calls[0][1].body).model).toBe('recorded-model');
    },
  );

  it('does not send any model calls for an incomplete multi-step request', async () => {
    const gap = {
      stepIndex: 1,
      stepType: 'call_llm',
      loop: { schema: 'loop.trace.v1', inputSource: 'missing' },
    };
    mocks.full.mockResolvedValueOnce({
      operationId,
      model: 'recorded-model',
      provider: 'openai',
      steps: [step(0), gap],
    });
    await expect(
      run('replay', 'file.json', '--all-steps', '--model', 'openai/model', '--json'),
    ).rejects.toThrow('frozen model request');
    expect(mocks.chat).not.toHaveBeenCalled();
  });

  it('uses a single authorized read for step zero, including implicit tool lookup', async () => {
    await run('inspect', operationId, '--payload-tools', '--json');
    expect(mocks.read).toHaveBeenCalledWith({ operationId, stepIndex: 0, compareTo: undefined });
    expect(mocks.full).not.toHaveBeenCalled();
    expect(JSON.parse(output[0])).toEqual({ payloadTools: tools });
  });

  it('compares both steps in one publication and never requests the archive', async () => {
    await run('inspect', operationId, '--step', '421', '--diff', '0', '--system-role');
    expect(mocks.read).toHaveBeenCalledOnce();
    expect(mocks.read).toHaveBeenCalledWith({ operationId, stepIndex: 421, compareTo: 0 });
    expect(mocks.full).not.toHaveBeenCalled();
    expect(output[0]).toContain('hello421');
    expect(output[0]).toContain('hello0');
  });

  it.each(['FORBIDDEN', 'NOT_FOUND', 'INTERNAL_SERVER_ERROR'])(
    'never downloads another version after %s',
    async (code) => {
      mocks.read.mockRejectedValueOnce(new Error(code));
      await expect(run('inspect', operationId, '--step', '2')).rejects.toThrow(code);
      expect(mocks.full).not.toHaveBeenCalled();
    },
  );

  it('rejects a mismatched publication instead of displaying its step', async () => {
    mocks.read.mockResolvedValueOnce({ data: { operationId, step: step(2) } });
    await expect(run('inspect', operationId, '--step', '3')).rejects.toThrow(/Unexpected step/);
    expect(mocks.full).not.toHaveBeenCalled();
  });

  it.each(['prior.json', 'op_1_agt_a_tpc_b_c', 'latest'])(
    'retains existing loading for %s',
    async (target) => {
      mocks.full.mockResolvedValueOnce({ steps: [step(0)] });
      await run('inspect', target, '--step', '0', '--json');
      expect(mocks.read).not.toHaveBeenCalled();
      expect(mocks.full).toHaveBeenCalledWith(target);
    },
  );

  it('still resolves the complete snapshot for a full export', async () => {
    mocks.full.mockResolvedValueOnce({ operationId, steps: [step(0)] });
    await run('inspect', operationId, '--json');
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.full).toHaveBeenCalledWith(operationId);
  });

  it('replays only the selected call with its own model, tools and parameters', async () => {
    mocks.chat.mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: 'done' } }] }),
    );
    await run('replay', operationId, '--step', '499', '--json');
    expect(mocks.read).toHaveBeenCalledWith({ operationId, stepIndex: 499 });
    expect(mocks.full).not.toHaveBeenCalled();
    expect(mocks.chat).toHaveBeenCalledOnce();
    expect(JSON.parse(mocks.chat.mock.calls[0][1].body)).toMatchObject({
      model: 'recorded-model',
      tools,
      temperature: 0,
      messages: [{ role: 'system', content: 'hello499' }],
    });
    expect(JSON.parse(output[0])).toMatchObject({
      operationId,
      originalModel: 'recorded-model',
      stepIndex: 499,
    });
  });
});
