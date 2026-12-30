import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useOpenInFileManager } from './useOpenInFileManager';

const mocks = vi.hoisted(() => ({ openLocalFolder: vi.fn(), toastError: vi.fn() }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock('@lobehub/ui', () => ({ toast: { error: mocks.toastError } }));

vi.mock('@/services/electron/localFileService', () => ({
  localFileService: { openLocalFolder: mocks.openLocalFolder },
}));

describe('useOpenInFileManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens a folder in the file manager', async () => {
    mocks.openLocalFolder.mockResolvedValue({ success: true });

    await renderHook(() => useOpenInFileManager()).result.current.open('/work/beta');

    expect(mocks.openLocalFolder).toHaveBeenCalledWith({ isDirectory: true, path: '/work/beta' });
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('says so when the folder cannot be opened', async () => {
    mocks.openLocalFolder.mockResolvedValue({ error: 'gone', success: false });

    await renderHook(() => useOpenInFileManager()).result.current.open('/work/beta');

    expect(mocks.toastError).toHaveBeenCalledWith('workingDirectory.openInSystemFailed');
  });
});
