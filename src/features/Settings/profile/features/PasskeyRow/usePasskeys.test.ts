import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePasskeys } from './usePasskeys';

const mocks = vi.hoisted(() => ({
  addPasskey: vi.fn(),
  confirmModal: vi.fn(),
  deletePasskey: vi.fn(),
  openLegacyPasskeysNotice: vi.fn(),
  openLogin: vi.fn(),
  removeRecovery: vi.fn(),
  saveToast: vi.fn(),
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
  updatePasskey: vi.fn(),
  useListPasskeys: vi.fn(),
}));

vi.mock('@lobehub/ui', () => ({ confirmModal: mocks.confirmModal, toast: mocks.toast }));
vi.mock('./openLegacyPasskeysNotice', () => ({
  openLegacyPasskeysNotice: mocks.openLegacyPasskeysNotice,
}));
vi.mock('./usePasskeyRecovery', () => ({
  usePasskeyRecovery: () => ({ has: () => false, remove: mocks.removeRecovery }),
}));
vi.mock('@/libs/better-auth/auth-client', () => ({
  passkey: {
    addPasskey: mocks.addPasskey,
    deletePasskey: mocks.deletePasskey,
    updatePasskey: mocks.updatePasskey,
  },
  useListPasskeys: mocks.useListPasskeys,
}));
vi.mock('@/store/user', () => ({
  useUserStore: (selector: (s: unknown) => unknown) => selector({ openLogin: mocks.openLogin }),
}));
vi.mock('@/store/utils/saveToast', () => ({ saveToast: mocks.saveToast }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.useListPasskeys.mockReturnValue({ data: [], error: null, isPending: false });
});

const add = async () => {
  const { result } = renderHook(() => usePasskeys());
  await act(() => result.current.addPasskey());
  return result;
};

describe('usePasskeys', () => {
  it('names a new passkey, so several can be told apart', async () => {
    mocks.addPasskey.mockResolvedValue({ data: { id: 'a' }, error: null });

    await add();

    expect(mocks.addPasskey).toHaveBeenCalledWith({ name: expect.any(String) });
    expect(mocks.toast.success).toHaveBeenCalledWith('profile.passkey.add.success');
  });

  describe('with passkeys of the former domain', () => {
    const listed = (...data: { id: string; legacy: boolean }[]) =>
      mocks.useListPasskeys.mockReturnValue({ data, error: null, isPending: false });

    beforeEach(() => {
      mocks.addPasskey.mockResolvedValue({ data: { id: 'new' }, error: null });
      mocks.deletePasskey.mockResolvedValue({ data: { status: true }, error: null });
    });

    it('suggests deleting the only old one, and deletes it only when confirmed', async () => {
      listed({ id: 'old', legacy: true }, { id: 'mac', legacy: false });

      await add();

      expect(mocks.confirmModal).toHaveBeenCalledOnce();
      expect(mocks.deletePasskey).not.toHaveBeenCalled();
      await mocks.confirmModal.mock.calls[0][0].onOk();
      expect(mocks.deletePasskey.mock.calls).toEqual([[{ id: 'old' }]]);
    });

    it('leaves the choice to the list when there are several', async () => {
      listed({ id: 'old', legacy: true }, { id: 'ipad', legacy: true });

      await add();

      expect(mocks.openLegacyPasskeysNotice).toHaveBeenCalledOnce();
      expect(mocks.confirmModal).not.toHaveBeenCalled();
    });

    it('suggests nothing when no passkey was added or none is old', async () => {
      listed({ id: 'mac', legacy: false });
      await add();

      listed({ id: 'old', legacy: true });
      mocks.addPasskey.mockResolvedValue({ data: null, error: { code: 'ERROR_CEREMONY_ABORTED' } });
      await add();

      expect(mocks.confirmModal).not.toHaveBeenCalled();
      expect(mocks.openLegacyPasskeysNotice).not.toHaveBeenCalled();
    });
  });

  it('asks to sign in again when the session is too old to add a passkey', async () => {
    mocks.addPasskey.mockResolvedValue({ data: null, error: { code: 'SESSION_NOT_FRESH' } });

    await add();

    expect(mocks.saveToast).not.toHaveBeenCalled();
    expect(mocks.openLogin).not.toHaveBeenCalled();
    mocks.confirmModal.mock.calls[0][0].onOk();
    expect(mocks.openLogin).toHaveBeenCalledOnce();
  });

  it.each([
    ['ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED', 'profile.passkey.add.alreadyRegistered'],
    ['ERROR_CEREMONY_ABORTED', 'profile.passkey.add.incomplete'],
  ])('explains %s without calling it a failure', async (code, message) => {
    mocks.addPasskey.mockResolvedValue({ data: null, error: { code } });

    const result = await add();

    expect(mocks.toast.info).toHaveBeenCalledWith(message);
    expect(mocks.saveToast).not.toHaveBeenCalled();
    expect(result.current.adding).toBe(false);
  });

  it('reports a server failure with a retry', async () => {
    const error = { status: 500 };
    mocks.addPasskey.mockResolvedValue({ data: null, error });

    await add();

    expect(mocks.saveToast).toHaveBeenCalledWith(
      error,
      expect.objectContaining({
        retry: expect.any(Function),
        title: 'profile.passkey.add.failed',
      }),
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  // The dialogs stay open on a rejected promise, so the failure must propagate.
  it('rejects when a passkey was not deleted or renamed', async () => {
    const error = { status: 500 };
    mocks.deletePasskey.mockResolvedValue({ data: null, error });
    mocks.updatePasskey.mockResolvedValue({ data: null, error });
    const { result } = renderHook(() => usePasskeys());

    await expect(result.current.deletePasskey('a')).rejects.toBe(error);
    await expect(result.current.renamePasskey('a', 'Mac')).rejects.toBe(error);

    expect(mocks.saveToast).toHaveBeenCalledTimes(2);
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it('stops a passkey from recovering the master key before deleting it', async () => {
    mocks.useListPasskeys.mockReturnValue({
      data: [{ credentialID: 'credential of a', id: 'a' }],
      error: null,
      isPending: false,
      refetch: vi.fn(),
    });
    mocks.deletePasskey.mockResolvedValue({ data: {}, error: null });
    const { result } = renderHook(() => usePasskeys());

    const error = new Error('unavailable');
    mocks.removeRecovery.mockRejectedValueOnce(error);
    await expect(result.current.deletePasskey('a')).rejects.toBe(error);
    expect(mocks.deletePasskey).not.toHaveBeenCalled();

    await act(() => result.current.deletePasskey('a'));
    expect(mocks.removeRecovery).toHaveBeenLastCalledWith('credential of a');
    expect(mocks.deletePasskey).toHaveBeenCalledWith({ id: 'a' });
  });
});
