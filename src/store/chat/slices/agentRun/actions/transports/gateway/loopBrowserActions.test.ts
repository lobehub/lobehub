import type { LoopAction } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { bindBrowserActions } from './loopBrowserActions';
import type { LoopSubscription } from './loopSubscription';

const setup = ({
  passive = false,
  scope = 'owner',
  duplicate = false,
  target = 'builtin',
} = {}) => {
  const action: LoopAction = {
    actionId: 'a1',
    argsDigest: 'a'.repeat(64),
    arguments: '{"query":"local"}',
    callId: 'call1',
    deadlineMs: Date.now() + 60000,
    executor: 'browser',
    name: 'preview',
    status: 'approved',
    target: 'builtin',
    version: 4,
  };
  const canonical = {
    agentId: 'agent',
    apiName: 'preview',
    arguments: action.arguments,
    assistantMessageId: 'm',
    callId: 'call1',
    identifier: target,
    topicId: 't',
  };
  const grant = {
    alreadyDispatched: duplicate,
    browserTool: canonical,
    dispatchId: 'd1',
    grant: 'grant',
    expiresAtMs: Date.now() + 30000,
  };
  const claim = vi.fn().mockResolvedValue(grant);
  const receipt = vi.fn().mockResolvedValue({});
  const refresh = vi.fn();
  const listeners = new Set<() => void>();
  const loop = {
    client: { claim, receipt },
    getSnapshot: () => ({ pendingActions: [action], scope }),
    operationId: 'op',
    refresh,
    subscribe: (listener: () => void) => listeners.add(listener),
    topicId: 't',
  } as unknown as LoopSubscription;
  const execute = vi.fn<Parameters<typeof bindBrowserActions>[1]>(async (params, context) => {
    context.onResult?.({ content: 'local result', success: true, toolCallId: params.toolCallId });
  });
  bindBrowserActions(loop, execute, 'local-op', !passive);
  const notify = () => listeners.forEach((listener) => listener());
  return { action, claim, execute, loop, notify, receipt, refresh };
};

describe('browser claim and receipt', () => {
  it('executes only a canonical claim once even with repeated notifications', async () => {
    const { claim, execute, notify, receipt } = setup();
    notify();
    notify();
    await vi.waitFor(() => expect(receipt).toHaveBeenCalledTimes(1));
    notify();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toMatchObject({
      identifier: 'builtin',
      apiName: 'preview',
      toolCallId: 'call1',
    });
    expect(receipt.mock.calls[0][1]).toMatchObject({
      dispatchId: 'd1',
      grant: 'grant',
      status: 'completed',
    });
  });

  it('leaves a passive owner tab idle until the owner explicitly takes the action', async () => {
    const { claim, loop, execute } = setup({ passive: true });
    expect(claim).not.toHaveBeenCalled();
    expect(loop.browserAction?.('a1')).toBe('execute');
    await loop.executeHere?.('a1');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(loop.browserAction?.('a1')).toBeUndefined();
  });

  it('does not execute a mismatched target or an already-dispatched claim', async () => {
    const mismatch = setup({ passive: true, target: 'foreign' });
    await mismatch.loop.executeHere?.('a1');
    expect(mismatch.execute).not.toHaveBeenCalled();
    expect(mismatch.receipt.mock.calls[0][1]).toMatchObject({ status: 'cancelled' });
    const duplicate = setup({ passive: true, duplicate: true });
    await duplicate.loop.executeHere?.('a1');
    expect(duplicate.execute).not.toHaveBeenCalled();
    expect(duplicate.receipt).not.toHaveBeenCalled();
  });

  it('lets no observer claim or post a receipt', async () => {
    const { claim, loop, receipt } = setup({ scope: 'workspace' });
    await loop.executeHere?.('a1');
    expect(claim).not.toHaveBeenCalled();
    expect(receipt).not.toHaveBeenCalled();
  });

  it('retries only with the first claim and receipt identities, without invoking a tool twice', async () => {
    const { claim, receipt, loop, notify, execute, action } = setup({ passive: true });
    claim.mockRejectedValueOnce(new Error('claim missing'));
    receipt.mockRejectedValueOnce(new Error('receipt missing'));
    await expect(loop.executeHere?.('a1')).rejects.toThrow('claim missing');
    await expect(loop.executeHere?.('a1')).rejects.toThrow('receipt missing');
    expect(claim.mock.calls[1]).toEqual(claim.mock.calls[0]);
    action.status = 'claimed';
    notify();
    expect(loop.browserAction?.('a1')).toBe('retryReceipt');
    await loop.executeHere?.('a1');
    expect(receipt.mock.calls[1]).toEqual(receipt.mock.calls[0]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(loop.browserAction?.('a1')).toBeUndefined();
  });
});
