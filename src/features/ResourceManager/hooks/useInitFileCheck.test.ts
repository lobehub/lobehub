/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useResourceManagerStore } from '../store';
import { useInitFileCheck } from './useInitFileCheck';

/** Neither the knowledge item nor the document row has loaded yet (a cold reload). */
const fileState = {
  useFetchKnowledgeItem:
    vi.fn<() => { data?: { fileType: string; sourceType: string }; isLoading: boolean }>(),
};

vi.mock('@/store/file', () => ({
  documentSelectors: { getDocumentById: () => () => undefined },
  useFileStore: (selector: (state: typeof fileState) => unknown) => selector(fileState),
}));

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(MemoryRouter, null, children);

describe('useInitFileCheck', () => {
  beforeEach(() => {
    useResourceManagerStore.setState({ currentViewItemId: undefined, mode: 'explorer' });
    fileState.useFetchKnowledgeItem.mockReturnValue({ data: undefined, isLoading: true });
  });

  it('opens the page editor for a page path before the row loads', () => {
    renderHook(() => useInitFileCheck('docs_1', true), { wrapper });

    const { currentViewItemId, mode } = useResourceManagerStore.getState();
    expect(mode).toBe('page');
    expect(currentViewItemId).toBe('docs_1');
  });

  it('claims a file path before its row loads, without picking a viewer', () => {
    const { result } = renderHook(() => useInitFileCheck('file_1'), { wrapper });

    const { currentViewItemId, mode } = useResourceManagerStore.getState();
    expect(mode).toBe('explorer');
    expect(currentViewItemId).toBe('file_1');
    expect(result.current.isItemMissing).toBe(false);
    expect(result.current.isOpeningItem).toBe(true);
  });

  it.each(['video/mp4', 'video/webm'])(
    'opens a parsed %s as a file, even under its document id',
    (fileType) => {
      fileState.useFetchKnowledgeItem.mockReturnValue({
        data: { fileType, sourceType: 'document' },
        isLoading: false,
      });

      renderHook(() => useInitFileCheck('docs_recording'), { wrapper });

      expect(useResourceManagerStore.getState().mode).toBe('editor');
    },
  );

  it('reports a file whose lookup settled without a row as missing', () => {
    fileState.useFetchKnowledgeItem.mockReturnValue({ data: undefined, isLoading: false });

    const { result } = renderHook(() => useInitFileCheck('file_gone'), { wrapper });

    expect(result.current.isItemMissing).toBe(true);
    expect(result.current.isOpeningItem).toBe(false);
  });

  it('stops holding once the viewer opened', () => {
    const { result } = renderHook(() => useInitFileCheck('docs_1', true), { wrapper });

    expect(result.current.isOpeningItem).toBe(false);
  });

  it('never holds without a path item', () => {
    const { result } = renderHook(() => useInitFileCheck(null), { wrapper });

    expect(result.current.isOpeningItem).toBe(false);
  });
});
