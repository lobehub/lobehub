/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';

import { useReadingView, withReadingView } from './readingView';

const renderAt = (entry: string) =>
  renderHook(() => ({ location: useLocation(), view: useReadingView() }), {
    wrapper: ({ children }: PropsWithChildren) =>
      createElement(MemoryRouter, { initialEntries: [entry] }, children),
  });

describe('useReadingView', () => {
  it('edits unless the address asks for reading', () => {
    expect(renderAt('/docs/abc').result.current.view.reading).toBe(false);
    expect(renderAt(withReadingView('/docs/abc')).result.current.view.reading).toBe(true);
  });

  it('switches to editing on the same page and keeps the other parameters', () => {
    const { result } = renderAt(`${withReadingView('/docs/abc')}&sorter=name`);

    act(() => result.current.view.startEditing());

    expect(result.current.view.reading).toBe(false);
    expect(result.current.location).toMatchObject({
      pathname: '/docs/abc',
      search: '?sorter=name',
    });
  });
});
