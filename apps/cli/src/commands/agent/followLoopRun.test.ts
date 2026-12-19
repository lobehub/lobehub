import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TrpcClient } from '../../api/client';
import { followLoopRun } from './followLoopRun';

const mocks = vi.hoisted(() => ({
  disconnect: vi.fn(),
  listeners: new Map<string, (event?: unknown) => void>(),
  options: vi.fn(),
  read: vi.fn(),
  unsubscribe: vi.fn(),
}));
vi.mock('../../api/agentLoop', () => ({ readLoopView: mocks.read }));
vi.mock('@lobechat/agent-gateway-client', () => ({
  GatewayMuxClient: class {
    constructor(options: unknown) {
      mocks.options(options);
    }
    disconnect = mocks.disconnect;
    on = vi.fn();
    subscribe = () => ({
      active: true,
      on: (name: string, cb: (event?: unknown) => void) => mocks.listeners.set(name, cb),
      unsubscribe: mocks.unsubscribe,
    });
  },
}));

const client = {
  aiAgent: { issueGatewayUserToken: { query: vi.fn(async () => ({ token: 'ticket' })) } },
  config: {
    getGlobalConfig: {
      query: vi.fn(async () => ({
        serverConfig: { goAgentGatewayUrl: 'https://new.example.com' },
      })),
    },
  },
};
const follow = (signal?: AbortSignal) =>
  followLoopRun(client as unknown as TrpcClient, 'op', { json: true, signal });
const view = {
  historyRev: 2,
  messageId: 'msg',
  operationId: 'op',
  pendingActions: [],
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
  vi.useRealTimers();
  mocks.listeners.clear();
  mocks.read.mockReset();
});

describe('followLoopRun', () => {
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
    await options.getToken();
    expect(client.aiAgent.issueGatewayUserToken.query).toHaveBeenCalledWith(
      { engine: 'go-v1', operationId: 'op' },
      expect.anything(),
    );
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
    controller.abort();
    expect(await waiting).toEqual({ kind: 'unknown' });
    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });

  it('distinguishes parked human approval from cancellation', async () => {
    mocks.read
      .mockResolvedValueOnce({ ...view, status: 'parked', pendingActions: [{ status: 'pending' }] })
      .mockResolvedValueOnce({ ...view, status: 'interrupted' });
    expect((await follow()).kind).toBe('waiting_for_human');
    expect((await follow()).kind).toBe('interrupted');
  });

  it('uses bounded recovery if a view cannot be read', async () => {
    vi.useFakeTimers();
    mocks.read.mockRejectedValue(new Error('unavailable'));
    const pending = follow();
    await vi.advanceTimersByTimeAsync(5000);
    expect((await pending).kind).toBe('unknown');
    expect(mocks.read).toHaveBeenCalledTimes(3);
  });
});
