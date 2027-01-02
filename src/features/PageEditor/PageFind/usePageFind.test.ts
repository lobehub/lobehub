/**
 * @vitest-environment happy-dom
 */
import type { BlockLocator, FindBlock, IEditor } from '@lobehub/editor';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PAGE_FIND_HIGHLIGHT, usePageFind } from './usePageFind';

const editorMock = vi.hoisted(() => ({
  blocks: [] as FindBlock[],
  locator: null as BlockLocator | null,
  onIndexChange: null as (() => void) | null,
  onSurfaceChange: null as (() => void) | null,
}));

vi.mock('@lobehub/editor', () => ({
  FindIndex: class MockFindIndex {
    get blocks() {
      return editorMock.blocks;
    }
    refresh() {
      return true;
    }
    watch(listener: () => void) {
      editorMock.onIndexChange = listener;
      return () => {
        if (editorMock.onIndexChange === listener) editorMock.onIndexChange = null;
      };
    }
  },
  getBlockLocator: () => editorMock.locator,
  watchBlockLocator: (_lexical: unknown, listener: () => void) => {
    editorMock.onSurfaceChange = listener;
    return () => {
      if (editorMock.onSurfaceChange === listener) editorMock.onSurfaceChange = null;
    };
  },
}));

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

describe('usePageFind (virtualized surface)', () => {
  const registry = new Map<string, { priority: number; ranges: Range[] }>();
  const originalCSS = globalThis.CSS;
  const originalHighlight = globalThis.Highlight;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const originalRangeRect = Object.getOwnPropertyDescriptor(
    Range.prototype,
    'getBoundingClientRect',
  );

  const createVirtualHarness = (blocks: FindBlock[]) => {
    editorMock.blocks = blocks;
    const mounted = new Map<string, HTMLElement>();
    const locatorListeners = new Set<() => void>();
    const container = document.createElement('div');
    container.getBoundingClientRect = () =>
      ({ bottom: 400, height: 400, top: 0, width: 800 }) as DOMRect;
    Object.defineProperty(container, 'scrollTop', { value: 0, writable: true });
    container.scrollTo = vi.fn() as typeof container.scrollTo;
    document.body.append(container);

    const reveal = vi.fn(async (_blockId: string) => null as HTMLElement | null);
    const locator = {
      container,
      element: (id: string) => mounted.get(id) ?? null,
      reveal,
      subscribe: (listener: () => void) => {
        locatorListeners.add(listener);
        return () => locatorListeners.delete(listener);
      },
      virtual: true,
    } as unknown as BlockLocator;

    editorMock.locator = locator;
    const editor = {
      getLexicalEditor: () => ({}),
      off: vi.fn(),
      on: vi.fn(),
    } as unknown as IEditor;

    const mountBlock = (id: string, html: string, top = 600) => {
      const el = document.createElement('div');
      el.innerHTML = html;
      el.getBoundingClientRect = () =>
        ({ bottom: top + 20, height: 20, top, width: 100 }) as DOMRect;
      container.append(el);
      mounted.set(id, el);
      return el;
    };

    const emitLocatorChange = () => {
      for (const listener of locatorListeners) listener();
    };

    return { container, editor, emitLocatorChange, mountBlock, mounted, reveal };
  };

  beforeEach(() => {
    registry.clear();
    editorMock.blocks = [];
    editorMock.locator = null;
    editorMock.onIndexChange = null;
    editorMock.onSurfaceChange = null;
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
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
  });

  afterEach(() => {
    document.body.innerHTML = '';
    editorMock.locator = null;
    vi.stubGlobal('CSS', originalCSS);
    vi.stubGlobal('Highlight', originalHighlight);
    vi.stubGlobal('requestAnimationFrame', originalRaf);
    vi.stubGlobal('cancelAnimationFrame', originalCancelRaf);
    if (originalRangeRect) {
      Object.defineProperty(Range.prototype, 'getBoundingClientRect', originalRangeRect);
    } else {
      Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    }
    vi.restoreAllMocks();
  });

  it('counts offscreen blocks, repaints on scroll without changing count, and reveals offscreen matches on step', async () => {
    const first = createVirtualHarness([
      { gaps: [], id: 'b1', key: 'k1', text: 'Intro target' },
      { gaps: [], id: 'b2', key: 'k2', text: 'Offscreen target' },
    ]);
    first.mountBlock('b1', '<p>Intro target</p>', 100);
    const firstScrollRef = createRef<HTMLElement | null>();
    firstScrollRef.current = first.container;

    const { result, unmount } = renderHook(() =>
      usePageFind({
        editor: first.editor,
        enabled: true,
        keyword: 'target',
        root: first.container,
        scrollContainerRef: firstScrollRef,
      }),
    );

    expect(result.current.count).toBe(2);
    expect(result.current.activeIndex).toBe(0);
    expect(registry.get(PAGE_FIND_HIGHLIGHT.all)?.ranges).toHaveLength(1);
    expect(registry.get(PAGE_FIND_HIGHLIGHT.active)?.priority).toBe(5);

    // Scrolling mounts b2: repaint highlights without changing total count or scrolling.
    first.mountBlock('b2', '<p>Offscreen target</p>', 700);
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ bottom: 720, height: 20, top: 700, width: 80 }),
    });
    act(() => first.emitLocatorChange());
    expect(result.current.count).toBe(2);
    expect(registry.get(PAGE_FIND_HIGHLIGHT.all)?.ranges).toHaveLength(2);
    expect(first.container.scrollTo).not.toHaveBeenCalled();
    unmount();

    // Fresh virtualized body where b2 is unmounted: stepping onto b2 reveals and scrolls to it.
    const harness = createVirtualHarness([
      { gaps: [], id: 'b1', key: 'k1', text: 'Intro target' },
      { gaps: [], id: 'b2', key: 'k2', text: 'Offscreen target' },
    ]);
    harness.mountBlock('b1', '<p>Intro target</p>', 100);
    let resolveReveal!: (el: HTMLElement | null) => void;
    harness.reveal.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveReveal = resolve;
        }),
    );
    const nextScrollRef = createRef<HTMLElement | null>();
    nextScrollRef.current = harness.container;
    const second = renderHook(() =>
      usePageFind({
        editor: harness.editor,
        enabled: true,
        keyword: 'target',
        root: harness.container,
        scrollContainerRef: nextScrollRef,
      }),
    );

    act(() => second.result.current.step(1));
    expect(harness.reveal).toHaveBeenCalledWith('b2', { behavior: 'auto', block: 'center' });
    expect(second.result.current.activeIndex).toBe(1);

    await act(async () => {
      const revealedEl = harness.mountBlock('b2', '<p>Offscreen target</p>', 700);
      resolveReveal(revealedEl);
    });

    await waitFor(() =>
      expect(registry.get(PAGE_FIND_HIGHLIGHT.active)?.ranges[0]?.toString()).toBe('target'),
    );
    expect(harness.container.scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: 'auto' }),
    );
  });

  it('ignores stale reveal completions and recounts live edits without stealing scroll', async () => {
    const harness = createVirtualHarness([
      { gaps: [], id: 'b1', key: 'k1', text: 'alpha' },
      { gaps: [], id: 'b2', key: 'k2', text: 'alpha' },
      { gaps: [], id: 'b3', key: 'k3', text: 'alpha' },
    ]);
    harness.mountBlock('b1', '<p>alpha</p>', 100);

    const resolvers = new Map<string, (el: HTMLElement | null) => void>();
    harness.reveal.mockImplementation(
      (blockId: string) =>
        new Promise((resolve) => {
          resolvers.set(blockId, resolve);
        }),
    );
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ bottom: 720, height: 20, top: 700, width: 80 }),
    });

    const scrollContainerRef = createRef<HTMLElement | null>();
    scrollContainerRef.current = harness.container;
    const { result } = renderHook(() =>
      usePageFind({
        editor: harness.editor,
        enabled: true,
        keyword: 'alpha',
        root: harness.container,
        scrollContainerRef,
      }),
    );

    act(() => result.current.step(1)); // b2
    act(() => result.current.step(1)); // b3 (supersedes b2)
    (harness.container.scrollTo as ReturnType<typeof vi.fn>).mockClear();

    await act(async () => {
      const b2El = harness.mountBlock('b2', '<p>alpha</p>', 500);
      resolvers.get('b2')?.(b2El);
    });
    expect(harness.container.scrollTo).not.toHaveBeenCalled();

    await act(async () => {
      const b3El = harness.mountBlock('b3', '<p>alpha</p>', 900);
      resolvers.get('b3')?.(b3El);
    });
    expect(result.current.activeIndex).toBe(2);
    expect(harness.container.scrollTo).toHaveBeenCalledTimes(1);

    // Live edits recount without calling reveal or scrollTo again.
    harness.reveal.mockClear();
    (harness.container.scrollTo as ReturnType<typeof vi.fn>).mockClear();
    act(() => {
      editorMock.blocks = [
        ...editorMock.blocks,
        { gaps: [], id: 'b4', key: 'k4', text: 'alpha extra alpha' },
      ];
      editorMock.onIndexChange?.();
    });
    expect(result.current.count).toBe(5);
    expect(harness.reveal).not.toHaveBeenCalled();
    expect(harness.container.scrollTo).not.toHaveBeenCalled();
  });
});
