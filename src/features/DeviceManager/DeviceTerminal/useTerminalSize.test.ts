import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTerminalSize } from './useTerminalSize';

const mocks = vi.hoisted(() => ({
  listeners: new Set<(sessionId: string, cols: number, rows: number) => void>(),
  sizes: new Map<string, { cols: number; rows: number }>(),
}));

vi.mock('@/features/ChatTerminal/xtermManager', () => ({
  xtermManager: {
    getSize: (sessionId: string) => mocks.sizes.get(sessionId),
    onSessionResize: (listener: (sessionId: string, cols: number, rows: number) => void) => {
      mocks.listeners.add(listener);
      return () => mocks.listeners.delete(listener);
    },
  },
}));

const resize = (sessionId: string, cols: number, rows: number) => {
  mocks.sizes.set(sessionId, { cols, rows });
  for (const listener of mocks.listeners) listener(sessionId, cols, rows);
};

describe('useTerminalSize', () => {
  beforeEach(() => {
    mocks.listeners.clear();
    mocks.sizes.clear();
  });

  it('is empty without a session', () => {
    const { result } = renderHook(() => useTerminalSize());
    expect(result.current).toBe('');
  });

  it('follows the grid of its own session only', () => {
    mocks.sizes.set('term_1', { cols: 80, rows: 24 });
    const { result } = renderHook(() => useTerminalSize('term_1'));
    expect(result.current).toBe('80 × 24');

    act(() => resize('term_1', 128, 33));
    expect(result.current).toBe('128 × 33');

    act(() => resize('term_other', 40, 10));
    expect(result.current).toBe('128 × 33');
  });
});
