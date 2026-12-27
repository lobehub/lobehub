import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useWorkingDirectoryMenuActions } from '../useWorkingDirectoryMenuActions';

const mocks = vi.hoisted(() => ({ openLocalFolder: vi.fn(), toastError: vi.fn() }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock('@lobehub/ui', () => ({ toast: { error: mocks.toastError } }));

vi.mock('@/services/electron/localFileService', () => ({
  localFileService: { openLocalFolder: mocks.openLocalFolder },
}));

const setup = (params: Partial<Parameters<typeof useWorkingDirectoryMenuActions>[0]> = {}) => {
  const close = vi.fn();
  const { result } = renderHook(() =>
    useWorkingDirectoryMenuActions({ close, onPick: vi.fn(), ...params }),
  );
  return { actions: result.current, close };
};

describe('useWorkingDirectoryMenuActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('closes on a listed pick without waiting for the save', () => {
    const onPick = vi.fn(() => new Promise<void>(() => {}));
    const { actions, close } = setup({ onPick });

    void actions.pickListed({ path: '/work/beta' });

    expect(close).toHaveBeenCalled();
    expect(onPick).toHaveBeenCalledWith({ path: '/work/beta' });
  });

  it('reports a pick that failed after the menu closed', async () => {
    const { actions } = setup({ onPick: vi.fn().mockRejectedValue(new Error('save failed')) });

    await actions.pickListed({ path: '/work/beta' });

    expect(mocks.toastError).toHaveBeenCalledWith('workingDirectory.useFolderFailed');
  });

  it('closes on clear without waiting, then reports a failure', async () => {
    let fail!: (error: Error) => void;
    const { actions, close } = setup({
      onClear: () =>
        new Promise<void>((_, reject) => {
          fail = reject;
        }),
    });

    const clearing = actions.clear();
    expect(close).toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();

    fail(new Error('save failed'));
    await clearing;
    expect(mocks.toastError).toHaveBeenCalledWith('workingDirectory.clearFailed');
  });

  it('opens a folder in the file manager and keeps the menu open', async () => {
    mocks.openLocalFolder.mockResolvedValue({ success: true });
    const { actions, close } = setup();

    await actions.openInSystem('/work/beta');

    expect(mocks.openLocalFolder).toHaveBeenCalledWith({ isDirectory: true, path: '/work/beta' });
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('says so when the folder cannot be opened', async () => {
    mocks.openLocalFolder.mockResolvedValue({ error: 'gone', success: false });

    await setup().actions.openInSystem('/work/beta');

    expect(mocks.toastError).toHaveBeenCalledWith('workingDirectory.openInSystemFailed');
  });
});
