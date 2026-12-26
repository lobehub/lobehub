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
      // jsdom has no DragEvent: a MouseEvent carries where it was let go.
      const drop = new MouseEvent('drop', {
        bubbles: true,
        cancelable: true,
        clientX: 30,
        clientY: 40,
      });
      Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer });
      notPrevented = window.dispatchEvent(drop);
    });
    expect(notPrevented).toBe(false);
    expect(result.current).toBe(false);
    expect(onDrop).toHaveBeenCalledWith([{ name: 'a.txt', path: '/me/a.txt' }], { x: 30, y: 40 });
  });

  it('says where dragged files are while they move, and when they are gone', () => {
    const onHover = vi.fn();
    renderHook(() => useFileDrop(vi.fn(), onHover));
    const over = new MouseEvent('dragover', {
      bubbles: true,
      cancelable: true,
      clientX: 5,
      clientY: 6,
    });
    Object.defineProperty(over, 'dataTransfer', { value: dataTransfer });
    act(() => void window.dispatchEvent(over));
    expect(onHover).toHaveBeenLastCalledWith({ x: 5, y: 6 });
    act(() => void window.dispatchEvent(new MouseEvent('dragleave', { relatedTarget: null })));
    expect(onHover).toHaveBeenLastCalledWith(undefined);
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
