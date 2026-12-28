import { act, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clampSplitRatio,
  computeSplitRatioFromDrag,
  DEFAULT_SPLIT_LIST_RATIO,
  MAX_SPLIT_LIST_RATIO,
  MIN_SPLIT_LIST_RATIO,
  readStoredSplitRatio,
  resolveSplitDividerFocusAction,
  SPLIT_LIST_WIDTH_STORAGE_KEY,
  useSplitPaneWidth,
  writeStoredSplitRatio,
} from './useSplitPaneWidth';

describe('useSplitPaneWidth helpers', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('clamps values to the allowed ratio range and rejects non-finite input', () => {
    expect(clampSplitRatio(10)).toBe(MIN_SPLIT_LIST_RATIO);
    expect(clampSplitRatio(90)).toBe(MAX_SPLIT_LIST_RATIO);
    expect(clampSplitRatio(52)).toBe(52);
    expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_SPLIT_LIST_RATIO);
    expect(clampSplitRatio(Number.POSITIVE_INFINITY)).toBe(DEFAULT_SPLIT_LIST_RATIO);
  });

  it('reads and writes stored ratios safely', () => {
    expect(readStoredSplitRatio()).toBe(DEFAULT_SPLIT_LIST_RATIO);

    writeStoredSplitRatio(55);
    expect(window.localStorage.getItem(SPLIT_LIST_WIDTH_STORAGE_KEY)).toBe('55');
    expect(readStoredSplitRatio()).toBe(55);

    window.localStorage.setItem(SPLIT_LIST_WIDTH_STORAGE_KEY, 'not-a-number');
    expect(readStoredSplitRatio()).toBe(DEFAULT_SPLIT_LIST_RATIO);

    window.localStorage.setItem(SPLIT_LIST_WIDTH_STORAGE_KEY, '95');
    expect(readStoredSplitRatio()).toBe(MAX_SPLIT_LIST_RATIO);
  });

  it('handles storage errors without throwing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });

    expect(readStoredSplitRatio()).toBe(DEFAULT_SPLIT_LIST_RATIO);
    expect(() => writeStoredSplitRatio(50)).not.toThrow();
  });

  it('computes clamped ratios from drag coordinates', () => {
    expect(
      computeSplitRatioFromDrag({ clientX: 600, containerLeft: 100, containerWidth: 1000 }),
    ).toBe(50);
    expect(
      computeSplitRatioFromDrag({ clientX: 150, containerLeft: 100, containerWidth: 1000 }),
    ).toBe(MIN_SPLIT_LIST_RATIO);
    expect(
      computeSplitRatioFromDrag({ clientX: 950, containerLeft: 100, containerWidth: 1000 }),
    ).toBe(MAX_SPLIT_LIST_RATIO);
    expect(computeSplitRatioFromDrag({ clientX: 500, containerLeft: 100, containerWidth: 0 })).toBe(
      DEFAULT_SPLIT_LIST_RATIO,
    );
  });

  it('toggles divider focus with F6 and returns to the input on Tab or Escape', () => {
    expect(
      resolveSplitDividerFocusAction({
        isDividerFocused: false,
        key: 'F6',
        showSplitPane: false,
      }),
    ).toBe('none');
    expect(
      resolveSplitDividerFocusAction({
        isDividerFocused: false,
        key: 'F6',
        showSplitPane: true,
      }),
    ).toBe('focus-divider');
    expect(
      resolveSplitDividerFocusAction({
        isDividerFocused: true,
        key: 'F6',
        showSplitPane: true,
      }),
    ).toBe('focus-input');
    expect(
      resolveSplitDividerFocusAction({
        isDividerFocused: true,
        key: 'Tab',
        showSplitPane: true,
      }),
    ).toBe('focus-input');
    expect(
      resolveSplitDividerFocusAction({
        isDividerFocused: true,
        key: 'Escape',
        showSplitPane: true,
      }),
    ).toBe('focus-input');
    expect(
      resolveSplitDividerFocusAction({
        isDividerFocused: false,
        key: 'Tab',
        showSplitPane: true,
      }),
    ).toBe('none');
    expect(
      resolveSplitDividerFocusAction({
        isDividerFocused: true,
        key: 'ArrowLeft',
        showSplitPane: true,
      }),
    ).toBe('none');
  });
});

describe('useSplitPaneWidth', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  });

  const setupContainer = (left = 100, width = 1000) => {
    const el = document.createElement('div');
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      bottom: 600,
      height: 600,
      left,
      right: left + width,
      toJSON: () => ({}),
      top: 0,
      width,
      x: left,
      y: 0,
    });
    const ref = createRef<HTMLDivElement>();
    ref.current = el;
    return ref;
  };

  const makePointerDownEvent = (clientX: number, button = 0) =>
    ({
      button,
      clientX,
      preventDefault: vi.fn(),
    }) as unknown as React.PointerEvent<HTMLDivElement>;

  it('updates width during pointer drag and persists on pointerup', () => {
    const ref = setupContainer(100, 1000);
    const { result } = renderHook(() => useSplitPaneWidth(ref));

    expect(result.current.listRatio).toBe(DEFAULT_SPLIT_LIST_RATIO);

    act(() => {
      result.current.onDividerPointerDown(makePointerDownEvent(540));
    });

    expect(result.current.isDragging).toBe(true);
    expect(document.body.style.cursor).toBe('col-resize');

    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 700 }));
    });

    expect(result.current.listRatio).toBe(60);
    expect(window.localStorage.getItem(SPLIT_LIST_WIDTH_STORAGE_KEY)).toBeNull();

    act(() => {
      window.dispatchEvent(new MouseEvent('pointerup', { clientX: 700 }));
    });

    expect(result.current.isDragging).toBe(false);
    expect(document.body.style.cursor).toBe('');
    expect(window.localStorage.getItem(SPLIT_LIST_WIDTH_STORAGE_KEY)).toBe('60');
  });

  it('does not persist ratio when drag ends with pointercancel', () => {
    const ref = setupContainer(100, 1000);
    const { result } = renderHook(() => useSplitPaneWidth(ref));

    act(() => {
      result.current.onDividerPointerDown(makePointerDownEvent(540));
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 650 }));
      window.dispatchEvent(new MouseEvent('pointercancel'));
    });

    expect(result.current.isDragging).toBe(false);
    expect(window.localStorage.getItem(SPLIT_LIST_WIDTH_STORAGE_KEY)).toBeNull();
  });

  it('cleans up drag listeners on unmount without persisting', () => {
    const ref = setupContainer(100, 1000);
    const { result, unmount } = renderHook(() => useSplitPaneWidth(ref));

    act(() => {
      result.current.onDividerPointerDown(makePointerDownEvent(540));
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 620 }));
    });

    unmount();

    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
    expect(window.localStorage.getItem(SPLIT_LIST_WIDTH_STORAGE_KEY)).toBeNull();
  });

  it('ignores non-primary button pointerdown', () => {
    const ref = setupContainer(100, 1000);
    const { result } = renderHook(() => useSplitPaneWidth(ref));

    act(() => {
      result.current.onDividerPointerDown(makePointerDownEvent(540, 2));
    });

    expect(result.current.isDragging).toBe(false);
  });

  it('resets to default ratio on double-click and supports keyboard arrows and Home', () => {
    const ref = setupContainer(100, 1000);
    const { result } = renderHook(() => useSplitPaneWidth(ref));

    const makeKeyEvent = (key: string) =>
      ({ key, preventDefault: vi.fn() }) as unknown as React.KeyboardEvent<HTMLDivElement>;

    act(() => {
      result.current.onDividerKeyDown(makeKeyEvent('ArrowRight'));
    });
    expect(result.current.listRatio).toBe(DEFAULT_SPLIT_LIST_RATIO + 2);
    expect(window.localStorage.getItem(SPLIT_LIST_WIDTH_STORAGE_KEY)).toBe(
      String(DEFAULT_SPLIT_LIST_RATIO + 2),
    );

    act(() => {
      result.current.onDividerKeyDown(makeKeyEvent('ArrowLeft'));
    });
    expect(result.current.listRatio).toBe(DEFAULT_SPLIT_LIST_RATIO);

    act(() => {
      result.current.onDividerKeyDown(makeKeyEvent('ArrowRight'));
      result.current.onDividerKeyDown(makeKeyEvent('Home'));
    });
    expect(result.current.listRatio).toBe(DEFAULT_SPLIT_LIST_RATIO);

    act(() => {
      result.current.onDividerKeyDown(makeKeyEvent('ArrowRight'));
      result.current.onDividerDoubleClick();
    });
    expect(result.current.listRatio).toBe(DEFAULT_SPLIT_LIST_RATIO);
    expect(window.localStorage.getItem(SPLIT_LIST_WIDTH_STORAGE_KEY)).toBe(
      String(DEFAULT_SPLIT_LIST_RATIO),
    );
  });
});
