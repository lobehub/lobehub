// @vitest-environment happy-dom
import type { LoopContext } from '@lobechat/types';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loopBudgetIdentity, type LoopBudgetRequest, useLoopBudget } from './useLoopBudget';
import { LoopControlScope } from './useLoopControl';

const state = vi.hoisted(() => ({ account: 'owner', workspace: 'workspace' }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => state.workspace,
}));
vi.mock('@/store/user', () => ({ useUserStore: () => state.account }));
vi.mock('@/store/user/selectors', () => ({
  userProfileSelectors: { userId: () => state.account },
}));

const budget = (model: string): LoopContext => ({
  model,
  provider: 'local',
  input: 2,
  reserved: 2,
  remaining: 10,
  window: 14,
  estimated: true,
  sections: [],
});
const client = { preview: vi.fn(), context: vi.fn() };
let request: LoopBudgetRequest;
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    StrictMode,
    {},
    createElement(LoopControlScope, { children, client, identity: loopBudgetIdentity(request) }),
  );
const renderBudget = () => renderHook(() => useLoopBudget(request), { wrapper });

describe('scoped context preview', () => {
  beforeEach(() => {
    state.account = 'owner';
    state.workspace = 'workspace';
    request = {
      client,
      active: false,
      evidence: 'first',
      operationId: 'op',
      query: {
        agentId: 'agent',
        model: 'model',
        provider: 'local',
        topicId: 'topic',
        parentMessageId: 'first',
      },
    };
    client.context.mockReset().mockImplementation(async (operationId: string) => ({
      operationId,
      preview: budget('snapshot'),
      last: budget(operationId),
    }));
    client.preview.mockReset().mockResolvedValue(budget('active-preview'));
  });
  afterEach(cleanup);

  it('deduplicates the StrictMode mount and retries exactly the selection that failed', async () => {
    client.preview.mockRejectedValueOnce(new Error('offline'));
    const { result, rerender } = renderBudget();
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
    expect(client.preview).toHaveBeenCalledOnce();
    await act(async () => {
      await result.current.mutate();
    });
    expect(result.current.data?.last?.model).toBe('op');
    expect(result.current.data?.preview.sampledAt).toBeGreaterThan(0);
    rerender();
    expect(client.preview).toHaveBeenCalledTimes(2);
    for (const [input] of client.preview.mock.calls) expect(input).toEqual(request.query);
  });

  it('aborts the old branch and ignores late replies after switching or closing', async () => {
    const first = Promise.withResolvers<LoopContext>();
    client.preview.mockReturnValueOnce(first.promise);
    const { result, rerender, unmount } = renderBudget();
    await waitFor(() => expect(client.preview).toHaveBeenCalledOnce());
    const signal = client.preview.mock.calls[0][1] as AbortSignal;
    request = { ...request, query: { ...request.query, parentMessageId: 'other' } };
    rerender();
    await waitFor(() => expect(result.current.data?.preview.model).toBe('active-preview'));
    expect(signal.aborted).toBe(true);
    await act(async () => {
      first.resolve(budget('late'));
    });
    expect(result.current.data?.preview.model).toBe('active-preview');
    expect(client.preview.mock.calls[1][0]).toMatchObject({ parentMessageId: 'other' });
    request = { ...request, operationId: 'next' };
    client.preview.mockImplementationOnce(() => new Promise(() => {}));
    rerender();
    await waitFor(() => expect(client.preview).toHaveBeenCalledTimes(3));
    expect(result.current.data).toBeUndefined();
    const closing = client.preview.mock.calls[2][1] as AbortSignal;
    unmount();
    await waitFor(() => expect(closing.aborted).toBe(true));
  });

  it('retains confirmed evidence while preparing, but drops it on access loss or account changes', async () => {
    const { result, rerender } = renderBudget();
    await waitFor(() => expect(result.current.data?.last?.model).toBe('op'));
    client.context.mockResolvedValue({
      operationId: 'op',
      preview: budget('snapshot'),
      last: { ...budget('pending'), disposition: 'prepared' },
    });
    request = { ...request, evidence: 'preparing' };
    rerender();
    await waitFor(() => expect(result.current.data?.last?.model).toBe('op'));
    client.preview.mockRejectedValueOnce(new Error('revoked'));
    await act(async () => {
      await result.current.mutate();
    });
    expect(result.current.data).toBeUndefined();
    await act(async () => {
      await result.current.mutate();
    });
    expect(result.current.data?.last).toBeUndefined();
    for (const scope of ['account', 'workspace'] as const) {
      client.preview.mockResolvedValueOnce(budget(scope));
      state[scope] = 'other';
      rerender();
      expect(result.current.data).toBeUndefined();
      await waitFor(() => expect(result.current.data?.preview.model).toBe(scope));
    }
  });

  it.each(['agentId', 'topicId', 'threadId', 'parentMessageId', 'model', 'provider'])(
    'isolates changes to %s',
    (field) => {
      expect(
        loopBudgetIdentity({ ...request, query: { ...request.query, [field]: 'other' } }),
      ).not.toBe(loopBudgetIdentity(request));
    },
  );
});
