// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode, StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { LoopControlScope, useLoopControl } from './useLoopControl';

vi.mock('@/store/user', () => ({ useUserStore: () => 'owner' }));
vi.mock('@/store/user/selectors', () => ({ userProfileSelectors: { userId: () => 'owner' } }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => 'workspace',
}));

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(StrictMode, null, createElement(LoopControlScope, { children, identity: 'topic' }));

afterEach(cleanup);

it('shares a StrictMode read but cancels the obsolete request on a key change or unmount', async () => {
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  const success = vi.fn();
  const read = vi
    .fn<(signal: AbortSignal) => Promise<string>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const { result, rerender, unmount } = renderHook(
    (key: string) => useLoopControl(key, read, { onSuccess: success }),
    { initialProps: 'first', wrapper },
  );
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(read.mock.calls[0][0].aborted).toBe(false);
  rerender('second');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(read.mock.calls[0][0].aborted).toBe(true);
  await act(async () => {
    first.resolve('private');
  });
  expect(result.current.data).toBeUndefined();
  expect(success).not.toHaveBeenCalled();
  unmount();
  await waitFor(() => expect(read.mock.calls[1][0].aborted).toBe(true));
  second.resolve('new');
  expect(success).not.toHaveBeenCalled();
});

it('hides revoked cached data until an explicit successful retry', async () => {
  const read = vi
    .fn<() => Promise<string>>()
    .mockResolvedValueOnce('allowed')
    .mockRejectedValueOnce(new Error('revoked'))
    .mockResolvedValueOnce('new');
  const { result } = renderHook(() => useLoopControl('private', read), { wrapper });
  await waitFor(() => expect(result.current.data).toBe('allowed'));
  await act(async () => {
    await result.current.mutate();
  });
  expect(result.current.error).toBeInstanceOf(Error);
  expect(result.current.data).toBeUndefined();
  await act(async () => {
    await result.current.mutate();
  });
  expect(result.current.data).toBe('new');
  expect(result.current.error).toBeUndefined();
});

it('does not report a superseded same-key request as a new error', async () => {
  const pending = Promise.withResolvers<string>();
  const onError = vi.fn();
  const onSuccess = vi.fn();
  const read = vi
    .fn<(signal: AbortSignal) => Promise<string>>()
    .mockImplementationOnce(
      (signal) =>
        new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
    )
    .mockReturnValueOnce(pending.promise);
  const { result } = renderHook(() => useLoopControl('renamed', read, { onError, onSuccess }), {
    wrapper,
  });
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  await act(async () => {
    void result.current.mutate();
  });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(read.mock.calls[0][0].aborted).toBe(true);
  expect(result.current.error).toBeUndefined();
  expect(onError).not.toHaveBeenCalled();
  await act(async () => {
    pending.resolve('new');
  });
  await waitFor(() => expect(result.current.data).toBe('new'));
  expect(onSuccess).toHaveBeenCalledOnce();
});
