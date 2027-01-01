import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { initialState } from '@/features/ResourceManager/store/initialState';
import { explorerSearchResource } from '@/features/ResourceManager/store/projection';
import { getExplorerSearchParams } from '@/features/ResourceManager/store/selectors';
import { resourceService } from '@/services/resource';
import { SortType } from '@/types/files';
import type { ResourceItem } from '@/types/resource';

import { useExplorerSearchResults } from './useExplorerSearchResults';

const row = (id: string): ResourceItem => ({
  createdAt: new Date('2026-01-01T00:00:00Z'),
  fileType: 'application/pdf',
  id,
  name: `${id}.pdf`,
  size: 0,
  sourceType: 'file',
  updatedAt: new Date('2026-01-01T00:00:00Z'),
});

const seedSearch = (hasMore: boolean) => {
  useResourceManagerStore.setState({ searchQuery: 'report' });
  const params = getExplorerSearchParams(useResourceManagerStore.getState())!;
  const key = explorerSearchResource.key(params);

  useResourceManagerStore.setState({
    explorerSearchEntries: {
      [key]: {
        currentPage: 0,
        hasMore,
        items: [row('hit-1'), row('hit-2')],
        pageSize: 50,
        searchParams: params,
        total: hasMore ? 120 : 2,
      },
    },
  });

  return key;
};

describe('useExplorerSearchResults', () => {
  const loadMoreExplorerSearch = vi.fn();

  beforeEach(() => {
    loadMoreExplorerSearch.mockReset().mockResolvedValue(undefined);
    useResourceManagerStore.setState({
      ...initialState,
      sorter: 'name',
      sortType: SortType.Asc,
      loadMoreExplorerSearch,
      useFetchExplorerSearch: () => ({ error: undefined, revalidate: vi.fn() }) as any,
    });
  });

  it('should stay idle while no keyword is typed', () => {
    const { result } = renderHook(() => useExplorerSearchResults());

    expect(result.current).toMatchObject({ data: [], isLoading: false, searchParams: null });
  });

  it('should expose the hits of the query on screen', () => {
    seedSearch(true);

    const { result } = renderHook(() => useExplorerSearchResults());

    expect(result.current.data.map((item) => item.id)).toEqual(['hit-1', 'hit-2']);
    expect(result.current).toMatchObject({ hasMore: true, isLoading: false, total: 120 });
  });

  it('refreshes a pending video hit outside the listed folder by backing file id', async () => {
    vi.useFakeTimers();
    const poll = vi
      .spyOn(resourceService, 'getResourceStatusesByIds')
      .mockResolvedValue([{ chunkingStatus: 'success', id: 'file_video' }]);
    try {
      const key = seedSearch(false);
      const entry = useResourceManagerStore.getState().explorerSearchEntries[key];
      const hit = {
        ...row('docs_video'),
        chunkingStatus: 'pending',
        fileId: 'file_video',
        fileType: 'video/webm',
      };
      useResourceManagerStore.setState({
        explorerSearchEntries: { [key]: { ...entry, items: [hit] } },
      });

      const { result } = renderHook(() => useExplorerSearchResults());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(poll).toHaveBeenCalledWith(['file_video']);
      expect(result.current.data[0]).toMatchObject({ chunkingStatus: 'success', id: 'docs_video' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(poll).toHaveBeenCalledOnce();
    } finally {
      poll.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each(['list', 'masonry'] as const)(
    'reorders %s search hits when the selected sort changes',
    (viewMode) => {
      useResourceManagerStore.setState({ viewMode });
      const key = seedSearch(false);
      const entry = useResourceManagerStore.getState().explorerSearchEntries[key];
      const items = [row('2_file'), row('10_page')];
      useResourceManagerStore.setState({ explorerSearchEntries: { [key]: { ...entry, items } } });
      const { result } = renderHook(() => useExplorerSearchResults());
      expect(result.current.data.map((item) => item.id)).toEqual(['2_file', '10_page']);

      act(() => {
        useResourceManagerStore.getState().setSort('custom', SortType.Desc);
        const params = getExplorerSearchParams(useResourceManagerStore.getState())!;
        useResourceManagerStore.setState({
          explorerSearchEntries: {
            [explorerSearchResource.key(params)]: { ...entry, items, searchParams: params },
          },
        });
      });
      expect(result.current.data.map((item) => item.id)).toEqual(['10_page', '2_file']);
      expect(result.current.searchParams).toMatchObject({
        sorter: 'custom',
        sortType: SortType.Desc,
      });
    },
  );

  // Regression: a failed page past the head was dropped on the floor — the
  // loading row disappeared while more rows remained. The overlay needs the
  // error to render a retry at the tail.
  it('should surface a failed next page of the query on screen', () => {
    const key = seedSearch(true);
    const loadMoreError = new Error('page 2 failed');
    const entry = useResourceManagerStore.getState().explorerSearchEntries[key];

    useResourceManagerStore.setState({
      explorerSearchEntries: { [key]: { ...entry, loadMoreError } },
    });

    const { result } = renderHook(() => useExplorerSearchResults());

    expect(result.current.loadMoreError).toBe(loadMoreError);
  });

  // Regression: the overlay never requested the next page, so a keyword with
  // more than one page of hits only ever showed the first 50.
  it('should load the next page of the query on screen', async () => {
    const key = seedSearch(true);

    const { result } = renderHook(() => useExplorerSearchResults());
    await act(() => result.current.loadMore());

    expect(loadMoreExplorerSearch).toHaveBeenCalledWith(key);
  });
});
