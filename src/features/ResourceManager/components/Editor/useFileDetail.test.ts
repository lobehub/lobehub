import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useFileDetail } from './useFileDetail';

const listed = { fileId: 'file_1', id: 'docs_1', name: 'old.pptx', url: 'https://cdn/v1' };
let fetched: object | undefined;
let request: { error?: unknown; isLoading: boolean };

vi.mock('@/store/file', () => ({
  fileManagerSelectors: { getFileById: (id?: string) => () => (id === 'docs_1' ? listed : null) },
  useFileStore: (selector: (s: unknown) => unknown) =>
    selector({ useFetchKnowledgeItem: () => ({ data: fetched, ...request }) }),
}));

const useBusinessFileEditor = vi.fn();
vi.mock('@/business/client/hooks/useBusinessFileEditor', () => ({
  useBusinessFileEditor: (params: unknown) => useBusinessFileEditor(params),
}));

beforeEach(() => {
  fetched = undefined;
  request = { isLoading: false };
  useBusinessFileEditor.mockReset().mockReturnValue({ isLoading: false });
});

describe('useFileDetail', () => {
  it('asks for an editor by the file, not by the document it is filed under', () => {
    const { result } = renderHook(() => useFileDetail('docs_1'));

    expect(useBusinessFileEditor).toHaveBeenCalledWith({
      file: listed,
      fileId: 'file_1',
      missing: false,
    });
    expect(result.current).toEqual({ Editor: undefined, file: listed, isLoading: false });
  });

  it('shows the latest version an editor knows', () => {
    fetched = { id: 'file_2', name: 'deck.pptx', size: 7, url: 'https://cdn/v1' };
    const Editor = () => null;
    useBusinessFileEditor.mockReturnValue({
      editor: { Editor, file: { fileId: 'file_9', name: 'deck.pptx', url: 'https://cdn/v3' } },
      isLoading: false,
    });
    const { result } = renderHook(() => useFileDetail('file_2'));

    expect(result.current.Editor).toBe(Editor);
    expect(result.current.file).toEqual({ ...fetched, url: 'https://cdn/v3' });
  });

  it('shows the latest version when the one the link names is gone', () => {
    request = { error: { data: { httpStatus: 404 } }, isLoading: false };
    const Editor = () => null;
    useBusinessFileEditor.mockReturnValue({
      editor: { Editor, file: { fileId: 'file_9', name: 'deck.pptx', url: 'https://cdn/v3' } },
      isLoading: false,
    });
    const { result } = renderHook(() => useFileDetail('file_4'));

    expect(useBusinessFileEditor).toHaveBeenCalledWith({
      file: undefined,
      fileId: 'file_4',
      missing: true,
    });
    expect(result.current.file).toMatchObject({
      id: 'file_9',
      name: 'deck.pptx',
      url: 'https://cdn/v3',
    });
  });

  it('does not ask for an editor when the file could not be read', () => {
    request = { error: { data: { httpStatus: 500 } }, isLoading: false };
    renderHook(() => useFileDetail('file_5'));
    expect(useBusinessFileEditor).toHaveBeenCalledWith({
      file: undefined,
      fileId: undefined,
      missing: false,
    });
  });

  it('waits for the editor only once there is a file', () => {
    request = { isLoading: true };
    useBusinessFileEditor.mockReturnValue({ isLoading: true });
    expect(renderHook(() => useFileDetail('file_3')).result.current.isLoading).toBe(false);
    fetched = { id: 'file_3', name: 'a.pptx', url: 'https://cdn/a' };
    expect(renderHook(() => useFileDetail('file_3')).result.current.isLoading).toBe(true);
  });
});
