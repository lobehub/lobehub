import { setTimeout as delay } from 'node:timers/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TrpcClient } from '../../api/client';
import { log } from '../../utils/logger';
import { followTurn } from './followTurn';

const mocks = vi.hoisted(() => ({
  disconnect: vi.fn(),
  listeners: new Map<string, (event?: unknown) => void>(),
  options: vi.fn(),
  read: vi.fn(),
  unsubscribe: vi.fn(),
}));
vi.mock('node:timers/promises', { spy: true });
vi.mock('../../api/goAgentRuntime', async (original) => ({
  ...(await original<object>()),
  readTurnView: mocks.read,
}));
vi.mock('@lobechat/agent-gateway-client', async (original) => ({
  ...(await original<object>()),
  GatewayMuxClient: class {
    constructor(options: unknown) {
      mocks.options(options);
    }
    disconnect = mocks.disconnect;
    on = (name: string, cb: (event?: unknown) => void) => mocks.listeners.set(name, cb);
    subscribe = () => {
      const subscription = {
        active: true,
        on: this.on,
        unsubscribe: () => {
          subscription.active = false;
          mocks.unsubscribe();
        },
      };
      return subscription;
    };
  },
}));

const client = {
  config: {
    getGlobalConfig: {
      query: vi.fn(async () => ({
        serverConfig: { goAgentGatewayUrl: 'https://new.example.com' },
      })),
    },
  },
  goAgentRuntime: { ticket: { query: vi.fn(async () => ({ token: 'ticket' })) } },
};
const follow = (signal?: AbortSignal) =>
  followTurn(client as unknown as TrpcClient, 'op', { json: true, signal });
const view = {
  historyRev: 2,
  messageId: 'msg',
  operationId: 'op',
  openCalls: [],
  status: 'running',
  text: '',
};
const chunk = (content: string, textOffset: number) => ({
  data: { chunkType: 'text', content, messageId: 'msg', textOffset },
  operationId: 'op',
  type: 'stream_chunk',
});
let output: string[] = [];
beforeEach(() => {
  output = [];
  vi.spyOn(console, 'log').mockImplementation((line) => output.push(line));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.mocked(delay).mockReset();
  mocks.listeners.clear();
  mocks.read.mockReset();
});

describe('followTurn', () => {
  it('does not dial an already committed turn and projects the final result for replay', async () => {
    mocks.read.mockResolvedValue({ ...view, status: 'done', text: 'answer' });
    expect(await follow()).toEqual({ kind: 'completed', status: 'done' });
    expect(mocks.options).not.toHaveBeenCalled();
    expect(
      JSON.parse(output[0]).map((e: any) => [e.type, e.data.content ?? e.data.reason]),
    ).toEqual([
      ['stream_chunk', 'answer'],
      ['agent_runtime_end', 'done'],
    ]);
  });

  it('replays UTF-8 offsets once, repairs a gap and closes after host confirmation', async () => {
    mocks.read
      .mockResolvedValueOnce({ ...view, text: '试' })
      .mockResolvedValueOnce({ ...view, status: 'done', text: '试中！' });
    const following = follow();
    await vi.waitFor(() => expect(mocks.listeners.has('agent_event')).toBe(true));
    const options = mocks.options.mock.calls[0][0];
    expect(options.gatewayUrl).toBe('https://new.example.com');
    expect(await options.getToken()).toBe('ticket');
    expect(client.goAgentRuntime.ticket.query).toHaveBeenCalledWith('op', expect.anything());
    const send = mocks.listeners.get('agent_event')!;
    send(chunk('试', 0));
    send(chunk('中', 3));
    send({ ...chunk('other', 6), operationId: 'other' });
    send(chunk('omitted', 9));
    send({ operationId: 'op', type: 'agent_runtime_end', data: { reason: 'error' } });
    expect(await following).toEqual({ kind: 'completed', status: 'done' });
    expect(
      JSON.parse(output[0])
        .map((e: any) => e.data.content)
        .join(''),
    ).toBe('试中！');
    expect(mocks.unsubscribe).toHaveBeenCalledOnce();
    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });

  it('gives up a live connection when the caller stops waiting', async () => {
    const controller = new AbortController();
    mocks.read.mockResolvedValue(view);
    const waiting = follow(controller.signal);
    await vi.waitFor(() => expect(mocks.listeners.has('agent_event')).toBe(true));
    const [ms, , options] = vi.mocked(delay).mock.calls.at(-1)!;
    expect(ms).toBe(10_000);
    expect(options?.signal?.aborted).toBe(false);
    controller.abort();
    expect(options?.signal?.aborted).toBe(true);
    expect(await waiting).toEqual({ kind: 'unknown' });
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });

  it('stops at a question without opening the gateway, and tells it from cancellation', async () => {
    mocks.read
      .mockResolvedValueOnce({ ...view, status: 'waiting_for_human' })
      .mockResolvedValueOnce({ ...view, status: 'interrupted' });
    expect(await follow()).toEqual({ kind: 'waiting_for_human', status: 'waiting_for_human' });
    expect(delay).not.toHaveBeenCalled();
    expect(mocks.options).not.toHaveBeenCalled();
    expect((await follow()).kind).toBe('interrupted');
  });

  it('reports a run the platform gave up as failed instead of waiting for it', async () => {
    mocks.read.mockResolvedValue({ ...view, status: 'abandoned' });
    expect(await follow(AbortSignal.timeout(1000))).toEqual({
      kind: 'failed',
      status: 'abandoned',
    });
    expect(mocks.options).not.toHaveBeenCalled();
  });

  it('switches model requests on the same message and retains public events exactly once', async () => {
    mocks.read
      .mockResolvedValueOnce({ ...view, llmCallId: 'a', text: 'first' })
      .mockResolvedValueOnce({ ...view, llmCallId: 'b', status: 'done', text: '新答案' });
    const following = follow();
    await vi.waitFor(() => expect(mocks.listeners.has('agent_event')).toBe(true));
    const send = (type: string, data: unknown) =>
      mocks.listeners.get('agent_event')!({ type, data, operationId: 'op' });
    // The gateway did not keep the start of the first one.
    mocks.listeners.get('resume_complete')!({ gap: true });
    send('stream_start', { llmCallId: 'b', assistantMessage: { id: 'msg' } });
    send('stream_chunk', { ...chunk('新答', 0).data, llmCallId: 'b' });
    send('stream_chunk', { ...chunk('答案', 3).data, llmCallId: 'b' });
    send('stream_chunk', { ...chunk('stale', 5).data, llmCallId: 'a' });
    send('stream_chunk', {
      llmCallId: 'b',
      messageId: 'msg',
      chunkType: 'reasoning',
      reasoning: 'summary',
    });
    send('stream_end', { llmCallId: 'b', messageId: 'msg' });
    send('tool_start', { toolCallId: 'call' });
    send('tool_end', { toolCallId: 'call' });
    send('llm_execute', { privateInput: 'secret' });
    send('agent_runtime_end', { reason: 'hint' });
    expect(await following).toEqual({ kind: 'completed', status: 'done' });
    const events = JSON.parse(output[0]);
    expect(events.map((e: any) => e.type)).toEqual([
      'stream_chunk',
      'stream_start',
      'stream_chunk',
      'stream_chunk',
      'stream_chunk',
      'stream_end',
      'tool_start',
      'tool_end',
      'agent_runtime_end',
    ]);
    expect(events[2].data).toMatchObject({
      content: '新答',
      replace: true,
      textOffset: 0,
      llmCallId: 'b',
    });
    expect(events[3].data).toMatchObject({ content: '案', textOffset: 6 });
    expect(events[4].data.reasoning).toBe('summary');
    expect(events.at(-1).data.reason).toBe('done');
  });

  it('stays with the request of the snapshot while an earlier one is replayed', async () => {
    mocks.read
      .mockResolvedValueOnce({ ...view, llmCallId: 'b', text: 'new' })
      .mockResolvedValueOnce({ ...view, llmCallId: 'b', status: 'done', text: 'new answer.' });
    const following = follow();
    await vi.waitFor(() => expect(mocks.listeners.has('agent_event')).toBe(true));
    const send = (type: string, data: object, llmCallId: string) =>
      mocks.listeners.get('agent_event')!({
        data: { ...data, llmCallId },
        operationId: 'op',
        type,
      });
    const begin = { assistantMessage: { id: 'msg' } };
    send('stream_start', begin, 'a');
    send('stream_chunk', chunk('old', 0).data, 'a');
    send('stream_start', begin, 'b');
    send('stream_chunk', chunk('new', 0).data, 'b');
    send('stream_chunk', chunk(' answer', 3).data, 'b');
    mocks.listeners.get('resume_complete')!({ gap: false });
    await following;
    const events = JSON.parse(output[0]);
    expect(events.map((e: any) => [e.data.llmCallId, e.data.content])).toEqual([
      ['b', 'new'],
      ['b', undefined],
      ['b', ' answer'],
      ['b', '.'],
      [undefined, undefined],
    ]);
  });

  it('prints a tool call once while its arguments arrive', async () => {
    mocks.read
      .mockResolvedValueOnce(view)
      .mockResolvedValueOnce({ ...view, status: 'done', text: '' });
    const toolCall = vi.spyOn(log, 'toolCall').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const following = followTurn(client as unknown as TrpcClient, 'op');
    await vi.waitFor(() => expect(mocks.listeners.has('agent_event')).toBe(true));
    const send = (type: string, data: object = {}) =>
      mocks.listeners.get('agent_event')!({ data, operationId: 'op', type });
    const calling = (args: string) =>
      send('stream_chunk', {
        chunkType: 'tools_calling',
        messageId: 'msg',
        toolsCalling: [{ apiName: 'search', arguments: args, id: 'call_0' }],
      });
    calling('{"q');
    calling('{"query":"a"}');
    expect(toolCall).toHaveBeenCalledExactlyOnceWith('search', 'call_0');
    // Some providers number the calls of every answer anew.
    send('stream_end');
    calling('{"query":"b"}');
    expect(toolCall).toHaveBeenCalledTimes(2);
    send('agent_runtime_end');
    await following;
  });

  it('does not emit blank JSONL lines when a snapshot supersedes a request with the same prefix', async () => {
    mocks.read
      .mockResolvedValueOnce({ ...view, llmCallId: 'a', text: 'answer' })
      .mockResolvedValueOnce({ ...view, llmCallId: 'b', text: 'answer!', status: 'done' });
    const following = followTurn(client as unknown as TrpcClient, 'op', { jsonl: true });
    await vi.waitFor(() => expect(mocks.listeners.has('agent_event')).toBe(true));
    mocks.listeners.get('agent_event')!({ operationId: 'op', type: 'agent_runtime_end' });
    await following;
    expect(output.map((line) => JSON.parse(line))[1].data).toMatchObject({
      replace: true,
      llmCallId: 'b',
      content: 'answer!',
      textOffset: 0,
    });
  });

  it('reads the view more often once the gateway cannot be used', async () => {
    const controller = new AbortController();
    mocks.read.mockResolvedValue(view);
    const waiting = follow(controller.signal);
    await vi.waitFor(() => expect(vi.mocked(delay).mock.calls.at(-1)?.[0]).toBe(10_000));
    mocks.listeners.get('unavailable')!('no usable connection after 3 attempts');
    await vi.waitFor(() => expect(vi.mocked(delay).mock.calls.at(-1)?.[0]).toBe(2000));
    controller.abort();
    await waiting;
  });

  it('uses bounded recovery if a view cannot be read', async () => {
    vi.mocked(delay).mockResolvedValue(undefined);
    mocks.read.mockRejectedValue(new Error('unavailable'));
    expect((await follow()).kind).toBe('unknown');
    expect(vi.mocked(delay).mock.calls.map(([ms]) => ms)).toEqual([2000, 2000]);
    expect(mocks.read).toHaveBeenCalledTimes(3);
  });
});
