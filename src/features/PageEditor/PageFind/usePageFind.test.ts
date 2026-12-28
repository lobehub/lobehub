/**
 * @vitest-environment happy-dom
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PAGE_FIND_HIGHLIGHT, usePageFind } from './usePageFind';

const mount = (html: string) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.append(root);
  return root;
};

describe('usePageFind', () => {
  const registry = new Map<string, { priority: number; ranges: Range[] }>();
  const originalCSS = globalThis.CSS;
  const originalHighlight = globalThis.Highlight;

  beforeEach(() => {
    registry.clear();
    class MockHighlight {
      priority = 0;
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    vi.stubGlobal('Highlight', MockHighlight);
    vi.stubGlobal('CSS', {
      highlights: {
        delete: vi.fn((name: string) => registry.delete(name)),
        set: vi.fn((name: string, highlight: MockHighlight) => registry.set(name, highlight)),
      },
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.stubGlobal('CSS', originalCSS);
    vi.stubGlobal('Highlight', originalHighlight);
    vi.restoreAllMocks();
  });

  it('matches editable, read-only, and cross-inline spans above comment highlight priority', () => {
    const root = mount(
      '<div contenteditable="true"><p>Edit <code>embeddingVectors</code> here</p></div><p>Read embeddingVectors</p>',
    );
    const scrollContainerRef = createRef<HTMLElement | null>();
    scrollContainerRef.current = root;

    const { result } = renderHook(() =>
      usePageFind({ enabled: true, keyword: 'embeddingVectors', root, scrollContainerRef }),
    );

    expect(result.current.count).toBe(2);
    expect(result.current.activeIndex).toBe(0);
    expect(registry.get(PAGE_FIND_HIGHLIGHT.all)?.priority).toBe(4);
    expect(registry.get(PAGE_FIND_HIGHLIGHT.active)?.priority).toBe(5);
  });

  it('steps through matches and wraps around in both directions', () => {
    const root = mount('<p>a x b x c x</p>');
    const scrollContainerRef = createRef<HTMLElement | null>();
    scrollContainerRef.current = root;

    const { result } = renderHook(() =>
      usePageFind({ enabled: true, keyword: 'x', root, scrollContainerRef }),
    );

    act(() => result.current.step(1));
    act(() => result.current.step(1));
    expect(result.current.activeIndex).toBe(2);
    act(() => result.current.step(1));
    expect(result.current.activeIndex).toBe(0);
    act(() => result.current.step(-1));
    expect(result.current.activeIndex).toBe(2);
  });

  it('recounts on DOM mutations and clamps active index without resetting to zero', async () => {
    const root = mount('<p id="a">alpha alpha</p><p id="b">alpha</p>');
    const scrollContainerRef = createRef<HTMLElement | null>();
    scrollContainerRef.current = root;

    const { result } = renderHook(() =>
      usePageFind({ enabled: true, keyword: 'alpha', root, scrollContainerRef }),
    );

    act(() => result.current.step(-1));
    expect(result.current.activeIndex).toBe(2);

    act(() => {
      root.querySelector('#b')!.remove();
    });

    await waitFor(() => expect(result.current.count).toBe(2));
    expect(result.current.activeIndex).toBe(1);
  });

  it('resets to the first match when keyword changes and follows remounted roots', () => {
    const first = mount('<p>foo bar foo bar</p>');
    const scrollContainerRef = createRef<HTMLElement | null>();
    scrollContainerRef.current = first;

    const { rerender, result } = renderHook(
      ({ keyword, root }) => usePageFind({ enabled: true, keyword, root, scrollContainerRef }),
      { initialProps: { keyword: 'foo', root: first as HTMLElement | null } },
    );

    act(() => result.current.step(1));
    expect(result.current.activeIndex).toBe(1);

    rerender({ keyword: 'bar', root: first });
    expect(result.current.activeIndex).toBe(0);
    expect(result.current.count).toBe(2);

    first.remove();
    rerender({ keyword: 'bar', root: null });
    expect(result.current.count).toBe(0);

    const next = mount('<p>bar one bar two bar three</p>');
    rerender({ keyword: 'bar', root: next });
    expect(result.current.count).toBe(3);
  });

  it('clears all highlights when disabled or unmounted', () => {
    const root = mount('<p>clear me</p>');
    const scrollContainerRef = createRef<HTMLElement | null>();
    scrollContainerRef.current = root;

    const { rerender, unmount } = renderHook(
      ({ enabled }) => usePageFind({ enabled, keyword: 'clear', root, scrollContainerRef }),
      { initialProps: { enabled: true } },
    );

    expect(registry.has(PAGE_FIND_HIGHLIGHT.all)).toBe(true);
    expect(registry.has(PAGE_FIND_HIGHLIGHT.active)).toBe(true);

    rerender({ enabled: false });
    expect(registry.has(PAGE_FIND_HIGHLIGHT.all)).toBe(false);
    expect(registry.has(PAGE_FIND_HIGHLIGHT.active)).toBe(false);

    rerender({ enabled: true });
    expect(registry.has(PAGE_FIND_HIGHLIGHT.all)).toBe(true);

    unmount();
    expect(registry.has(PAGE_FIND_HIGHLIGHT.all)).toBe(false);
    expect(registry.has(PAGE_FIND_HIGHLIGHT.active)).toBe(false);
  });
});
