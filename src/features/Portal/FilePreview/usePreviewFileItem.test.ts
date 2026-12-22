import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePreviewFileItem } from './usePreviewFileItem';

const useFetchKnowledgeItem = vi.fn();
let portalFile: { fileId: string; source?: { name: string; url: string } } | undefined;

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) => selector({}),
}));

vi.mock('@/store/chat/selectors', () => ({
  chatPortalSelectors: {
    previewFileId: () => portalFile?.fileId,
    previewFileSource: () => portalFile?.source,
  },
}));

vi.mock('@/store/file', () => ({
  useFileStore: (selector: (s: unknown) => unknown) => selector({ useFetchKnowledgeItem }),
}));

let slidesEnabled = false;
const useSlidesDeck = vi.fn();

vi.mock('@/features/SlidesEditor/useSlidesDeck', () => ({
  isPptxFile: ({ name }: { name?: string }) => !!name?.endsWith('.pptx'),
  useSlidesDeck: (fileId?: string) => useSlidesDeck(fileId),
  useSlidesEditorEnabled: () => slidesEnabled,
}));

const notFound = Object.assign(new Error('not found'), { data: { httpStatus: 404 } });

describe('usePreviewFileItem', () => {
  beforeEach(() => {
    slidesEnabled = false;
    useSlidesDeck.mockReset();
    useSlidesDeck.mockReturnValue({ data: undefined, isLoading: false });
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

  it('shows the latest version of a deck whichever of its files was opened', () => {
    slidesEnabled = true;
    portalFile = { fileId: 'file_v1' };
    useFetchKnowledgeItem.mockReturnValue({
      data: { id: 'file_v1', name: 'deck.pptx', size: 10 },
      isLoading: false,
    });
    useSlidesDeck.mockReturnValue({
      data: { fileId: 'file_v3', name: 'deck.pptx', url: 'https://cdn/v3' },
      isLoading: false,
    });

    const { result } = renderHook(() => usePreviewFileItem());

    expect(useSlidesDeck).toHaveBeenCalledWith('file_v1');
    expect(result.current).toMatchObject({
      data: { fileId: 'file_v3', size: 10, url: 'https://cdn/v3' },
      deckFileId: 'file_v1',
    });
  });

  it.each([
    ['a 404', { error: notFound, isLoading: false }],
    ['nothing', { data: undefined, isLoading: false }],
  ])('opens the deck of a file its editing session has replaced: %s', (_, fetched) => {
    slidesEnabled = true;
    portalFile = { fileId: 'file_gone' };
    useFetchKnowledgeItem.mockReturnValue(fetched);
    useSlidesDeck.mockReturnValue({
      data: { fileId: 'file_v3', name: 'deck.pptx', url: 'https://cdn/v3' },
      isLoading: false,
    });

    const { result } = renderHook(() => usePreviewFileItem());

    expect(result.current.error).toBeUndefined();
    expect(result.current).toMatchObject({ data: { url: 'https://cdn/v3' } });
  });

  it('stays "not found" when no deck knows the file either', () => {
    slidesEnabled = true;
    portalFile = { fileId: 'file_gone' };
    useFetchKnowledgeItem.mockReturnValue({ error: notFound, isLoading: false });

    const { result } = renderHook(() => usePreviewFileItem());

    expect(result.current.error).toBe(notFound);
  });

  it('asks for no deck while the lab is off, nor for other file types', () => {
    portalFile = { fileId: 'file_1' };
    useFetchKnowledgeItem.mockReturnValue({ data: { name: 'deck.pptx' }, isLoading: false });
    renderHook(() => usePreviewFileItem());

    slidesEnabled = true;
    useFetchKnowledgeItem.mockReturnValue({ data: { name: 'report.pdf' }, isLoading: false });
    renderHook(() => usePreviewFileItem());

    expect(useSlidesDeck.mock.calls.every(([fileId]) => fileId === undefined)).toBe(true);
  });
});
