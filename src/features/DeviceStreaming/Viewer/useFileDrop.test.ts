import { act, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useFileDrop } from './useFileDrop';

const dataTransfer = { files: [new File(['x'], 'a.txt')], types: ['Files'] };

describe('useFileDrop', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hands over dropped files by their path on this device, and keeps the window on its page', () => {
    vi.stubGlobal('electron', { webUtils: { getPathForFile: () => '/me/a.txt' } });
    const onDrop = vi.fn();
    const { result } = renderHook(() => useFileDrop(onDrop));
    act(() => void fireEvent.dragOver(window, { dataTransfer }));
    expect(result.current).toBe(true);
    let notPrevented = true;
    act(() => {
      notPrevented = fireEvent.drop(window, { dataTransfer });
    });
    expect(notPrevented).toBe(false);
    expect(result.current).toBe(false);
    expect(onDrop).toHaveBeenCalledWith([{ name: 'a.txt', path: '/me/a.txt' }]);
  });

  it('ends when the files leave the window, not when they cross an element inside it', () => {
    const { result } = renderHook(() => useFileDrop(vi.fn()));
    act(() => void fireEvent.dragOver(window, { dataTransfer }));
    const leave = (relatedTarget: EventTarget | null) =>
      act(() => void window.dispatchEvent(new MouseEvent('dragleave', { relatedTarget })));
    leave(document.body);
    expect(result.current).toBe(true);
    leave(null);
    expect(result.current).toBe(false);
  });

  it('leaves dragged text alone', () => {
    const onDrop = vi.fn();
    const { result } = renderHook(() => useFileDrop(onDrop));
    act(
      () => void fireEvent.dragOver(window, { dataTransfer: { files: [], types: ['text/plain'] } }),
    );
    expect(result.current).toBe(false);
  });
});
