import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useFileWorkActions } from './useFileWorkActions';

const mocks = vi.hoisted(() => ({
  closeFilePreview: vi.fn(),
  downloadFile: vi.fn(),
  getKnowledgeItem: vi.fn(),
  resolve: vi.fn(),
  toastError: vi.fn(),
}));
let previewing: string | undefined;

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { error: mocks.toastError },
}));
vi.mock('@/business/client/resolveBusinessFileDownload', () => ({
  resolveBusinessFileDownload: mocks.resolve,
}));
vi.mock('@/services/file', () => ({ fileService: { getKnowledgeItem: mocks.getKnowledgeItem } }));
vi.mock('@/utils/client/downloadFile', () => ({ downloadFile: mocks.downloadFile }));
vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) =>
    selector({ closeFilePreview: mocks.closeFilePreview }),
}));
vi.mock('@/store/chat/selectors', () => ({
  chatPortalSelectors: { previewFileId: () => previewing, showPortal: () => !!previewing },
}));

const setup = () => {
  const onPreview = vi.fn();
  const { result } = renderHook(() =>
    useFileWorkActions({ fileId: 'file_1', name: 'deck.pptx', onPreview }),
  );
  return { onPreview, result };
};

describe('useFileWorkActions', () => {
  beforeEach(() => {
    previewing = undefined;
    for (const mock of Object.values(mocks)) mock.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('downloads the stored file', async () => {
    mocks.getKnowledgeItem.mockResolvedValue({ name: 'deck.pptx', url: 'https://cdn/v1' });
    const { result } = setup();

    await act(() => result.current.download());

    expect(mocks.downloadFile).toHaveBeenCalledWith('https://cdn/v1', 'deck.pptx');
    expect(result.current.downloading).toBe(false);
  });

  it('prefers the version an editor saved last', async () => {
    mocks.resolve.mockResolvedValue({ name: 'deck.pptx', url: 'https://cdn/v3' });
    const { result } = setup();

    await act(() => result.current.download());

    expect(mocks.downloadFile).toHaveBeenCalledWith('https://cdn/v3', 'deck.pptx');
    expect(mocks.getKnowledgeItem).not.toHaveBeenCalled();
  });

  it('says so when the file cannot be downloaded', async () => {
    mocks.getKnowledgeItem.mockRejectedValue(new Error('gone'));
    const { result } = setup();

    await act(() => result.current.download());

    expect(mocks.toastError).toHaveBeenCalled();
    expect(mocks.downloadFile).not.toHaveBeenCalled();
    expect(result.current.downloading).toBe(false);
  });

  it('opens the preview of a file that is not on screen', () => {
    previewing = 'file_2';
    const { onPreview, result } = setup();

    expect(result.current.previewing).toBe(false);
    result.current.togglePreview();
    expect(onPreview).toHaveBeenCalledTimes(1);
  });

  it('closes the preview it opened', () => {
    previewing = 'file_1';
    const { onPreview, result } = setup();

    expect(result.current.previewing).toBe(true);
    result.current.togglePreview();
    expect(mocks.closeFilePreview).toHaveBeenCalledTimes(1);
    expect(onPreview).not.toHaveBeenCalled();
  });
});
