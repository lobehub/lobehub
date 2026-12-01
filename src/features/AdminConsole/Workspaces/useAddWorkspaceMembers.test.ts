import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAddWorkspaceMembers } from './useAddWorkspaceMembers';

const serviceMocks = vi.hoisted(() => ({ addWorkspaceMembers: vi.fn() }));
const toastMocks = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock('@/services/adminConsole', () => ({
  adminConsoleService: { addWorkspaceMembers: serviceMocks.addWorkspaceMembers },
}));

vi.mock('@lobehub/ui', () => ({ toast: toastMocks }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const deferred = () => {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((next) => {
    resolve = next;
  });

  return { promise, resolve };
};

const renderAddMembers = (params: {
  onAdded: () => Promise<unknown> | void;
  onClose: () => void;
}) => renderHook(() => useAddWorkspaceMembers({ ...params, workspaceId: 'workspace-1' }));

describe('useAddWorkspaceMembers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('adds the whole selection as one batch, then closes after the member list refreshes', async () => {
    serviceMocks.addWorkspaceMembers.mockResolvedValue(undefined);
    const refresh = deferred();
    const order: string[] = [];
    const onAdded = vi.fn(() => {
      order.push('refresh');
      return refresh.promise;
    });
    const onClose = vi.fn(() => {
      order.push('close');
    });

    const { result } = renderAddMembers({ onAdded, onClose });

    let submitting: Promise<void> = Promise.resolve();
    await act(async () => {
      submitting = result.current.submit({ role: 'admin', userIds: ['u1', 'u2'] });
    });

    expect(serviceMocks.addWorkspaceMembers).toHaveBeenCalledWith({
      role: 'admin',
      userIds: ['u1', 'u2'],
      workspaceId: 'workspace-1',
    });
    expect(result.current.submitting).toBe(true);
    // One selection is one batch: the dialog never closes part-way through it.
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      refresh.resolve();
      await submitting;
    });

    expect(order).toEqual(['refresh', 'close']);
    expect(toastMocks.success).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog and the selection open when the add is refused', async () => {
    serviceMocks.addWorkspaceMembers.mockRejectedValue(new Error('ALREADY_A_MEMBER'));
    const onClose = vi.fn();
    const onAdded = vi.fn();

    const { result } = renderAddMembers({ onAdded, onClose });

    await act(async () => {
      await result.current.submit({ role: 'member', userIds: ['u1'] });
    });

    expect(onClose).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    // Back to idle, so the same selection can be retried with another person.
    expect(result.current.submitting).toBe(false);
    expect(toastMocks.error).toHaveBeenCalledTimes(1);
    expect(toastMocks.error.mock.calls[0][0]).toBe('workspaces.error.alreadyMember');
  });

  it('closes even when the member list refresh fails', async () => {
    serviceMocks.addWorkspaceMembers.mockResolvedValue(undefined);
    const onAdded = vi.fn().mockRejectedValue(new Error('refresh failed'));
    const onClose = vi.fn();

    const { result } = renderAddMembers({ onAdded, onClose });

    await act(async () => {
      await result.current.submit({ role: 'member', userIds: ['u1'] });
    });

    // The members exist server-side; staying open would only invite an add that
    // the procedure then refuses as ALREADY_A_MEMBER.
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does nothing for an empty selection', async () => {
    const onClose = vi.fn();
    const onAdded = vi.fn();

    const { result } = renderAddMembers({ onAdded, onClose });

    await act(async () => {
      await result.current.submit({ role: 'member', userIds: [] });
    });

    expect(serviceMocks.addWorkspaceMembers).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
