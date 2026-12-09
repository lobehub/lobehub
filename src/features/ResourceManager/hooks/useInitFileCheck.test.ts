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
  useFetchKnowledgeItem: () => ({ data: undefined }),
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
  });

  it('opens the page editor for a page path before the row loads', () => {
    renderHook(() => useInitFileCheck('docs_1', true), { wrapper });

    const { currentViewItemId, mode } = useResourceManagerStore.getState();
    expect(mode).toBe('page');
    expect(currentViewItemId).toBe('docs_1');
  });

  it('keeps waiting for the row on a file path', () => {
    renderHook(() => useInitFileCheck('file_1'), { wrapper });

    const { currentViewItemId, mode } = useResourceManagerStore.getState();
    expect(mode).toBe('explorer');
    expect(currentViewItemId).toBe('file_1');
  });
});
