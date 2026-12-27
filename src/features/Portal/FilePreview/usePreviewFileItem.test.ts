import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PortalFile } from '@/store/chat/slices/portal/initialState';

import { usePreviewFileItem } from './usePreviewFileItem';

const useFetchKnowledgeItem = vi.fn();
let portalFile: PortalFile | undefined;

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) => selector({}),
}));

vi.mock('@/store/chat/selectors', () => ({
  chatPortalSelectors: {
    currentFile: () => portalFile,
  },
}));

vi.mock('@/store/file', () => ({
  useFileStore: (selector: (s: unknown) => unknown) => selector({ useFetchKnowledgeItem }),
}));

const useBusinessFileEditor = vi.fn();

vi.mock('@/business/client/hooks/useBusinessFileEditor', () => ({
  useBusinessFileEditor: (params: unknown) => useBusinessFileEditor(params),
}));

const notFound = Object.assign(new Error('not found'), { data: { httpStatus: 404 } });

describe('usePreviewFileItem', () => {
  beforeEach(() => {
    useBusinessFileEditor.mockReset();
    useBusinessFileEditor.mockReturnValue({ isLoading: false });
    useFetchKnowledgeItem.mockReset();
    useFetchKnowledgeItem.mockReturnValue({ data: undefined, isLoading: false });
  });

  it('renders a pre-resolved source without the owner-scoped file fetch', () => {
    // A share visitor cannot read the creator's file item; the fetch would 404
    // and the portal would show "file not found" instead of the preview.
    portalFile = {
      fileId: 'file_1',
      source: { name: 'hello_world.pptx', url: 'https://app.lobehub.com/f/file_1' },
    };

    const { result } = renderHook(() => usePreviewFileItem());

    expect(useFetchKnowledgeItem).toHaveBeenCalledWith(undefined);
    expect(result.current).toMatchObject({
      data: {
        id: 'file_1',
        name: 'hello_world.pptx',
        url: 'https://app.lobehub.com/f/file_1',
      },
      fromSource: true,
      isLoading: false,
    });
  });

  it('fetches the file item when the view carries no source', () => {
    portalFile = { fileId: 'file_2' };
    const data = { id: 'file_2', name: 'report.pdf' };
    useFetchKnowledgeItem.mockReturnValue({ data, isLoading: false, mutate: vi.fn() });

    const { result } = renderHook(() => usePreviewFileItem());

    expect(useFetchKnowledgeItem).toHaveBeenCalledWith('file_2');
    expect(result.current.data).toBe(data);
    expect(result.current.fromSource).toBe(false);
  });

  it('lets the editor start from the name before the file item has loaded', () => {
    portalFile = { fileId: 'file_1', name: 'deck.pptx' };
    const Loading = () => null;
    useFetchKnowledgeItem.mockReturnValue({ data: undefined, isLoading: true });
    useBusinessFileEditor.mockReturnValue({ isLoading: true, Loading });

    const { result } = renderHook(() => usePreviewFileItem());

    expect(useBusinessFileEditor).toHaveBeenCalledWith({
      file: { name: 'deck.pptx' },
      fileId: 'file_1',
      missing: false,
    });
    expect(result.current).toMatchObject({ isLoading: true, Loading });
  });

  const latest = {
    Editor: () => null,
    file: { fileId: 'file_v3', name: 'report.docx', url: 'https://cdn/v3' },
    revalidate: vi.fn(),
  };

  it.each([
    ['loading', { isLoading: true }],
    ['showing a newer version', { editor: latest, isLoading: false }],
  ])('keeps a timestamp on the cited video while the editor is %s', (_, editorState) => {
    portalFile = { fileId: 'file_recording', name: 'lecture.webm', videoSeek: { startTime: 0 } };
    const video = { id: 'file_recording', name: 'lecture.webm', url: 'https://cdn/lecture.webm' };
    useFetchKnowledgeItem.mockReturnValue({ data: video, isLoading: false });
    useBusinessFileEditor.mockReturnValue(editorState);

    const { result } = renderHook(() => usePreviewFileItem());

    expect(useBusinessFileEditor).toHaveBeenCalledWith({
      file: undefined,
      fileId: undefined,
      missing: false,
    });
    expect(result.current.data).toBe(video);
    expect(result.current.Editor).toBeUndefined();
    expect(result.current.isLoading).toBe(false);
  });

  it('shows the latest version an editor knows, whichever version was opened', () => {
    portalFile = { fileId: 'file_v1' };
    const file = { id: 'file_v1', name: 'report.docx', size: 10 };
    useFetchKnowledgeItem.mockReturnValue({ data: file, isLoading: false });
    useBusinessFileEditor.mockReturnValue({ editor: latest, isLoading: false });

    const { result } = renderHook(() => usePreviewFileItem());

    expect(useBusinessFileEditor).toHaveBeenCalledWith({ file, fileId: 'file_v1', missing: false });
    expect(result.current).toMatchObject({
      data: { fileId: 'file_v3', size: 10, url: 'https://cdn/v3' },
      Editor: latest.Editor,
    });
  });

  it.each([
    ['a 404', { error: notFound, isLoading: false }],
    ['nothing', { data: undefined, isLoading: false }],
  ])('opens a file its editing session has replaced: %s', (_, fetched) => {
    portalFile = { fileId: 'file_gone' };
    useFetchKnowledgeItem.mockReturnValue(fetched);
    useBusinessFileEditor.mockReturnValue({ editor: latest, isLoading: false });

    const { result } = renderHook(() => usePreviewFileItem());

    expect(useBusinessFileEditor).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'file_gone', missing: true }),
    );
    expect(result.current.error).toBeUndefined();
    expect(result.current).toMatchObject({ data: { url: 'https://cdn/v3' } });
  });

  it('stays "not found" when no editor knows the file either', () => {
    portalFile = { fileId: 'file_gone' };
    useFetchKnowledgeItem.mockReturnValue({ error: notFound, isLoading: false });

    const { result } = renderHook(() => usePreviewFileItem());

    expect(result.current.error).toBe(notFound);
  });

  it("offers no editor for somebody else's shared file", () => {
    portalFile = {
      fileId: 'file_1',
      name: 'report.docx',
      source: { name: 'report.docx', url: 'https://cdn.example.com/report.docx' },
    };
    renderHook(() => usePreviewFileItem());

    expect(useBusinessFileEditor).toHaveBeenCalledWith({
      file: undefined,
      fileId: undefined,
      missing: false,
    });
  });
});
