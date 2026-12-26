import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useIconLoadFallback } from './useIconLoadFallback';

describe('useIconLoadFallback', () => {
  it('reports a failure once the remote icon errors', () => {
    const { result } = renderHook(() => useIconLoadFallback('shot1.png'));
    expect(result.current.failed).toBe(false);

    act(() => result.current.onError());

    expect(result.current.failed).toBe(true);
  });

  it('retries the remote icon when the component moves to another file', () => {
    const { result, rerender } = renderHook(({ name }) => useIconLoadFallback(name), {
      initialProps: { name: 'a.png' },
    });
    act(() => result.current.onError());

    rerender({ name: 'b.xml' });

    expect(result.current.failed).toBe(false);
  });
});
