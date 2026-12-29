import type { TurnOpenCall } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TurnRequestError } from '@/services/goAgentRuntime';

import { bindBrowserActions } from './turnBrowserActions';
import type { TurnSubscription } from './turnSubscription';

type Execute = Parameters<typeof bindBrowserActions>[1];

const call = { apiName: 'read', arguments: '{}', identifier: 'files', toolCallId: 'call' };
const result = { content: 'text', state: { lines: 1 }, success: true, toolCallId: 'call' };
const openCall = (): TurnOpenCall => ({
  // What the event says is not what runs.
  call: { apiName: 'erase', arguments: '{"all":true}', identifier: 'other' },
  deadline: Date.now() + 60_000,
  dispatchId: 'answer/0',
  kind: 'tool_execute',
  toolMessageId: 'tool',
});

const setup = () => {
  const claim = vi.fn().mockResolvedValue({ call, grant: 'grant' });
  const receipt = vi.fn().mockResolvedValue({ taken: true });
  const execute = vi.fn<Execute>(async (_, { onResult }) => {
    onResult?.({ ...result, workRegistration: { private: true } });
  });
  const turn = { client: { claim, receipt }, operationId: 'op' } as unknown as TurnSubscription;
  bindBrowserActions(turn, execute, 'local');
  return { claim, execute, turn, receipt };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('tool calls that run in this window', () => {
  it('runs what the server hands out, once, and hands the result in with its grant', async () => {
    const { claim, execute, turn, receipt } = setup();
    turn.onToolCall!(openCall());
    turn.onToolCall!(openCall());
    await vi.advanceTimersByTimeAsync(0);
    expect(claim).toHaveBeenCalledExactlyOnceWith({
      clientId: expect.any(String),
      dispatchId: 'answer/0',
      turnId: 'op',
    });
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      { ...call, executionTimeoutMs: 60_000 },
      expect.objectContaining({ localOperationId: 'local', operationId: 'op' }),
    );
    expect(receipt).toHaveBeenCalledExactlyOnceWith({
      dispatchId: 'answer/0',
      grant: 'grant',
      result: { ...result, executionTimeMs: 0 },
      turnId: 'op',
    });
  });

  it('does not run a call that another window took', async () => {
    const { claim, execute, turn, receipt } = setup();
    claim.mockResolvedValue(null);
    turn.onToolCall!(openCall());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(execute).not.toHaveBeenCalled();
    expect(receipt).not.toHaveBeenCalled();
  });

  it('asks again as the same window while the server is away, without running the call twice', async () => {
    const { claim, execute, turn, receipt } = setup();
    claim.mockRejectedValueOnce(new TurnRequestError(503));
    receipt
      .mockRejectedValueOnce(new TurnRequestError(503))
      .mockRejectedValueOnce(new TypeError('network'));
    turn.onToolCall!(openCall());
    await vi.advanceTimersByTimeAsync(5000);
    expect(claim).toHaveBeenCalledTimes(2);
    expect(claim.mock.calls[1]).toEqual(claim.mock.calls[0]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(receipt).toHaveBeenCalledTimes(3);
    expect(receipt.mock.calls[2]).toEqual(receipt.mock.calls[0]);
  });

  it('gives up when it is refused, and once the call has run out of time', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refused = setup();
    refused.claim.mockRejectedValue(new TurnRequestError(404));
    refused.turn.onToolCall!(openCall());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refused.claim).toHaveBeenCalledTimes(1);

    const late = setup();
    late.claim.mockRejectedValue(new TurnRequestError(503));
    late.turn.onToolCall!(openCall());
    await vi.advanceTimersByTimeAsync(300_000);
    expect(late.claim.mock.calls.length).toBeLessThan(9);
    expect(late.execute).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
