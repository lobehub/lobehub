import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCreateWorkspace } from './useCreateWorkspace';

const serviceMocks = vi.hoisted(() => ({ createWorkspace: vi.fn() }));
const toastMocks = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock('@/services/adminConsole', () => ({
  adminConsoleService: { createWorkspace: serviceMocks.createWorkspace },
}));

vi.mock('@lobehub/ui', () => ({ toast: toastMocks }));

vi.mock('react-i18next', () => ({
  // The assertions read the resolved key, so a mapping regression shows up as a
  // wrong key rather than as a translated sentence.
  useTranslation: () => ({ t: (key: string) => key }),
}));

const deferred = () => {
  let resolve: () => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<void>((next, fail) => {
    resolve = next;
    reject = fail;
  });

  return { promise, reject, resolve };
};

const renderCreateWorkspace = (params: {
  onClose: () => void;
  onCreated: () => Promise<unknown> | void;
}) => renderHook(() => useCreateWorkspace(params));

describe('useCreateWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('closes the dialog only after the workspace list has refreshed', async () => {
    serviceMocks.createWorkspace.mockResolvedValue(undefined);
    const refresh = deferred();
    const order: string[] = [];
    const onCreated = vi.fn(() => {
      order.push('refresh');
      return refresh.promise;
    });
    const onClose = vi.fn(() => {
      order.push('close');
    });

    const { result } = renderCreateWorkspace({ onClose, onCreated });

    act(() => {
      result.current.setName('  Alpha  ');
    });

    let submitting: Promise<void> = Promise.resolve();
    await act(async () => {
      submitting = result.current.submit();
    });

    expect(serviceMocks.createWorkspace).toHaveBeenCalledWith({ name: 'Alpha' });
    expect(onCreated).toHaveBeenCalledTimes(1);
    // The dialog must outlive the refresh, or closing it shows the old list.
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      refresh.resolve();
      await submitting;
    });

    expect(order).toEqual(['refresh', 'close']);
    expect(toastMocks.success).toHaveBeenCalledTimes(1);
    expect(toastMocks.error).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the typed name when creation is refused', async () => {
    serviceMocks.createWorkspace.mockRejectedValue(new Error('USER_NOT_FOUND'));
    const onClose = vi.fn();
    const onCreated = vi.fn();

    const { result } = renderCreateWorkspace({ onClose, onCreated });

    act(() => {
      result.current.setName('Alpha');
    });

    await act(async () => {
      await result.current.submit();
    });

    // Retrying is a rename in place, not a fresh dialog with an empty field.
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(result.current.name).toBe('Alpha');
    expect(result.current.loading).toBe(false);
    expect(toastMocks.error).toHaveBeenCalledTimes(1);
    expect(toastMocks.error.mock.calls[0][0]).toBe('workspaces.error.userNotFound');
  });

  it('closes even when the list refresh fails, so a second create cannot follow', async () => {
    serviceMocks.createWorkspace.mockResolvedValue(undefined);
    const onCreated = vi.fn().mockRejectedValue(new Error('refresh failed'));
    const onClose = vi.fn();

    const { result } = renderCreateWorkspace({ onClose, onCreated });

    act(() => {
      result.current.setName('Alpha');
    });

    await act(async () => {
      await result.current.submit();
    });

    // The workspace exists server-side: a stale list must not trap the admin in
    // a dialog whose next click creates a duplicate.
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not call the API for a blank name', async () => {
    const onClose = vi.fn();
    const onCreated = vi.fn();

    const { result } = renderCreateWorkspace({ onClose, onCreated });

    act(() => {
      result.current.setName('   ');
    });

    await act(async () => {
      await result.current.submit();
    });

    expect(serviceMocks.createWorkspace).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
